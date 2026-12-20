import { positionAt, previewWindow, TailPatch, totalFrames, turnsAt, valid, type Region } from './loop.ts'
import { scheduleStream, type AudioDataSource, type Scheduled } from './stream.ts'

import { TrackLevel } from './normalize.ts'
import { bands,configureFilter,validCurve,detailedCurve } from './equalizer.ts'
import { eqTrim } from './direct-eq.ts'
import {directMode} from './direct-pref.ts'
import {scheduleDirect,type DirectVoice} from './direct.ts'
import { connectMotion } from './motion.ts'

export type PlayedFrames = {
  rate:number; offset:number; loop?:Region; from:number; to:number; endMs:number
}

// Binary division by a sample rate sometimes rounds up. In older Chromium,
// (32462 / 44100) * 44100 > 32462 can leak the first sample of the outro
// once per lap. Use inward rounding only for non-round-tripping endpoints.
export function frameTime(frame:number, rate:number, end=false) {
  const seconds=frame/rate
  const actual=seconds*rate
  if (end && actual>frame) return seconds*(1-Number.EPSILON)
  if (!end && actual<frame) return seconds*(1+Number.EPSILON)
  return seconds
}

// AudioBufferSourceNode owns the return point. UI timers never schedule a lap.
export function voiceFor(ctx: BaseAudioContext, data: AudioBuffer, loop?: Region) {
  const node = ctx.createBufferSource()
  node.buffer = data
  if (loop && loop.limit!==0 && valid(loop,data)) {
    node.loopStart = frameTime(loop.a,data.sampleRate)
    node.loopEnd = frameTime(loop.b,data.sampleRate,true)
    node.loop = true
  }
  return node
}

// With N returns the last pass is the original unpatched music, including
// the outro. The handoff is scheduled at the Nth B on the audio clock.
export function scheduleBuffer(ctx:BaseAudioContext,data:AudioBuffer,gain:GainNode,patch:TailPatch,
    offset:number,loop:Region|undefined,preview:number|undefined,end:()=>void,start?:number):Scheduled {
  const rate=data.sampleRate
  let originalTail:AudioBuffer|undefined
  if(loop?.limit && loop.fade>=2 && preview===undefined) {
    // Do not restore the shared buffer before a scheduled source has actually
    // rendered. Keep the dry transition window for the last pass.
    patch.restore()
    originalTail=ctx.createBuffer(data.numberOfChannels,loop.fade,rate)
    for(let ch=0;ch<data.numberOfChannels;ch++)
      data.copyFromChannel(originalTail.getChannelData(ch),ch,loop.b-loop.fade)
  }
  patch.apply(data,loop?.limit===0?undefined:loop)
  const primary=voiceFor(ctx,data,loop)
  const nodes=[primary]
  // A multi-second stereo mix can take longer than the playback lead.
  // Start the clock after the patch so a preview or finite exit stays in sync.
  start??=Math.ceil((ctx.currentTime+.008)*ctx.sampleRate)/ctx.sampleRate
  gain.gain.setValueAtTime(0,start)
  gain.gain.linearRampToValueAtTime(1,start+.006)
  primary.connect(gain)
  primary.start(start,frameTime(offset,rate))
  if (preview!==undefined) {
    const stop=start+preview/rate
    gain.gain.setValueAtTime(1,stop-.02)
    gain.gain.linearRampToValueAtTime(0,stop)
    primary.stop(stop)
  } else if (loop?.limit) {
    const handoff=start+(loop.b-offset+(loop.limit-1)*(loop.b-loop.a))/rate
    primary.stop(handoff)
    const finish=voiceFor(ctx,data)
    finish.connect(gain)
    finish.start(handoff,frameTime(loop.a,rate))
    nodes.push(finish)
    if(originalTail) {
      const at=handoff+(loop.b-loop.a-loop.fade)/rate
      finish.stop(at)
      const restored=voiceFor(ctx,originalTail)
      restored.connect(gain)
      restored.start(at)
      nodes.push(restored)
      if(loop.b<data.length) {
        const outro=voiceFor(ctx,data)
        outro.connect(gain)
        outro.start(handoff+(loop.b-loop.a)/rate,frameTime(loop.b,rate))
        nodes.push(outro)
      }
    }
  }
  let last=nodes[nodes.length-1]
  function watch(node:AudioBufferSourceNode) {
    node.onended=()=>{
      node.disconnect()
      nodes.splice(nodes.indexOf(node),1)
      if(node===last)end()
    }
  }
  for(const node of nodes)watch(node)
  return {
    elapsed:now=>Math.max(0,Math.floor((now-start)*rate+.00001)),
    adopt(next) {
      // Already started nodes hold a snapshot of the patched tail. Replace
      // it on one future frame, without changing the gain or the clock.
      if(!loop || preview!==undefined || loop.limit!==undefined || next.limit!==undefined)return false
      const boundary=Math.min(loop.b-loop.fade,next.b-next.fade)
      const position=()=>Math.max(0,Math.ceil((ctx.currentTime-start)*rate))
      if(offset+position()+rate>=boundary)return false
      const previous=last
      patch.apply(data,next)
      const replacement=voiceFor(ctx,data,next)
      replacement.connect(gain)
      const frame=position()+Math.ceil(rate*.12)
      if(offset+frame>=boundary) {
        replacement.disconnect()
        patch.apply(data,loop)
        return false
      }
      const at=start+frame/rate
      replacement.start(at,frameTime(offset+frame,rate))
      last=replacement
      watch(replacement)
      previous.stop(at)
      nodes.push(replacement)
      loop=next
      return true
    },
    stop(at) {
      for (const node of nodes) {
        node.onended=()=>node.disconnect()
        node.stop(at)
      }
    }
  }
}

