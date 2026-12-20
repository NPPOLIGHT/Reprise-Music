import {tiers} from './tiers.ts'
import {reduce,type Signal} from './analysis.ts'
import {dryChannel,type Choice} from './loop.ts'
import {isBuffering,type AudioDataSource} from './stream.ts'
import {withReview,type Review} from './review-worker.ts'
import type {Seam} from './deep.ts'

// The audio scheduler always gets first refusal. An idle timeout also
// permits work while a WebView is continuously animating.
async function idle(signal:AbortSignal) {
  do {
    signal.throwIfAborted()
    await new Promise<void>(done=>{
      const finish=()=>{
        signal.removeEventListener('abort',cancel)
        done()
      }
      const available=typeof requestIdleCallback==='function' && typeof cancelIdleCallback==='function'
      const cancel=()=>{
        if(available)cancelIdleCallback(handle)
        else clearTimeout(handle)
        finish()
      }
      const handle=available?requestIdleCallback(finish,{timeout:600}):window.setTimeout(finish,24)
      signal.addEventListener('abort',cancel,{once:true})
    })
    signal.throwIfAborted()
  } while(isBuffering())
}

// A quick-only cache entry (or an interrupted job) has no signal.
// Rebuild a bounded overview in short slices, without a second full decode.
async function recover(data:AudioDataSource,signal:AbortSignal):Promise<Signal> {
  if('page' in data)return data.overview(signal,undefined,()=>idle(signal))
  const sr=data.sampleRate
  const stride=Math.max(1,Math.round(sr/4200))
  const samples=new Float32Array(Math.floor(data.length/stride))
  for(let offset=0;offset<samples.length;offset+=32768) {
    await idle(signal)
    const size=Math.min(32768,samples.length-offset)
    const channels=Array.from({length:data.numberOfChannels},(_,ch)=>
      dryChannel(data,ch,offset*stride,size*stride))
    samples.set(reduce(channels,sr).samples,offset)
  }
  return {samples,stride,rate:sr/stride}
}

async function check(review:Review,data:AudioDataSource,seam:Seam,signal:AbortSignal) {
  const {sampleRate,length,numberOfChannels}=data
  const half=Math.round(sampleRate*.32)
  const windows=Array.from({length:numberOfChannels},()=>new Float32Array(4*half))
  for(const [index,time] of [seam.a,seam.b].entries()) {
    await idle(signal)
    const start=Math.round(time*sampleRate)-half
    if(start<0||start+2*half>length)return
    if('page' in data) {
      const buffer=await data.read(start,half*2)
      signal.throwIfAborted()
      windows.forEach((part,ch)=>part.set(buffer.getChannelData(ch),index*half*2))
    } else {
      windows.forEach((part,ch)=>part.set(dryChannel(data,ch,start,half*2),index*half*2))
    }
  }
  return review({format:{sampleRate,length},seam,windows})
}

export async function deeper(data:AudioDataSource,choices:Choice[],minSpan:number,signal:AbortSignal,small?:Signal) {
  await idle(signal)
  const overview=small??await recover(data,signal)
  const quick=choices.find(c=>c.strong)
  const reference=quick && {a:quick.a/data.sampleRate,b:quick.b/data.sampleRate}
  return withReview(signal,async review=>{
    const candidates=await review({deep:true,signal:overview,minSpan,reference})
    const additions:Choice[]=[]
    for(const seam of candidates) {
      const pick=await check(review,data,seam,signal)
      if(!pick)continue
      // Spectral matches can extend the loop, but a single local correlation
      // peak is insufficient to promote one over a verified repeating phrase.
      additions.push({...pick,strong:false,method:'spectrum'})
    }
    return additions.length?tiers([...choices,...additions],data.sampleRate):choices
  })
}
