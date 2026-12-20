import { assess,describe,search,verify,type Signal } from './analysis.ts'
import {breath} from './breath.ts'
import {checkSeam,longSeams,type DeepRequest,type StereoRequest} from './deep.ts'
import type {VerifyRequest,MeterRequest} from './review-worker.ts'
import {nearbyPoints} from './nearby-score.ts'
import type {NearbyJob} from './nearby.ts'
import {LoudnessMeter} from './loudness.ts'

// withReview owns the worker for the lifetime of exactly one track job.
let meter:LoudnessMeter|undefined

self.onmessage = ({data}:MessageEvent<Signal|DeepRequest|StereoRequest|VerifyRequest|MeterRequest|NearbyJob>) => {
  if('nearby' in data)self.postMessage(nearbyPoints(data))
  else if('meter' in data) {
    const {rate,windows,last}=data
    meter??=new LoudnessMeter(rate,windows.length)
    meter.push(windows)
    const result=last?meter.finish():undefined
    if(last)meter=undefined
    self.postMessage({windows,result},{transfer:windows.map(win=>win.buffer as ArrayBuffer)})
  } else if('deep' in data)self.postMessage(longSeams(data.signal,data.minSpan,data.reference))
  else if('seam' in data)self.postMessage(checkSeam(data))
  else if('match' in data) {
    const {format,match,before,windows,paged}=data
    // Buffered playback filters silent channels over the whole song. For
    // paged playback retain the original per-window silence test.
    const channels=paged?windows.filter(ch=>ch.some(x=>Math.abs(x)>1e-6)):windows
    const local={...match,a:before,b:before+windows[0].length/2}
    const proof=channels.length?verify(local,channels,format.sampleRate):undefined
    self.postMessage({tested:assess(match,proof,format),windows},
      {transfer:windows.map(win=>win.buffer as ArrayBuffer)})
  } else {
    // Hand the same allocation back. Only the current track can retain it.
    const info=describe(data)
    const matches=info?search(data,info):[]
    const transition=info?breath(data,info):undefined
    self.postMessage({matches,small:data,transition},{transfer:[data.samples.buffer as ArrayBuffer]})
  }
}