type Voice = {
  output:Scheduled; gain:GainNode; offset:number; loop?:Region
  counted:number; sample:boolean; direct?:DirectVoice; trackLevel?:GainNode
}

export class Transport {
  private voice?:Voice
  private data?:AudioDataSource
  private original?:Region
  private deferred?:Region
  onError?: (message:string)=>void
  private loop?:Region
  private offset = 0
  private patch = new TailPatch()
  private master:GainNode
  readonly input:GainNode
  readonly sleepGain:GainNode
  private filters:BiquadFilterNode[]
  private curve:number[]=bands.map(()=>0)
  onNormalizationChange?:()=>void
  private volumePolicy=new TrackLevel(()=>this.onNormalizationChange?.(),()=>this.playing)
  private visuals:(playing:boolean)=>void
  onListen?: (frames:PlayedFrames)=>void
  audibleUntil=Infinity
  private muted=false
  private level=1
  private nativeFailed=false
  directEnvelope=()=>1
  private idleTimer=0
  private preparing?:symbol
  private startupTimer=0
  private resumeAfterPreview?: {frame:number; playing:boolean}

  constructor(private ctx:AudioContext, private changed:()=>void, private ended:()=>void) {
    this.input=this.ctx.createGain()
    this.master = this.ctx.createGain()
    let before:AudioNode=this.input
    this.filters=bands.map((_,i)=>{
      const filter=ctx.createBiquadFilter()
      configureFilter(filter,i,ctx.sampleRate)
      before.connect(filter)
      before=filter
      return filter
    })
    before.connect(this.master)
    this.sleepGain = this.ctx.createGain()
    this.sleepGain.connect(this.ctx.destination)
    this.master.connect(this.sleepGain)
    this.visuals = connectMotion(this.sleepGain,time=>this.voice?.direct?.samples(time)??false)
    this.releaseIfIdle()
  }

  get playing() { return Boolean(this.voice) }
  get previewing() { return Boolean(this.resumeAfterPreview) }
  get mainPosition() {return this.resumeAfterPreview?.frame??this.position}
  get remaining() {
    const v=this.voice
    if(v && !v.sample && v.loop?.limit!==undefined)
      return v.loop.limit-turnsAt(v.offset+v.output.elapsed(this.ctx.currentTime),v.loop)
    return this.loop?.limit
  }
  private retainCount() {
    if (this.loop?.limit!==undefined && !this.previewing)
      this.loop={...this.loop,limit:this.remaining}
  }
  get position() {
    if (!this.data || !this.voice) return this.offset
    const v = this.voice
    const frames = v.output.elapsed(this.ctx.currentTime)
    return Math.min(this.data.length, positionAt(v.offset,frames,v.loop))
  }

