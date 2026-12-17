import { ADTS, MP3, MP4, WAVE, FLAC, OGG, Input, CustomSource, AudioBufferSink } from 'mediabunny'
import { readRange } from './file-access.ts'
import type { Entry } from './loader.ts'
import { positionAt, totalFrames, turnsAt, seamSamples, type Region } from './loop.ts'

export type AudioDataSource = AudioBuffer | PagedAudio
const makeBuffer=(length:number,sampleRate:number,numberOfChannels:number)=>
  new AudioBuffer({length,sampleRate,numberOfChannels})

/** Seekable input. Cache decoded blocks close to the cursor, never the whole performance. */
export class PagedAudio {
  readonly peaks=new Float32Array(2100)
  readonly duration:number
  readonly block:number
  private reads=new Map<number,Promise<AudioBuffer>>()
  private limit:number
  private closing=false
  private input:Input
  private sink:AudioBufferSink
  private first:number
  readonly length:number
  readonly sampleRate:number
  readonly numberOfChannels:number
  private constructor(input:Input,sink:AudioBufferSink,first:number,
                      length:number,sampleRate:number,numberOfChannels:number) {
    this.input=input
    this.sink=sink
    this.first=first
    this.length=length
    this.sampleRate=sampleRate
    this.numberOfChannels=numberOfChannels
    this.duration=length/sampleRate
    this.block=Math.min(4*sampleRate,Math.floor(2**20/numberOfChannels))
    this.limit=Math.max(4,Math.min(10,Math.floor(16*1024**2/(this.block*numberOfChannels*4))))
  }
  static async open(e:Entry,signal:AbortSignal) {
    signal.throwIfAborted()
    // The source also reads ahead when the decoder has already received its
    // page. Stop those workers at cancellation, before a pending read rejects.
    const abort=()=>input.dispose()
    const input=new Input({formats:[WAVE,FLAC,MP3,MP4,OGG,ADTS],source:new CustomSource({
      getSize:()=>e.file?.size??e.size??0,
      dispose:()=>signal.removeEventListener('abort',abort),
      read:(from,to)=>readRange(e,from,to,signal),maxCacheSize:4*1024**2,prefetchProfile:'fileSystem'
    })})
    signal.addEventListener('abort',abort,{once:true})
    try {
      const track=await input.getPrimaryAudioTrack()
      if (!track || !await track.canDecode()) throw new Error('系统不支持这首长音频的分段解码，请尝试 WAV、FLAC 或 MP3。')
      const [rate,channels,first]=await Promise.all([track.getSampleRate(),track.getNumberOfChannels(),track.getFirstTimestamp()])
      const end=await track.getDurationFromMetadata() ?? await track.computeDuration()
      const length=Math.round((end-first)*rate)
      if (!Number.isSafeInteger(length) || length<rate*.1 || channels>8 || channels<1) throw new Error('无法确定分段音频的长度或声道。')
      signal.throwIfAborted()
      const stream=new PagedAudio(input,new AudioBufferSink(track),first,length,rate,channels)
      await stream.page(0)
      signal.throwIfAborted()
      return stream
    } catch (err) {
      input.dispose()
      throw err
    }
  }
  dispose() {this.closing=true;this.reads.clear();this.input.dispose()}
  get cachedFrames() { return this.reads.size*this.block }
  private async decode(start:number) {
    const sr=this.sampleRate
    const n=Math.min(this.block,this.length-start)
    const out=makeBuffer(n,sr,this.numberOfChannels)
    const stop=this.first+(start+n)/sr
    let filled=0
    for await (const sample of this.sink.buffers(this.first+Math.max(0,start/sr-.14),stop)) {
      if (this.closing) throw new DOMException('切歌','AbortError')
      const block=sample.buffer
      if (block.sampleRate!==sr) throw new Error('音频采样率在曲中发生变化。')
      const pos=Math.round((sample.timestamp-this.first)*sr)-start
      const a=Math.max(0,-pos), b=Math.min(block.length,n-pos)
      if (b<=a) continue
      for(let ch=0;ch<this.numberOfChannels;ch++) out.copyToChannel(
        block.getChannelData(ch).subarray(a,b),ch,pos+a)
      filled+=b-a
    }
    if (!filled) throw new Error('无法读取这段音频，请重新扫描文件夹。')
    this.observe(out,start)
    return out
  }
  private observe(buffer:AudioBuffer,start:number) {
    const x=buffer.getChannelData(0)
    const ratio=this.peaks.length/this.length
    for (let i=0;i<x.length;i+=4) {
      const j=Math.floor((start+i)*ratio)
      this.peaks[j]=Math.max(this.peaks[j],Math.abs(x[i]))
    }
  }
  page(index:number) {
    if (this.closing || index<0 || index*this.block>=this.length) throw new Error('无效音频分段')
    let result=this.reads.get(index)
    if (result) this.reads.delete(index)
    else {
      result=this.decode(index*this.block)
      result.catch(()=>this.reads.delete(index))
    }
    this.reads.set(index,result)
    if(this.reads.size>this.limit) this.reads.delete(this.reads.keys().next().value!)
    return result
  }
  async read(start:number,count:number) {
    if (count<1 || start<0 || start+count>this.length) throw new RangeError('音频读取超出范围')
    if (start%this.block===0 && count===Math.min(this.block,this.length-start))
      return this.page(start/this.block)
    const output=makeBuffer(count,this.sampleRate,this.numberOfChannels)
    let copied=0
    while(copied<count) {
      const index=Math.floor((start+copied)/this.block)
      const data=await this.page(index)
      const offset=(start+copied)%this.block
      const n=Math.min(count-copied,data.length-offset)
      for(let ch=0;ch<this.numberOfChannels;ch++)
        output.copyToChannel(data.getChannelData(ch).subarray(offset,offset+n),ch,copied)
      copied+=n
    }
    return output
  }
  async seam(r:Region) {
    if (r.fade<2) return
    const [left,right]=await Promise.all([this.read(r.b-r.fade,r.fade),this.read(r.a-r.fade,r.fade+2)])
    const channels=(b:AudioBuffer)=>Array.from({length:b.numberOfChannels},(_,ch)=>b.getChannelData(ch))
    const start=channels(right)
    const joined=seamSamples(channels(left),start.map(c=>c.subarray(0,r.fade)),
      start.map(c=>c.subarray(r.fade)),this.sampleRate)
    const buffer=makeBuffer(r.fade,this.sampleRate,this.numberOfChannels)
    joined.forEach((samples,ch)=>buffer.getChannelData(ch).set(samples))
    return buffer
  }
}

