// Chromium uses linear interpolation when a BufferSource and its graph
// run at different rates. Use the browser's band-limited file converter on
// short, overlapping float PCM windows instead. No quantization or file I/O.
type Run={data:AudioBuffer;from:number;count:number}
type Fetch=(elapsed:number)=>Promise<Run>
const gcd=(a:number,b:number):number=>b?gcd(b,a%b):a

// Window and guard lengths are multiples of a reduced rate ratio. This
// keeps the interpolation phase and sample clock continuous at every join.
export function outputRate(input:number,output:number,channels:number,frames:number) {
  if(input===output || !Number.isSafeInteger(channels) || typeof OfflineAudioContext==='undefined')return
  const unit=input/gcd(input,output)
  const guard=Math.ceil(96/unit)*unit
  // Bound transient memory on high-rate, multi-channel devices.
  if(guard>4096 || channels<1 || channels>8)return
  const step=Math.max(unit,Math.floor(Math.min(input*2,524288/channels,input/output*524288/channels)/unit)*unit)
  const head=Math.min(step,Math.max(unit,Math.floor(.4*input/unit)*unit))
  const context=new OfflineAudioContext(1,1,output)
  const margin=Math.round(guard*output/input)
  const count=(at:number)=>{
    const size=at?step:head
    return frames-at<size+unit?frames-at:size
  }
  async function windowAt(at:number,n:number,fetch:Fetch) {
    const total=n+guard*2
    const bytes=new ArrayBuffer(44+total*channels*4)
    const header=new DataView(bytes)
    header.setUint32(0,0x52494646)
    header.setUint32(4,bytes.byteLength-8,true)
    header.setUint32(8,0x57415645)
    header.setUint32(12,0x666d7420)
    header.setUint32(16,16,true)
    header.setUint16(20,3,true) // IEEE float
    header.setUint16(22,channels,true)
    header.setUint32(24,input,true)
    header.setUint32(28,input*channels*4,true)
    header.setUint16(32,channels*4,true)
    header.setUint16(34,32,true)
    header.setUint32(36,0x64617461)
    header.setUint32(40,bytes.byteLength-44,true)
    const samples=new Float32Array(bytes,44)
    const start=Math.max(0,at-guard),end=Math.min(frames,at+n+guard)
    for(let pos=start;pos<end;) {
      const {data,from,count}=await fetch(pos)
      const length=Math.min(count,end-pos)
      if(length<=0)throw new Error('音频分段长度异常。')
      const base=(pos-at+guard)*channels
      for(let ch=0;ch<channels;ch++) {
        const x=data.getChannelData(ch)
        if(channels===1)samples.set(x.subarray(from,from+length),base)
        else for(let i=0,dst=base+ch;i<length;i++,dst+=channels)samples[dst]=x[from+i]
      }
      pos+=length
    }
    // Extend the last source value through the guard, never borrow music
    // from the outro after a preview has stopped.
    const filled=(end-at+guard)*channels
    for(let i=filled;i<samples.length;i++)samples[i]=samples[i-channels]
    const buffer=await context.decodeAudioData(bytes)
    const length=Math.round(n*output/input)
    if(buffer.sampleRate!==output || buffer.numberOfChannels!==channels || buffer.length<margin+length)
      throw new Error('设备无法转换音频采样率。')
    return {data:buffer,from:margin,count:length}
  }
  return {guard,count,windowAt}
}