  // Count rendered frames rather than progress-bar distance. A seek starts
  // a new voice. Rotating the loop does not reset the elapsed frame count.
  collect() {
    const v=this.voice
    if (!this.data || !v || v.sample) return
    const rate=this.data.sampleRate
    const last=totalFrames(v.offset,this.data.length,v.loop)
    const end=Math.min(this.ctx.currentTime,this.audibleUntil)
    const to=Math.min(last,v.output.elapsed(end))
    if (to<=v.counted) return
    const from=v.counted
    v.counted=to
    if (!this.muted) this.onListen?.({rate,offset:v.offset,loop:v.loop,from,to,
      endMs:Date.now()-Math.max(0,this.ctx.currentTime-end)*1000})
  }
  resumeCount(left?:number) {
    if(!this.playing && this.loop?.limit && Number.isInteger(left) && left!>=0 && left!<=this.loop.limit)
      this.loop={...this.loop,limit:left}
  }
  get normalized(){return this.volumePolicy.enabled}
  get normalizationStatus(){return this.volumePolicy.status}
  setNormalize(enabled:boolean) {
    this.volumePolicy.set(enabled)
    this.updateGain()
  }
  private param(p:AudioParam,value:number) {
    const at=this.ctx.currentTime
    p.cancelScheduledValues(at)
    if(this.voice && !this.voice.direct)p.setTargetAtTime(value,at,.01)
    else p.setValueAtTime(value,at)
  }
  setEQ(curve:number[]) {
    if(!validCurve(curve))return
    const next=detailedCurve(curve)
    if(next.every((v,i)=>v===this.curve[i]))return
    this.curve=next.slice()
    const at=this.ctx.currentTime
    // Move the filter gains and their fixed headroom together in dB.
    // Interpolating both AudioParams linearly would briefly overdrive
    // the signal, since GainNode uses amplitude and Biquad uses dB.
    const change=(p:AudioParam,value:number,linearGain=false)=>{
      const held=p.value
      if(p.cancelAndHoldAtTime)p.cancelAndHoldAtTime(at)
      else p.cancelScheduledValues(at)
      if(!this.voice || this.voice.direct){p.setValueAtTime(value,at);return}
      p.setValueAtTime(held,at)
      if(linearGain)p.exponentialRampToValueAtTime(value,at+.04)
      else p.linearRampToValueAtTime(value,at+.04)
    }
    change(this.input.gain,eqTrim(this.ctx.sampleRate,next),true)
    this.filters.forEach((node,i)=>change(node.gain,next[i]))
    this.voice?.direct?.equalize(next)
  }
  private updateGain() {
    this.param(this.master.gain,this.level)
    if(this.voice?.trackLevel)this.param(this.voice.trackLevel.gain,this.volumePolicy.gain)
    this.voice?.direct?.volume()
  }
  setVolume(level:number) {
    if(!Number.isFinite(level))return
    this.collect()
    this.level=Math.max(0,Math.min(1,level))
    this.muted=this.level===0
    this.updateGain()
  }
  load(data?:AudioDataSource, loop?:Region,key?:string) {
    this.silence()
    this.resumeAfterPreview = undefined
    this.patch.restore()
    if(this.data && 'dispose' in this.data && this.data!==data) this.data.dispose()
    if(data!==this.data)this.nativeFailed=false
    this.volumePolicy.load(data,key)
    this.data = data
    this.offset = 0
    this.deferred=undefined
    this.original=this.loop=loop
  }
  // Never move the playhead for a background improvement. If the old
  // return is already queued, adopt on the next user-initiated transition.
  private takeDeferred(frame:number) {
    if(this.deferred && frame<this.deferred.b) {
      this.original=this.loop=this.deferred
      this.deferred=undefined
    }
  }
  adoptAutomatic(r:Region,defer=false) {
    if(!this.data || this.previewing || !valid(r,this.data) || this.loop?.limit!==undefined)return false
    if(this.voice ? !this.voice.output.adopt?.(r) : this.offset>=r.b) {
      if(defer)this.deferred=r
      return false
    }
    if(this.voice)this.voice.loop=r
    this.deferred=undefined
    this.original=this.loop=r
    return true
  }
  configure(loop?:Region) {
    const saved = this.resumeAfterPreview
    const resume = saved?.playing ?? this.playing
    const position = saved?.frame ?? this.position
    this.resumeAfterPreview = undefined
    this.silence()
    this.deferred=undefined
    this.original=this.loop=loop
    this.offset = loop && loop.limit!==0 && position >= loop.b ? loop.a : position
    if (resume) this.play(true)
    else this.changed()
  }
  seek(frame:number) {
    if (!this.data) return
    this.retainCount()
    const resume = this.resumeAfterPreview?.playing ?? this.playing
    this.resumeAfterPreview = undefined
    this.silence()
    this.takeDeferred(frame)
    this.offset = Math.max(0,Math.min(Math.round(frame),(this.loop?.limit===0?this.data.length:this.loop?.b ?? this.data.length)-1))
    if (resume) this.play(true)
    else this.changed()
  }
  play(continuing=false) {
    if (!this.data || this.voice) return
    if(!continuing)this.volumePolicy.commit()
    if (this.offset>=this.data.length) this.offset=0
    this.takeDeferred(this.offset)
    if (this.loop && this.loop.limit!==0 && this.offset>=this.loop.b) this.offset=this.loop.a
    this.launch(this.offset,this.loop)
  }
  pause() {
    this.retainCount()
    this.offset = this.resumeAfterPreview?.frame ?? this.position
    this.resumeAfterPreview = undefined
    this.silence()
    this.takeDeferred(this.offset)
    this.volumePolicy.commit()
    this.changed()
  }
  preview(loop:Region,afterSeconds=4,beforeSeconds=4,repeat=false) {
    if (!this.data || !valid(loop,this.data)) return
    this.retainCount()
    this.resumeAfterPreview ??= {frame:this.position,playing:this.playing}
    this.silence()
    const {start,frames} = previewWindow(loop,this.data,afterSeconds,beforeSeconds)
    this.launch(start,{...loop,limit:undefined},frames,repeat)
  }
  stopPreview() {
    if (!this.resumeAfterPreview) return
    const {playing,frame} = this.resumeAfterPreview
    this.resumeAfterPreview = undefined
    this.silence()
    this.offset = frame
    if (playing) this.play(true)
    else this.changed()
  }