/** Return the next contiguous run without crossing a loop or a block edge. */
export function segmentAt(offset:number,elapsed:number,length:number,block:number,loop?:Region) {
  const start=positionAt(offset,elapsed,loop)
  const jumps=turnsAt(offset+elapsed,loop)
  const active=loop && jumps<(loop.limit??Infinity) ? loop:undefined
  const seam=!!active && active.fade>=2 && start>=active.b-active.fade
  const boundary=active?active.b-(seam || active.fade<2 ? 0:active.fade):length
  const frames=Math.min(boundary-start,block-start%block)
  return {start,frames,seam}
}

export type Scheduled={stop:(at:number)=>void;elapsed:(now:number)=>number}

// All times originate in ctx.currentTime. Timers only replenish a look-ahead
// queue. Adjacent chunks share one absolute frame boundary, including B -> A.
export function scheduleStream(
  ctx:BaseAudioContext,source:PagedAudio,gain:GainNode,offset:number,
  loop:Region|undefined,preview:number|undefined,end:()=>void,failed:(err:unknown)=>void
):Scheduled {
  const sr=source.sampleRate
  const duration=preview ?? totalFrames(offset,source.length,loop)
  const nodes=new Set<AudioBufferSourceNode>()
  const played:{start:number;frames:number;when:number}[]=[]
  let closed=false,planned=0,next=0,timer=0,done=0
  let splice:AudioBuffer|undefined
  const clock=(now:number)=>{
    while(played.length && now>=played[0].when+played[0].frames/sr) {
      const run=played.shift()!
      done=run.start+run.frames
    }
    if(!played.length || now<played[0].when) return done
    const run=played[0]
    return run.start+Math.min(run.frames,Math.floor((now-run.when)*sr+.00001))
  }
  async function pump() {
    try {
      while(!closed && planned<duration && (planned===0 || next-ctx.currentTime<9)) {
        const run=segmentAt(offset,planned,source.length,source.block,loop)
        const n=Math.min(duration-planned,run.frames)
        if(n<=0) throw new Error('分段播放位置异常')
        if (loop && run.start<loop.b && loop.b-run.start<=sr*12 && turnsAt(offset+planned,loop)<(loop.limit??Infinity)) {
          // Prefetch the return path ahead of playback. Retain the actual mix
          // so evicting the A-1 or B-1 pages never causes late splice work.
          if (loop.fade>=2 && !splice) splice=await source.seam(loop)
          if(closed) return
          await source.page(Math.floor(loop.a/source.block))
        }
        const data=run.seam?splice!:await source.page(Math.floor(run.start/source.block))
        if(closed) return
        if (!data) throw new Error('接缝缓存不可用')
        const from=run.seam?run.start-loop!.b+loop!.fade:run.start%source.block
        const node=ctx.createBufferSource()
        node.buffer=data
        node.connect(gain)
        if (!planned || next<ctx.currentTime) {
          next=Math.ceil((ctx.currentTime+.045)*ctx.sampleRate)/ctx.sampleRate
          if(!planned) {
            gain.gain.setValueAtTime(0,next)
            gain.gain.linearRampToValueAtTime(1,next+.006)
          }
        }
        nodes.add(node)
        const last=planned+n>=duration
        node.onended=()=>{
          node.disconnect();nodes.delete(node)
          if(last && !closed) end()
        }
        played.push({start:planned,frames:n,when:next})
        node.start(next,from/sr,n/sr)
        planned+=n
        next+=n/sr
        node.stop(next)
        if (preview && last) {
          gain.gain.setValueAtTime(1,next-Math.min(.02,preview/sr/3))
          gain.gain.linearRampToValueAtTime(0,next)
        }
      }
      if (!closed && planned<duration) timer=window.setTimeout(pump,1000)
    } catch(err) {if (!closed) failed(err)}
  }
  void pump()
  return {
    elapsed:clock,
    stop(at) {
      closed=true
      clearTimeout(timer)
      for(const node of nodes) {
        node.onended=()=>node.disconnect()
        node.stop(at)
      }
      nodes.clear()
    }
  }
}
