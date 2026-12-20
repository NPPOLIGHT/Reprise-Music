import type {NearbyJob,NearbyPoint} from './nearby.ts'
import type {Signal,Match,Assessed} from './analysis.ts'
import type {DeepRequest,StereoRequest,Seam} from './deep.ts'
import type {Choice,Format} from './loop.ts'

declare const ANALYSIS_WORKER:string

type Quick={matches:Match[];small:Signal;transition?:Choice}
export type VerifyRequest={
  match:Match;format:Format;before:number;windows:Float32Array[];paged:boolean
}
type Verified={tested:Assessed|undefined;windows:Float32Array<ArrayBuffer>[]}
export type MeterRequest={meter:true;rate:number;windows:Float32Array[];last:boolean}
type MeterReply={windows:Float32Array<ArrayBuffer>[];result?:{lufs:number|null;peak:number}}
type Job=Signal|DeepRequest|StereoRequest|VerifyRequest|MeterRequest|NearbyJob
export type Review={
  (job:Signal):Promise<Quick>
  (job:DeepRequest):Promise<Seam[]>
  (job:StereoRequest):Promise<Choice|undefined>
  (job:VerifyRequest):Promise<Verified>
  (job:NearbyJob):Promise<NearbyPoint[]>
  (job:MeterRequest):Promise<MeterReply>
}

// A review owns one worker. Keep its compiled code warm for all the stereo
// checks, with only one transferred pair of windows in flight. Never transfer
// an AudioBuffer's channel views or share the worker with a subsequent song.
export async function withReview<T>(signal:AbortSignal,run:(review:Review)=>Promise<T>) {
  signal.throwIfAborted()
  const url=URL.createObjectURL(new Blob([ANALYSIS_WORKER],{type:'text/javascript'}))
  let worker:Worker
  try {worker=new Worker(url)}
  finally {URL.revokeObjectURL(url)}
  let rejectPending:((error:unknown)=>void)|undefined
  const cancel=()=>{
    worker.terminate()
    rejectPending?.(signal.reason)
  }
  signal.addEventListener('abort',cancel,{once:true})
  worker.onerror=e=>{e.preventDefault();rejectPending?.(new Error(e.message))}
  worker.onmessageerror=()=>rejectPending?.(new Error('无法读取分析结果'))

  async function review(job:Job) {
    signal.throwIfAborted()
    if(rejectPending)throw new Error('前一项分析尚未完成')
    let timer=0
    try {
      return await new Promise<Quick|Seam[]|Choice|Verified|MeterReply|NearbyPoint[]|undefined>((resolve,reject)=>{
        rejectPending=reject
        worker.onmessage=({data})=>resolve(data)
        if(!('samples' in job))timer=window.setTimeout(()=>reject(new Error('分析超时')),30000)
        const buffers='windows' in job?job.windows:[('deep' in job?job.signal:job).samples]
        worker.postMessage(job,buffers.map(x=>x.buffer as ArrayBuffer))
      })
    } finally {
      if(timer)clearTimeout(timer)
      rejectPending=undefined
      worker.onmessage=null
    }
  }
  try {return await run(review as Review)}
  finally {
    signal.removeEventListener('abort',cancel)
    if(!signal.aborted)worker.terminate()
  }
}