  // Stop the device stream after the release ramp. A quick seek-to-play
  // reuses the current context without suspending it between voices.
  preparePlayback() {
    const ticket=this.preparing=Symbol()
    clearTimeout(this.idleTimer)
    return ()=>{
      if(this.preparing!==ticket)return
      this.preparing=undefined
      if(!this.voice)this.releaseIfIdle()
    }
  }
  private wakeDevice() {
    const voice=this.voice
    if(!voice || voice.direct || this.ctx.state==='running')return
    void this.ctx.resume().catch(()=>{
      if(this.voice!==voice)return
      this.pause()
      this.onError?.('音频设备未能启动，请检查输出设备后重试。')
    })
  }
  private releaseIfIdle() {
    clearTimeout(this.idleTimer)
    if(this.preparing)return
    this.idleTimer=window.setTimeout(()=>{
      if (this.voice || this.preparing || this.ctx.state!=='running')return
      // suspend() is asynchronous. A new song can have been scheduled
      // while state was still "running". Reconcile against the live voice.
      void this.ctx.suspend().then(()=>this.wakeDevice(),()=>{})
    },300)
  }
  private silence() {
    clearTimeout(this.startupTimer)
    this.releaseIfIdle()
    const v = this.voice
    if (!v) return
    this.collect()
    this.visuals(false)
    this.voice = undefined
    const now = this.ctx.currentTime
    // Anchor the release here. A hold between automation events can
    // otherwise ramp from the start of the song in Chromium.
    const envelope=v.gain.gain,held=envelope.value
    if (envelope.cancelAndHoldAtTime) envelope.cancelAndHoldAtTime(now)
    else envelope.cancelScheduledValues(now)
    envelope.setValueAtTime(held,now)
    envelope.linearRampToValueAtTime(0,now+0.006)
    v.output.stop(now+.007)
    window.setTimeout(()=>{v.gain.disconnect();v.trackLevel?.disconnect()},65)
  }

