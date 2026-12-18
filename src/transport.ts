import { positionAt, previewWindow, TailPatch, totalFrames, turnsAt, valid, type Region } from './loop.ts'
import { scheduleStream, type AudioDataSource, type Scheduled } from './stream.ts'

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
    offset:number,loop:Region|undefined,preview:number|undefined,end:()=>void,start:number):Scheduled {
  const rate=data.sampleRate
  let originalTail:AudioBuffer|undefined
  if(loop?.limit && loop.fade>=2 && preview===undefined) {
    // Do not restore the shared buffer before a scheduled source has actually
    // rendered. Keep just the few original milliseconds needed on the last pass.
    patch.restore()
    originalTail=ctx.createBuffer(data.numberOfChannels,loop.fade,rate)
    for(let ch=0;ch<data.numberOfChannels;ch++)
      data.copyFromChannel(originalTail.getChannelData(ch),ch,loop.b-loop.fade)
  }
  patch.apply(data,loop?.limit===0?undefined:loop)
  const primary=voiceFor(ctx,data,loop)
  const nodes=[primary]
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
  const last=nodes[nodes.length-1]
  for(const node of nodes) node.onended=()=>{node.disconnect();if(node===last) end()}
  return {
    elapsed:now=>Math.max(0,Math.floor((now-start)*rate+.00001)),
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
  counted:number; sample:boolean
}

export class Transport {
  private voice?:Voice
  private data?:AudioDataSource
  private original?:Region
  onError?: (message:string)=>void
  private loop?:Region
  private offset = 0
  private patch = new TailPatch()
  private master:GainNode
  readonly input:GainNode
  readonly sleepGain:GainNode
  private visuals:(playing:boolean)=>void
  onListen?: (frames:PlayedFrames)=>void
  audibleUntil=Infinity
  private muted=false
  private idleTimer=0
  private preparing?:symbol
  private startupTimer=0
  private resumeAfterPreview?: {frame:number; playing:boolean}

  constructor(private ctx:AudioContext, private changed:()=>void, private ended:()=>void) {
    this.input=this.ctx.createGain()
    this.master = this.ctx.createGain()
    this.input.connect(this.master)
    this.sleepGain = this.ctx.createGain()
    this.master.connect(this.sleepGain).connect(this.ctx.destination)
    this.visuals = connectMotion(this.sleepGain)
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
  setEffects(last:AudioNode) {
    this.input.disconnect(this.master)
    last.connect(this.master)
  }
  resumeCount(left?:number) {
    if(!this.playing && this.loop?.limit && Number.isInteger(left) && left!>=0 && left!<=this.loop.limit)
      this.loop={...this.loop,limit:left}
  }
  setVolume(level:number) {
    this.collect()
    this.muted=level===0
    this.master.gain.setTargetAtTime(level,this.ctx.currentTime,0.012)
  }
  load(data?:AudioDataSource, loop?:Region) {
    this.silence()
    this.resumeAfterPreview = undefined
    this.patch.restore()
    if(this.data && 'dispose' in this.data && this.data!==data) this.data.dispose()
    this.data = data
    this.offset = 0
    this.original=this.loop=loop
  }
  // A newly analysed streamed loop can be installed without restarting
  // the current voice. A late result after a seek must not make the cursor jump.
  adoptAutomatic(r:Region) {
    if(!this.data || this.previewing || !valid(r,this.data) || this.loop?.limit!==undefined)return false
    if(this.voice) {
      if(!this.voice.output.adopt?.(r))return false
      this.voice.loop=r
    } else if(this.offset>=r.b)return false
    this.original=this.loop=r
    return true
  }
  configure(loop?:Region) {
    const saved = this.resumeAfterPreview
    const resume = saved?.playing ?? this.playing
    const position = saved?.frame ?? this.position
    this.resumeAfterPreview = undefined
    this.silence()
    this.original=this.loop=loop
    this.offset = loop && loop.limit!==0 && position >= loop.b ? loop.a : position
    if (resume) this.play()
    else this.changed()
  }
  seek(frame:number) {
    if (!this.data) return
    this.retainCount()
    const resume = this.resumeAfterPreview?.playing ?? this.playing
    this.resumeAfterPreview = undefined
    this.silence()
    this.offset = Math.max(0,Math.min(Math.round(frame),(this.loop?.limit===0?this.data.length:this.loop?.b ?? this.data.length)-1))
    if (resume) this.play()
    else this.changed()
  }
  play() {
    if (!this.data || this.voice) return
    if (this.offset>=this.data.length) this.offset=0
    if (this.loop && this.loop.limit!==0 && this.offset>=this.loop.b) this.offset=this.loop.a
    this.launch(this.offset,this.loop)
  }
  pause() {
    this.retainCount()
    this.offset = this.resumeAfterPreview?.frame ?? this.position
    this.resumeAfterPreview = undefined
    this.silence()
    this.changed()
  }
  preview(loop:Region) {
    if (!this.data || !valid(loop,this.data)) return
    this.retainCount()
    this.resumeAfterPreview ??= {frame:this.position,playing:this.playing}
    this.silence()
    const {start,frames} = previewWindow(loop,this.data)
    this.launch(start,{...loop,limit:undefined},frames)
  }
  stopPreview() {
    if (!this.resumeAfterPreview) return
    const {playing,frame} = this.resumeAfterPreview
    this.resumeAfterPreview = undefined
    this.silence()
    this.offset = frame
    if (playing) this.play()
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
    if(!voice || this.ctx.state==='running')return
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
    if (v.gain.gain.cancelAndHoldAtTime) v.gain.gain.cancelAndHoldAtTime(now)
    else v.gain.gain.cancelScheduledValues(now)
    v.gain.gain.linearRampToValueAtTime(0,now+0.006)
    v.output.stop(now+.007)
    window.setTimeout(()=>v.gain.disconnect(),65)
  }

  private launch(offset:number, loop?:Region, frames?:number) {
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
    gain.connect(this.input)
    const finish=()=>{
      gain.disconnect()
      if (this.voice?.gain!==gain) return
      clearTimeout(this.startupTimer)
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
    const start=Math.ceil((this.ctx.currentTime+.008)*this.ctx.sampleRate)/this.ctx.sampleRate
    const output='page' in data ?
      scheduleStream(this.ctx,data,gain,offset,loop,frames,finish,error) :
      scheduleBuffer(this.ctx,data,gain,this.patch,offset,loop,frames,finish,start)
    this.voice={output,gain,offset,loop,counted:0,sample:frames!==undefined}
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
    this.visuals(true)
    this.changed()
  }
}
