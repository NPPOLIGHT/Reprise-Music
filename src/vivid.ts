import {EncodedPacketSink,type InputAudioTrack,type EncodedPacket} from 'mediabunny'
import {renderMode,renderNames,type RenderMode} from './spatial.ts'

declare const VIVID_WASM:string, VIVID_WORKER:string
type Reply={pcm:Float32Array<ArrayBuffer>;rate:number;channels:number;error?:string
  layout:number;objects:number;positioned:number;rendered:RenderMode}
type Block={buffer:AudioBuffer;timestamp:number}

export class VividSink {
  private packets:EncodedPacketSink
  private worker:Worker
  private queue:Promise<void>=Promise.resolve()
  private reject?:(e:unknown)=>void
  private closed=false
  private next?:number
  rate=0
  channels=0
  readonly mode=renderMode()
  layout=0
  objects=0
  private positioned=0
  private rendered:RenderMode=0
  onSpatialChange?:()=>void

  // The decoder sees both look-ahead and review packets. Indicate the maximum
  // number of positioned objects observed, never a live object count.
  get speakerScene() {
    return this.rendered===1 && (this.channels>2 || this.objects>0)
  }
  get separated() {
    return this.rendered===3 && (this.channels>2 || this.objects>0)
  }
  get description() {
    if(!this.objects && this.channels<=2)return this.channels===1?'单声道':'立体声'
    const bed=this.layout?String(this.layout).split('').join('.')+' · ':''
    const objects=!this.objects?'':this.positioned?
      ' · 最多定位 '+this.positioned+'/'+this.objects+' 个对象':
      ' · '+this.objects+' 个对象'+(this.mode?'（暂未定位）':'')
    return bed+this.channels+' 声道 → 立体声 · '+renderNames[this.rendered]+objects
  }

  constructor(track:InputAudioTrack) {
    if(typeof VIVID_WASM==='undefined'||!VIVID_WASM)
      throw new Error('这首臻音全景声使用 AV3A，当前版本未包含解码模块。可改用无损或标准音质。')
    this.packets=new EncodedPacketSink(track)
    const url=URL.createObjectURL(new Blob([VIVID_WORKER],{type:'text/javascript'}))
    try {this.worker=new Worker(url)} finally {URL.revokeObjectURL(url)}
  }
  dispose(){
    this.closed=true
    this.onSpatialChange=undefined
    this.worker.terminate()
    this.reject?.(new DOMException('切歌','AbortError'))
    this.reject=undefined
  }
  private async batch(packets:EncodedPacket[],reset:boolean,init=false) {
    if(this.closed)throw new DOMException('切歌','AbortError')
    // Transfer only owned copies. A packet can point into a large demuxer cache.
    const frames=packets.map(p=>{
      if(!p.data.length||p.data.length>65536)throw new Error('AV3A 帧大小异常。')
      return new Uint8Array(p.data)
    })
    let timer=0
    try {
      return await new Promise<Reply>((resolve,reject)=>{
        this.reject=reject
        timer=window.setTimeout(()=>{reject(new Error('AV3A 解码超时。'));this.dispose()},15000)
        this.worker.onmessage=({data}:{data:Reply})=>{
          if(data.error)reject(new Error('臻音全景声解码失败。'+data.error))
          else resolve(data)
        }
        this.worker.onerror=()=>reject(new Error('无法启动 AV3A 解码模块。'))
        this.worker.postMessage({frames,reset,mode:this.mode,wasm:init?VIVID_WASM:undefined},frames.map(f=>f.buffer))
      })
    } finally {clearTimeout(timer);this.reject=undefined}
  }
  async init() {
    const first=await this.packets.getFirstPacket()
    if(!first)throw new Error('未读到 AV3A 音频帧。')
    const firstFrame=await this.batch([first],false,true)
    this.rate=firstFrame.rate
    this.channels=firstFrame.channels
    this.layout=firstFrame.layout
    this.objects=firstFrame.objects
    this.positioned=firstFrame.positioned
    this.rendered=firstFrame.rendered
  }
  // Keep the state across adjacent pages. After a seek, decode pre-roll
  // from the preceding access units before exposing the requested samples.
  private async decode(start:number,end:number) {
    const sr=this.rate
    const contiguous=this.next!==undefined && Math.abs(start-this.next)<.5/sr
    const first=await this.packets.getPacket(start-(contiguous?0:.14)+.25/sr)
      ??await this.packets.getFirstPacket()
    if(!first)throw new Error('未读到 AV3A 音频帧。')
    let reset=!contiguous || Math.abs(first.timestamp-start)>.5/sr
    this.next=undefined
    const output:Block[]=[]
    const batch:EncodedPacket[]=[]
    const flush=async()=>{
      if(!batch.length)return
      const {pcm,rate,channels,layout,objects,positioned,rendered}=await this.batch(batch,reset)
      if(rate!==sr || channels!==this.channels || layout!==this.layout || objects!==this.objects)
        throw new Error('AV3A 采样率或声道布局在曲中发生变化。')
      if(positioned>this.positioned || (rendered && !this.rendered)) {
        this.positioned=Math.max(this.positioned,positioned)
        this.rendered=rendered||this.rendered
        if(this.onSpatialChange)queueMicrotask(this.onSpatialChange)
      }
      reset=false
      const buffer=new AudioBuffer({sampleRate:sr,length:batch.length*1024,numberOfChannels:2})
      for(let i=0;i<batch.length;i++)for(let ch=0;ch<2;ch++) {
        const offset=i*2048+ch*1024
        buffer.copyToChannel(pcm.subarray(offset,offset+1024),ch,i*1024)
      }
      output.push({buffer,timestamp:batch[0].timestamp})
      batch.length=0
    }
    let until=first.timestamp
    for await(const packet of this.packets.packets(first)) {
      if(packet.timestamp>=end-.5/sr)break
      if(Math.abs(packet.timestamp-until)>1.5/sr)throw new Error('AV3A 帧时间不连续。')
      until=packet.timestamp+1024/sr
      batch.push(packet)
      if(batch.length===16)await flush()
    }
    await flush()
    if(until<end-1.5/sr)throw new Error('AV3A 音频帧不完整。')
    this.next=until
    return output
  }
  async *buffers(start:number,end:number) {
    const blocks=this.queue.then(()=>this.decode(start,end))
    this.queue=blocks.then(()=>{},()=>{})
    yield* await blocks
  }
}