  private launch(offset:number, loop?:Region, frames?:number, repeat=false, replay=false) {
    clearTimeout(this.idleTimer)
    // Older WebViews can retain the zero at the end of an expired sleep
    // envelope while idle. Reopen only that gate, leaving user volume alone.
    if (!Number.isFinite(this.audibleUntil)) {
      const gate=this.sleepGain.gain
      gate.cancelScheduledValues(0)
      gate.value=1
      gate.setValueAtTime(1,this.ctx.currentTime)
    }
    const data = this.data!
    const gain=this.ctx.createGain()
    const native=directMode() && !this.nativeFailed && data.numberOfChannels<=2 && data.sampleRate>=8000 && data.sampleRate<=192000
    // The outgoing voice keeps its own attenuation through the 6 ms fade.
    // Reusing a master gain here makes the previous tail jump on a skip.
    const trackLevel=native?undefined:this.ctx.createGain()
    if(trackLevel) {
      trackLevel.gain.value=this.volumePolicy.gain
      gain.connect(trackLevel).connect(this.input)
    }
    const finish=()=>{
      gain.disconnect()
      trackLevel?.disconnect()
      if (this.voice?.gain!==gain) return
      clearTimeout(this.startupTimer)
      // B -> A is still a single audio-clock operation. Only the outer
      // audition window fades out and restarts. Do not restore the main
      // voice, recount a play, or publish a media/queue update on each lap.
      if(repeat && frames!==undefined && this.resumeAfterPreview) {
        this.launch(offset,loop,frames,true,true)
        return
      }
      this.collect()
      this.visuals(false)
      this.voice = undefined
      this.releaseIfIdle()
      if (this.resumeAfterPreview) this.stopPreview()
      else { this.offset=0;this.loop=this.original;this.changed();this.ended() }
    }
    const error=(err:unknown)=>{
      if(this.voice?.gain!==gain) return
      this.pause()
      this.onError?.(err instanceof Error?err.message:'无法读取下一个音频分段。')
    }
    if(native) {
      this.patch.restore()
      const fallback=(played:number)=>{
        if(this.voice?.gain!==gain)return
        this.nativeFailed=true
        this.silence()
        this.onError?.('系统未能保持原生音轨，已切换到兼容播放。')
        if(frames!==undefined) {this.launch(offset,loop,frames,repeat);return}
        this.offset=positionAt(offset,played,loop)
        if(loop?.limit!==undefined)this.loop={...loop,limit:loop.limit-turnsAt(offset+played,loop)}
        if(this.offset>=data.length){this.offset=0;this.loop=this.original;this.changed();this.ended();return}
        this.launch(this.offset,this.loop)
      }
      const direct=scheduleDirect(data,offset,loop,frames,()=>this.level*this.volumePolicy.gain*this.directEnvelope(),finish,error,fallback,this.curve)
      this.voice={output:direct,direct,gain,offset,loop,counted:0,sample:frames!==undefined}
      // No silent second output competing with AudioTrack. The rendered frame
      // counter (including stalls), not AudioContext time, drives the timeline.
      if(this.ctx.state==='running')void this.ctx.suspend().then(()=>this.wakeDevice(),()=>{})
      if(!replay){this.visuals(true);this.changed()}
      return
    }
    const output='page' in data ?
      scheduleStream(this.ctx,data,gain,offset,loop,frames,finish,error) :
      scheduleBuffer(this.ctx,data,gain,this.patch,offset,loop,frames,finish)
    this.voice={output,gain,trackLevel,offset,loop,counted:0,sample:frames!==undefined}
    this.wakeDevice()
    // A device can also fail to advance without rejecting resume(). Check
    // the audio clock, never the signal level (silent openings are valid).
    const clock=this.ctx.currentTime
    this.startupTimer=window.setTimeout(()=>{
      if(this.voice?.gain!==gain || this.ctx.currentTime>clock)return
      this.wakeDevice()
      this.startupTimer=window.setTimeout(()=>{
        if(this.voice?.gain===gain && this.ctx.currentTime<=clock)
          error(new Error('音频设备没有响应，请检查输出设备后重试。'))
      },2000)
    },800)
    if(!replay) {this.visuals(true);this.changed()}
  }
}
