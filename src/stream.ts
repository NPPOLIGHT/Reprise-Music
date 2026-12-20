import {outputRate} from './output-rate.ts'
import { ADTS, MP3, MP4, WAVE, FLAC, OGG, Input, CustomSource, AudioBufferSink, type InputAudioTrack } from 'mediabunny'
import type { EdgeMeter } from './automatic.ts'
import { VividSink } from './vivid.ts'
import { BLOCK,type AudioSource } from './file-access.ts'
import {hosted,windows} from './native.ts'
import { positionAt, totalFrames, turnsAt, seamSamples, type Region } from './loop.ts'

export type AudioDataSource = AudioBuffer | PagedAudio
// Only pending reads for live playback/preview have priority. A review may
// decode for minutes and must not permanently starve the visible thumbnails.
const waiting=new Set<symbol>()
export const isBuffering=()=>waiting.size>0

export type ReviewPcm = {buffer:AudioBuffer;block:number}
// An async iterator over already buffered packets can chain microtasks for
// an entire recording. Explicit task boundaries let paint, seek and abort run.
function yieldAudio(review=false) {
  const env=globalThis as typeof globalThis & {scheduler?:{yield?:()=>Promise<void>}}
  // A chain of boosted scheduler continuations can starve WebView2 input
  // while processing in-memory PCM. Use an ordinary task in that case.
  return (!review?env.scheduler?.yield?.():undefined)??new Promise<void>(done=>setTimeout(done,0))
}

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
  private continuous=false
  private input:Input
  private sink:AudioBufferSink|VividSink
  get vivid(){return this.sink instanceof VividSink?this.sink:undefined}
  get vividChannels(){return this.vivid?.channels??0}
  // Derived PCM depends on the actual selected track and decoder profile.
  // The digest used for manual loop points remains the same in every mode.
  renderKey=''
  compatibleTrack=''
  private first:number
  private reviewSource?:AudioSource
  private meterSource?:AudioSource
  private meterSignal?:AbortSignal
  readonly length:number
  readonly sampleRate:number
  readonly numberOfChannels:number
  private constructor(input:Input,sink:AudioBufferSink|VividSink,first:number,
                      length:number,sampleRate:number,numberOfChannels:number) {
    this.input=input
    this.sink=sink
    this.first=first
    this.length=length
    this.sampleRate=sampleRate
    this.numberOfChannels=numberOfChannels
    this.duration=length/sampleRate
    this.block=sink instanceof VividSink?32*1024:Math.min(4*sampleRate,Math.floor(2**20/numberOfChannels))
    this.limit=Math.max(4,Math.min(10,Math.floor(16*1024**2/(this.block*numberOfChannels*4))))
  }
  static async open(e:AudioSource,signal:AbortSignal,cached?:(renderKey:string)=>AudioBuffer|undefined,metering=false) {
    signal.throwIfAborted()
    // The source also reads ahead when the decoder has already received its
    // page. Stop those workers at cancellation, before a pending read rejects.
    const reads=new AbortController()
    let vivid:VividSink|undefined
    const abort=()=>input.dispose()
    const input=new Input({formats:[WAVE,FLAC,MP3,MP4,OGG,ADTS],source:new CustomSource({
      getSize:()=>e.size,
      dispose:()=>{signal.removeEventListener('abort',abort);reads.abort();vivid?.dispose()},
      // IPC has higher latency than Blob.slice. Use the library's larger
      // sequential prefetch profile, still reading only the granted local file.
      read:(from,to)=>e.read(from,to,reads.signal),maxCacheSize:(metering?2:hosted?8:4)*1024**2,
      prefetchProfile:hosted && !metering?'network':'fileSystem'
    })})
    signal.addEventListener('abort',abort,{once:true})
    try {
      const mp4=e.kind==='M4A'||e.kind==='MP4'
      const isVivid=async(t:InputAudioTrack)=>String(await t.getInternalCodecId()).toLowerCase()==='av3a'
      // On hybrid albums, prefer the same AV3A recording in all three profiles.
      // Only fall back to a separate track when AV3A cannot be initialized.
      let track=await input.getPrimaryAudioTrack(mp4?{filter:isVivid}:undefined)
      signal.throwIfAborted()
      let compatibleTrack=''
      if(mp4 && track) {
        try {
          vivid=new VividSink(track)
          await vivid.init()
        } catch(error) {
          vivid?.dispose()
          vivid=undefined
          signal.throwIfAborted()
          track=await input.getPrimaryAudioTrack({filter:async t=>!await isVivid(t) && t.canDecode()})
          if(!track)throw error
          compatibleTrack=String(await track.getCodec()??await track.getInternalCodecId()).toUpperCase()
        }
      } else if(mp4)track=await input.getPrimaryAudioTrack({filter:t=>t.canDecode()})
      signal.throwIfAborted()
      if (!track || (!vivid && !mp4 && !await track.canDecode())) throw new Error('系统不支持这首长音频的分段解码，请尝试 WAV、FLAC 或 MP3。')
      const [rate,channels,first]=await Promise.all([vivid?.rate??track.getSampleRate(),vivid?2:track.getNumberOfChannels(),track.getFirstTimestamp()])
      const end=await track.getDurationFromMetadata() ?? await track.computeDuration()
      const length=Math.round((end-first)*rate)
      if (!Number.isSafeInteger(length) || length<rate*.1 || channels>8 || channels<1) throw new Error('无法确定分段音频的长度或声道。')
      signal.throwIfAborted()
      const stream=new PagedAudio(input,vivid??new AudioBufferSink(track),first,length,rate,channels)
      stream.compatibleTrack=compatibleTrack
      if(vivid) {
        // Only spatial object mixes changed when restoring muted objects.
        const revision=vivid.objects && vivid.mode?'av3a-v3':vivid.mode>=2?'av3a-v2':'av3a-v1'
        stream.renderKey=[revision,track.id,vivid.mode,vivid.layout,vivid.channels,vivid.objects,rate].join('-')
      }
      else if(compatibleTrack)stream.renderKey=['alt',track.id,compatibleTrack,channels,rate].join('-')
      // Read the first page of object streams to prime dynamic metadata even
      // when an earlier visit cached the same audio.
      const head=vivid?.objects?undefined:cached?.(stream.renderKey)
      // WAV and FLAC have a continuous sample clock. A missing decoded
      // packet is not a silent passage or a container edit.
      stream.continuous=e.kind==='FLAC'||e.kind==='WAV'
      // A meter uses its own decoder, reads each page once, and never
      // populates the playback LRU or starts the Windows full-track path.
      if(metering) {
        stream.meterSignal=signal
        return stream
      }
      stream.meterSource=e
      // On Windows, thousands of WebCodecs callbacks can crowd out both
      // playback and the editor. Only consider a bounded, on-demand decode.
      const ram=(navigator as Navigator & {deviceMemory?:number}).deviceMemory
      if(windows && e.kind==='FLAC' && !e.file && (ram===undefined || ram>=4) &&
         rate<=48000 && channels<=2 && stream.duration<=360 &&
         e.size<=48*1024**2 && length*channels*4<=112*1024**2)stream.reviewSource=e
      // Only reuse an immutable first page. Each new play still opens a
      // fresh, authorised source with its own decoder and abort lifetime.
      if(head && head.length===Math.min(length,stream.block) &&
         head.numberOfChannels===channels && head.sampleRate===rate) {
        stream.observe(head,0)
        stream.reads.set(0,Promise.resolve(head))
      } else await stream.page(0)
      signal.throwIfAborted()
      return stream
    } catch (err) {
      input.dispose()
      throw err
    }
  }
  dispose() {this.closing=true;this.reads.clear();this.input.dispose()}
  get cachedFrames() { return this.reads.size*this.block }

  // Sharing page() would evict the playhead. Even bypassing its LRU would
  // still move the seek cursor of stateful decoders. Share only the granted
  // read-only source and keep at most one decoded meter page in flight.
  private async analysisReader(signal:AbortSignal) {
    signal.throwIfAborted()
    if(this.closing || !this.meterSource)throw new DOMException('切歌','AbortError')
    const reader=await PagedAudio.open(this.meterSource,signal,undefined,true)
    if(this.closing || signal.aborted || reader.renderKey!==this.renderKey ||
       reader.sampleRate!==this.sampleRate || reader.numberOfChannels!==this.numberOfChannels ||
       reader.length!==this.length) {
      reader.dispose()
      throw new Error('分析期间音频或输出配置已更换')
    }
    return reader
  }
  // Inspect cached playback pages without reordering them. Only a miss
  // opens an independent decoder. The caller reads one page at a time.
  async withNearbyReader<T>(signal:AbortSignal,run:(read:(i:number)=>Promise<AudioBuffer>)=>Promise<T>) {
    let reader:PagedAudio|undefined
    try {
      return await run(async i=>{
        signal.throwIfAborted()
        if(this.closing)throw new DOMException('切歌','AbortError')
        const live=this.reads.get(i)
        if(live)return live
        reader??=await this.analysisReader(signal)
        return reader.decode(i*reader.block)
      })
    } finally {reader?.dispose()}
  }
  async *meterPages(signal:AbortSignal) {
    const reader=await this.analysisReader(signal)
    try {
      for(let start=0;start<this.length;start+=reader.block) {
        signal.throwIfAborted()
        if(this.closing)throw new DOMException('切歌','AbortError')
        const page=await reader.decode(start)
        signal.throwIfAborted()
        yield page
      }
    } finally {reader.dispose()}
  }
  private async decode(start:number,retry=false):Promise<AudioBuffer> {
    const sr=this.sampleRate
    const n=Math.min(this.block,this.length-start)
    const out=makeBuffer(n,sr,this.numberOfChannels)
    const stop=this.first+Math.min(this.duration,(start+n)/sr+(retry?.1:0))
    const preroll=this.vividChannels?0:retry?.75:.14
    let filled=0,hole=false
    const signal=this.meterSignal
    let nextYield=signal?performance.now()+4:0
    for await (const sample of this.sink.buffers(this.first+Math.max(0,start/sr-preroll),stop)) {
      if (this.closing) throw new DOMException('切歌','AbortError')
      if(signal) {
        signal.throwIfAborted()
        if(performance.now()>=nextYield || isBuffering()) {
          await yieldAudio(true)
          while(isBuffering() && !signal.aborted)await new Promise(done=>setTimeout(done,24))
          signal.throwIfAborted()
          nextYield=performance.now()+4
        }
      }
      const block=sample.buffer
      if (block.sampleRate!==sr) throw new Error('音频采样率在曲中发生变化。')
      const pos=Math.round((sample.timestamp-this.first)*sr)-start
      const a=Math.max(0,-pos), b=Math.min(block.length,n-pos)
      if (b<=a) continue
      for(let ch=0;ch<this.numberOfChannels;ch++) out.copyToChannel(
        block.getChannelData(ch).subarray(a,b),ch,pos+a)
      if(pos+a>filled)hole=true
      filled=Math.max(filled,pos+b)
    }
    // A successful iterator can still end early. Retry once with a wider
    // decode window, never count overlapping samples twice or cache a
    // zero-filled gap. Real digital silence includes valid decoded frames.
    if(this.continuous && (hole || filled<n)) {
      if(!retry && !this.closing)return this.decode(start,true)
      throw new Error('无损音频分段不完整，请检查原文件或重新下载。')
    }
    if (!filled) throw new Error('无法读取这段音频，请重新扫描文件夹。')
    if(!signal)this.observe(out,start)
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
      result.catch(()=>{if(this.reads.get(index)===result)this.reads.delete(index)})
    }
    this.reads.set(index,result)
    if(this.reads.size>this.limit) this.reads.delete(this.reads.keys().next().value!)
    return result
  }
  async read(start:number,count:number,review?:ReviewPcm) {
    if (count<1 || start<0 || start+count>this.length) throw new RangeError('音频读取超出范围')
    if(review) {
      const part=makeBuffer(count,this.sampleRate,this.numberOfChannels)
      for(let ch=0;ch<this.numberOfChannels;ch++)
        review.buffer.copyFromChannel(part.getChannelData(ch),ch,start)
      return part
    }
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
  get reviewBytes() {return this.reviewSource?this.length*this.numberOfChannels*4:0}
  async decodeReview(signal:AbortSignal):Promise<ReviewPcm|undefined> {
    if(!this.reviewSource)return
    const source=this.reviewSource
    // Keep the preloaded windows, NCM conversion and cancellation bounded.
    // This input is independent of the playback demuxer and its seek queue.
    const bytes=new Uint8Array(source.size)
    for(let from=0;from<source.size;from+=3*BLOCK) {
      signal.throwIfAborted()
      bytes.set(await source.read(from,Math.min(source.size,from+3*BLOCK),signal),from)
    }
    signal.throwIfAborted()
    // Preserve the FLAC packet boundaries, including rounding where a
    // downsampling bin spans two packets. Other layouts use the usual path.
    if(bytes.length<42 || this.first!==0)return
    const header=new DataView(bytes.buffer)
    const block=header.getUint16(8)
    if(header.getUint32(0)!==0x664c6143 || (header.getUint8(4)&127)!==0 ||
       block<256 || header.getUint16(10)!==block || (header.getUint8(21)&15)!==0 ||
       header.getUint32(22)!==this.length)return
    const decoder=new OfflineAudioContext(1,1,this.sampleRate)
    const buffer=await decoder.decodeAudioData(bytes.buffer)
    signal.throwIfAborted()
    await yieldAudio(true)
    signal.throwIfAborted()
    if(buffer.length!==this.length || buffer.sampleRate!==this.sampleRate ||
       buffer.numberOfChannels!==this.numberOfChannels)return
    const head=await this.page(0)
    signal.throwIfAborted()
    for(let ch=0;ch<this.numberOfChannels;ch++) {
      const a=head.getChannelData(ch),b=buffer.getChannelData(ch)
      for(let i=0;i<a.length;i++)if(a[i]!==b[i])return
    }
    return {buffer,block}
  }
  private async *reviewBlocks(review?:ReviewPcm) {
    if(review) {
      const {buffer,block}=review
      const a=buffer.getChannelData(0),b=buffer.numberOfChannels>1?buffer.getChannelData(1):a
      for(let offset=0;offset<buffer.length;offset+=block)
        yield {offset,a:a.subarray(offset,offset+block),b:b.subarray(offset,offset+block)}
      return
    }
    if(this.vividChannels) {
      // Yield between pages so a review cannot monopolize the AV3A worker.
      for(let offset=0;offset<this.length;offset+=this.block) {
        const buffer=await this.page(offset/this.block)
        yield {offset,a:buffer.getChannelData(0),b:buffer.getChannelData(1)}
      }
      return
    }
    for await(const {buffer,timestamp} of this.sink.buffers(this.first,this.first+this.duration)) {
      if(buffer.sampleRate!==this.sampleRate)throw new Error('音频已更换')
      const offset=Math.round((timestamp-this.first)*this.sampleRate)
      const a=buffer.getChannelData(0),b=buffer.numberOfChannels>1?buffer.getChannelData(1):a
      yield {offset,a,b}
    }
  }
  // A bounded, single sequential pass for normal-length songs on phones.
  // Retain only two downsampled channels until the phase check, then send
  // one to the worker. Native-rate PCM stays in the page cache.
  async overview(signal:AbortSignal,review?:ReviewPcm,background?:()=>Promise<void>,meter?:EdgeMeter) {
    const sr=this.sampleRate,stride=Math.max(1,Math.round(sr/4200))
    const n=Math.floor(this.length/stride)
    if(n>2_400_000)throw new RangeError('长音频改用首尾分析')
    let left=new Float32Array(n),frames=0,nextYield=performance.now()+4
    const right=new Float32Array(n)
    for await(const {a,b,offset} of this.reviewBlocks(review)) {
      if(performance.now()>=nextYield) {
        if(background)await background()
        else await yieldAudio(!!review)
        nextYield=performance.now()+4
      }
      signal.throwIfAborted()
      if(this.closing)throw new Error('音频已更换')
      meter?.add(offset,a===b?[a]:[a,b])
      const stop=Math.min(a.length,n*stride-offset)
      let i=Math.max(0,-offset)
      frames+=Math.max(0,stop-i)
      while(i<stop) {
        const pos=Math.floor((offset+i)/stride)
        const until=Math.min(stop,(pos+1)*stride-offset)
        let l=0,r=0
        for(;i<until;i++){l+=a[i];r+=b[i]}
        left[pos]+=l/stride
        right[pos]+=r/stride
      }
    }
    if(frames<this.length*.97)throw new Error('音频预览不完整')
    let l=0,r=0,both=0
    for(let i=0;i<n;i++) {
      if((i&65535)===0 && performance.now()>=nextYield) {
        if(background)await background()
        else await yieldAudio(!!review)
        signal.throwIfAborted()
        nextYield=performance.now()+4
      }
      l+=left[i]**2;r+=right[i]**2;both+=(left[i]+right[i])**2
      const bin=Math.floor(i*this.peaks.length/n)
      this.peaks[bin]=Math.max(this.peaks[bin],Math.abs(left[i]),Math.abs(right[i]))
    }
    if(both<(l+r)*.15) {if(r>l)left=right}
    else for(let i=0;i<n;i++)left[i]=(left[i]+right[i])*.5
    return {samples:left,rate:sr/stride,stride}
  }
  async seam(r:Region) {
    if (r.fade<2) return
    const tail=this.read(r.b-r.fade,r.fade)
    const incoming=()=>this.read(r.a-r.fade,r.fade+2)
    // A single AV3A decoder carries state across adjacent pages. Finish
    // each long window in sequence to avoid a seek and reset at every page.
    const [left,right]=this.vividChannels && r.fade>this.block ?
      [await tail,await incoming()] : await Promise.all([tail,incoming()])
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

export type Scheduled={stop:(at:number)=>void;elapsed:(now:number)=>number;adopt?:(r:Region)=>boolean}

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
  let closed=false,planned=0,next=0,timer=0,done=0,reserved=offset
  const ticket=Symbol()
  let splice:AudioBuffer|undefined
  let releaseAt:number|undefined
  const clock=(now:number)=>{
    while(played.length && now>=played[0].when+played[0].frames/sr) {
      const run=played.shift()!
      done=run.start+run.frames
    }
    if(!played.length || now<played[0].when) return done
    const run=played[0]
    return run.start+Math.min(run.frames,Math.floor((now-run.when)*sr+.00001))
  }
  const convert=outputRate(sr,ctx.sampleRate,source.numberOfChannels,duration)
  async function fetchRun(elapsed:number) {
    if(closed)throw new DOMException('已取消播放','AbortError')
    const run=segmentAt(offset,elapsed,source.length,source.block,loop)
    if(loop && run.start<loop.b && loop.b-run.start<=sr*12 &&
       turnsAt(offset+elapsed,loop)<(loop.limit??Infinity)) {
      // Keep the actual splice until the voice ends, even if the pages
      // holding the original tail have already been evicted.
      if(loop.fade>=2 && !splice)splice=await source.seam(loop)
      if(!closed)await source.page(Math.floor(loop.a/source.block))
      if(closed)throw new DOMException('已取消播放','AbortError')
    }
    const data=run.seam?splice!:await source.page(Math.floor(run.start/source.block))
    if(!data)throw new Error('接缝缓存不可用')
    const from=run.seam?run.start-loop!.b+loop!.fade:run.start%source.block
    return {data,from,count:run.frames}
  }
  async function pump() {
    try {
      // Retire old runs even while the UI is hidden. Keep a short history
      // so the sleep timer can still report its exact earlier cut-off.
      clock(ctx.currentTime-30)
      while(!closed && planned<duration && (planned===0 || next-ctx.currentTime<9)) {
        // Keep accounting, bookmarks and the loop itself on the source
        // clock. Only the bounded window submitted to the device is converted.
        const n=convert?convert.count(planned):Math.min(duration-planned,
          segmentAt(offset,planned,source.length,source.block,loop).frames)
        if(n<=0)throw new Error('分段播放位置异常')
        reserved=offset+planned+n+(convert?.guard??0)
        waiting.add(ticket)
        const {data,from,count}=convert?await convert.windowAt(planned,n,fetchRun):await fetchRun(planned)
        if(closed)return
        waiting.delete(ticket)
        const node=ctx.createBufferSource()
        node.buffer=data
        node.connect(gain)
        // If the following page arrives in time, cancel the provisional
        // release before it can touch a single sample. On actual starvation
        // fade the resumed page in, without advancing through the lost time.
        const recovering=releaseAt!==undefined && ctx.currentTime>=releaseAt
        if(releaseAt!==undefined && !recovering)gain.gain.cancelScheduledValues(releaseAt)
        releaseAt=undefined
        const late=next<ctx.currentTime
        if (!planned || late) {
          // Page zero is primed. A fresh start can use a short lead, while
          // seeks and recovery from a late read keep the longer runway.
          const lead=!planned && !offset && !loop && preview===undefined ? .015 : .045
          next=Math.ceil((ctx.currentTime+lead)*ctx.sampleRate)/ctx.sampleRate
        }
        if(!planned || late || recovering) {
          gain.gain.setValueAtTime(0,next)
          gain.gain.linearRampToValueAtTime(1,next+.006)
        }
        const last=planned+n>=duration
        node.onended=()=>{
          node.disconnect();nodes.delete(node)
          if(last && !closed) end()
        }
        node.start(next,from/data.sampleRate,convert?count/data.sampleRate:n/sr)
        nodes.add(node)
        played.push({start:planned,frames:n,when:next})
        planned+=n
        next+=n/sr
        node.stop(next)
        if(!last && n>sr*.012 && typeof gain.gain.cancelScheduledValues==='function') {
          releaseAt=next-.006
          gain.gain.setValueAtTime(1,releaseAt)
          gain.gain.linearRampToValueAtTime(0,next)
        }
        if (preview && last) {
          gain.gain.setValueAtTime(1,next-Math.min(.02,preview/sr/3))
          gain.gain.linearRampToValueAtTime(0,next)
        }
      }
      if (!closed && planned<duration) timer=window.setTimeout(pump,1000)
    } catch(err) {queueMicrotask(()=>{if (!closed) failed(err)})}
    finally {waiting.delete(ticket)}
  }
  void pump()
  return {
    elapsed:clock,
    adopt(nextLoop) {
      // Analysis may finish during an awaited page read. Never replace audio
      // already scheduled, nor shrink the boundary inside an in-flight read.
      if(closed || preview!==undefined || !loop ||
        loop.limit!==undefined || nextLoop.limit!==undefined || reserved>=nextLoop.b-nextLoop.fade ||
        reserved>=loop.b-loop.fade || splice ||
        (loop.fade>0 && loop.b-reserved<=sr*12))
        return false
      loop=nextLoop
      return true
    },
    stop(at) {
      closed=true
      waiting.delete(ticket)
      clearTimeout(timer)
      for(const node of nodes) {
        node.onended=()=>node.disconnect()
        node.stop(at)
      }
      nodes.clear()
    }
  }
}
