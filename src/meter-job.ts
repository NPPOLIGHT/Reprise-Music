import {dryChannel} from './loop.ts'
import {withReview} from './review-worker.ts'
import {isBuffering,type AudioDataSource} from './stream.ts'

type Measurement={lufs:number|null;peak:number}

// One RPC per chunk is also a task boundary. During seeks and initial
// buffering, hold the next read until the playback queue is replenished.
async function ready(signal:AbortSignal) {
  signal.throwIfAborted()
  while(isBuffering()) {
    await new Promise(done=>setTimeout(done,24))
    signal.throwIfAborted()
  }
}

export async function measureTrack(data:AudioDataSource,signal:AbortSignal):Promise<Measurement> {
  await ready(signal)
  const {sampleRate:rate,numberOfChannels:count,length}=data
  if(count!==1 && count!==2)throw new RangeError('仅支持已渲染的单声道或立体声')
  if(!length)return {lufs:null,peak:0}
  return withReview(signal,async review=>{
    // Never detach channel views from the playback cache. Reuse the same
    // private transfer buffers, including after short final page fragments.
    const size=Math.min(rate*2,131072,length)
    let scratch=Array.from({length:count},()=>new Float32Array(size))
    let frames=0,result:Measurement|undefined
    async function feed(pcm:AudioBuffer) {
      for(let start=0;start<pcm.length;start+=size) {
        await ready(signal)
        const n=Math.min(size,pcm.length-start)
        const windows=scratch.map((part,ch)=>dryChannel(pcm,ch,start,n,part.subarray(0,n)))
        frames+=n
        const reply=await review({meter:true,rate,windows,last:frames===length})
        signal.throwIfAborted()
        scratch=reply.windows.map(part=>new Float32Array(part.buffer))
        result=reply.result
      }
    }
    if('page' in data) {
      for await(const page of data.meterPages(signal)) {
        await feed(page)
        await ready(signal)
      }
    } else await feed(data)
    signal.throwIfAborted()
    if(!result || frames!==length)throw new Error('整曲响度计量未完成')
    return result
  })
}
