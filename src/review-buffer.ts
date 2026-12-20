import {Downmix,type Signal} from './analysis.ts'
import {EdgeMeter} from './automatic.ts'
import {dryChannel} from './loop.ts'

// Avoid blocking input with a full-song pass. An ordinary task boundary
// lets a queued pointer, seek, pause or abort win over the next chunk.
export async function bufferOverview(data:AudioBuffer,signal:AbortSignal) {
  const {length,sampleRate,numberOfChannels}=data
  const stride=Math.max(1,Math.round(sampleRate/4200))
  // Align with both reduction and 10 ms energy bins, so splitting the song
  // cannot change the order of additions at an energy threshold.
  const unit=Math.max(1,Math.round(sampleRate*.01))*stride
  const frames=Math.max(1,Math.floor(131072/unit/numberOfChannels))*unit
  const scratch=Array.from({length:numberOfChannels},()=>new Float32Array(Math.min(frames,length)))
  const bins=new Float32Array(Math.min(length,2100))
  const active=new Set<number>()
  const meter=new EdgeMeter(data)
  const mix=new Downmix()
  const small:Signal|undefined=length>=7*sampleRate&&length<=1200*sampleRate?
    {samples:new Float32Array(Math.floor(length/stride)),stride,rate:sampleRate/stride}:undefined
  let deadline=performance.now()+3
  const pause=async()=>{
    await new Promise<void>(done=>setTimeout(done,0))
    signal.throwIfAborted()
    deadline=performance.now()+3
  }
  signal.throwIfAborted()
  for(let offset=0,bin=0;offset<length;offset+=frames) {
    if(performance.now()>=deadline)await pause()
    const size=Math.min(frames,length-offset)
    const channels=scratch.map((x,ch)=>dryChannel(data,ch,offset,size,x.subarray(0,size)))
    meter.add(offset,channels)
    if(small && channels.length>1)mix.measure(channels[0],channels[1],offset)
    // A waveform bin may straddle two reads. Accumulate the maximum on
    // both sides and preserve all channels, including surround recordings.
    for(let start=offset;start<offset+size;) {
      const boundary=Math.floor((bin+1)*length/bins.length)
      const end=Math.min(offset+size,boundary)
      for(let ch=0;ch<channels.length;ch++) {
        let peak=0
        const channel=channels[ch]
        for(let i=start-offset;i<end-offset;i++)peak=Math.max(peak,Math.abs(channel[i]))
        bins[bin]=Math.max(bins[bin],peak)
        if(ch<2 && peak>1e-6)active.add(ch)
      }
      if(end===boundary)bin++
      start=end
    }
  }
  if(small) {
    // Use scratch storage again after the global L/R phase is known.
    // dryChannel masks any live fade changes between these passes.
    for(let offset=0;offset<length;offset+=frames) {
      if(performance.now()>=deadline)await pause()
      const size=Math.min(frames,length-offset)
      const read=(ch:number)=>dryChannel(data,ch,offset,size,scratch[ch].subarray(0,size))
      const l=read(0),r=numberOfChannels>1?read(1):l
      mix.write(l,r,stride,small.samples.subarray(offset/stride,(offset+size)/stride))
    }
  }
  return {small,fallback:meter.finish(),peaks:bins,active:[...active].sort()}
}
