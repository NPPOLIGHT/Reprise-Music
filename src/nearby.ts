import {dryChannel,minimum,type Region} from './loop.ts'
import type {AudioDataSource} from './stream.ts'

export type Endpoint='a'|'b'
export type NearbyPoint={frame:number;match:'wave'|'spectrum'|'level'}
export type NearbyJob={
  nearby:Endpoint; frame:number; lo:number; hi:number; rate:number; fade:number
  a:number; b:number; split:number; windows:Float32Array[]
}

// Two local windows in one private allocation per channel. Read only the pages
// touched by this request and never transfer (detach) the player's PCM.
export async function nearbyJob(data:AudioDataSource,r:Region,key:Endpoint,
    signal:AbortSignal,ready:()=>Promise<void>,cache=new Map<number,AudioBuffer>()):Promise<NearbyJob|undefined> {
  const rate=data.sampleRate
  const frame=r[key],radius=Math.round(rate*.70)
  const min=Math.max(minimum(data),r.fade*4)
  // Keep the opposite endpoint, pre-roll, repeat count and fade unchanged.
  const lo=Math.max(-radius,(key==='a'?r.fade:r.a+min)-frame)
  const hi=Math.min(radius,(key==='a'?r.b-min:data.length)-frame)
  if(hi-lo<rate*.002)return
  const range=(side:Endpoint)=>{
    const start=Math.max(0,r[side]+(key===side?lo:0)-Math.round(rate*.48))
    const stop=Math.min(data.length,r[side]+(key===side?hi:0)+Math.round(rate*.84))
    return {start,count:stop-start}
  }
  const a=range('a'),b=range('b')
  const windows=Array.from({length:Math.min(2,data.numberOfChannels)},()=>new Float32Array(a.count+b.count))
  async function copy(start:number,n:number,offset:number,read?:(i:number)=>Promise<AudioBuffer>) {
    while(n>0) {
      await ready()
      signal.throwIfAborted()
      let buf:AudioBuffer,pos=start
      if('page' in data && read) {
        const index=Math.floor(start/data.block)
        pos=start%data.block
        buf=cache.get(index)??await read(index)
        signal.throwIfAborted()
        // Cache only pages near recent edits. Never pin the live playback
        // LRU; dropping this session also releases its private references.
        const cap=Math.max(1,Math.min(12,Math.floor(5*1024**2/(data.block*data.numberOfChannels*4))))
        cache.delete(index)
        cache.set(index,buf)
        if(cache.size>cap)cache.delete(cache.keys().next().value!)
      } else if('page' in data)throw Error('缺少分析读取器')
      else buf=data
      const count=Math.min(n,buf.length-pos)
      if(count<=0)throw Error('无可用采样')
      windows.forEach((dest,ch)=>dryChannel(buf,ch,pos,count,dest.subarray(offset,offset+count)))
      start+=count;offset+=count;n-=count
    }
  }
  async function extract(read?:(i:number)=>Promise<AudioBuffer>) {
    await copy(a.start,a.count,0,read)
    await copy(b.start,b.count,a.count,read)
  }
  if('page' in data)await data.withNearbyReader(signal,extract)
  else await extract()
  return {nearby:key,frame,rate,lo,hi,fade:r.fade,windows,split:a.count,a:r.a-a.start,b:a.count+r.b-b.start}
}
