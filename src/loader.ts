import {openDB,type DBSchema} from 'idb'
import { reduce, refine, type Match } from './analysis.ts'
import { markerRegion, metadata, trackKey, wavLoop, type Details } from './tracks.ts'
import type { Choice } from './loop.ts'
import { peaks } from './wave.ts'
import { PagedAudio, type AudioDataSource } from './stream.ts'
import { region, valid } from './loop.ts'
import { edges, type Suggestion } from './automatic.ts'
import { BLOCK, fingerprint, largeWavLoop, readRange, tagSource } from './file-access.ts'

declare const ANALYSIS_WORKER: string
declare const DEMO_BASE64: Record<string,string>

export type Entry = {
  id:string; file?:File; demo?:string; name:string; artist?:string; album?:string;
  rate?:number; seconds?:number; kind?:string; localRef?:string; size?:number
  key?:string; modified?:number; filename?:string; path?:string; root?:string; missing?:boolean
  lyricFile?:File; lyricRef?:boolean; stamp?:string
}
export type Track = {
  info: Details; data:AudioDataSource;fallback?:Suggestion; key:string; choices:Choice[]; peaks:Float32Array; note?:string
}

function analyse(data:AudioBuffer, signal:AbortSignal):Promise<Choice[]> {
  if (data.duration<7 || data.duration>1200) return Promise.resolve([])
  const channels=Array.from({length:Math.min(2,data.numberOfChannels)},(_,ch)=>data.getChannelData(ch))
  const small=reduce(channels,data.sampleRate)
  const url=URL.createObjectURL(new Blob([ANALYSIS_WORKER],{type:'text/javascript'}))
  const w=new Worker(url)
  URL.revokeObjectURL(url)
  return new Promise<Choice[]>((resolve,reject)=>{
    const cancel=()=>{w.terminate();reject(new Error('已切歌'))}
    signal.addEventListener('abort',cancel,{once:true})
    w.onerror=e=>{
      e.preventDefault()
      reject(new Error(e.message))
    }
    w.onmessage=({data:result}:MessageEvent<Match[]>)=>{
      signal.removeEventListener('abort',cancel)
      try { resolve(refine(result,channels,data.sampleRate)) }
      catch (err) { reject(err) }
    }
    w.postMessage(small,[small.samples.buffer as ArrayBuffer])
  }).finally(()=>w.terminate())
}

async function inspectEnds(stream:PagedAudio,signal:AbortSignal):Promise<{choices:Choice[];fallback:Suggestion}> {
  const sr=stream.sampleRate
  const frames=Math.min(Math.floor(stream.length*.4),Math.round(sr*16),1024*1024)
  const shift=stream.length-2*frames
  const excerpt=new AudioBuffer({numberOfChannels:Math.min(2,stream.numberOfChannels),length:2*frames,sampleRate:sr})
  for(const end of [false,true]) {
    const audio=await stream.read(end?stream.length-frames:0,frames)
    signal.throwIfAborted()
    for(let i=0;i<excerpt.numberOfChannels;i++) excerpt.copyToChannel(audio.getChannelData(i),i,end?frames:0)
  }
  const fallback=edges(excerpt)
  fallback.points.b+=shift
  const matches=await analyse(excerpt,signal)
  const choices=matches.filter(m=>m.a<frames && m.b>=frames)
    .map(m=>({...m,b:m.b+shift})).filter(m=>valid(m,stream))
  return {choices,fallback}
}

type Inspection=Awaited<ReturnType<typeof inspectEnds>>
type CachedEnds=Inspection & {peaks:Float32Array;at:number}
interface AnalysisDB extends DBSchema {
  ends:{key:string;value:CachedEnds;indexes:{at:number}}
}

// Cache only the endpoint analysis and downsampled display peaks. A changed
// digest, decoder length, native rate or algorithm revision invalidates it.
async function pagedAnalysis(key:string,data:PagedAudio,signal:AbortSignal):Promise<Inspection> {
  const id=['ends-v1',key,data.length,data.sampleRate,data.numberOfChannels].join('/')
  const db=await openDB<AnalysisDB>('reprise-analysis',1,{upgrade(db){
    db.createObjectStore('ends').createIndex('at','at')
  }}).catch(()=>null)
  try {
    const hit=await db?.get('ends',id).catch(()=>undefined)
    signal.throwIfAborted()
    if(hit?.peaks instanceof Float32Array && hit.peaks.length===data.peaks.length &&
       hit.peaks.every(Number.isFinite) && hit.fallback?.points && valid(hit.fallback.points,data) &&
       ['edges','full'].includes(hit.fallback.source) && Array.isArray(hit.choices) &&
       hit.choices.every(c=>c && c.kind==='match' && valid(c,data))) {
      data.peaks.set(hit.peaks)
      return {choices:hit.choices,fallback:hit.fallback}
    }
    const result=await inspectEnds(data,signal)
    signal.throwIfAborted()
    if(db) try {
      const tx=db.transaction('ends','readwrite')
      await tx.store.put({...result,peaks:data.peaks,at:Date.now()},id)
      const surplus=await tx.store.count()-512
      if (surplus>0) for(const k of await tx.store.index('at').getAllKeys(null,surplus)) await tx.store.delete(k)
      await tx.done
    } catch { /* Playback is still available when storage is full. */ }
    return result
  } finally {db?.close()}
}

export async function loadTrack(entry:Entry,ctx:AudioContext,signal:AbortSignal):Promise<Track> {
  if (entry.missing) throw new Error('文件暂时离线，重新连接后刷新曲库即可。')
  if (entry.kind==='NCM') throw new Error('NCM 专属文件请用网易云音乐播放。')
  const size=entry.size??entry.file?.size??0
  const demo=entry.demo
  const info:Details=demo ? {title:entry.name,artist:entry.artist,album:entry.album,encoding:'MP3',sourceRate:entry.rate} :
    await metadata(tagSource(entry,signal),undefined,true)
  signal.throwIfAborted()
  const mobile=/Android/i.test(navigator.userAgent)
  const duration=info.duration??entry.seconds??0
  const usePages=!demo && (size>=(mobile?28:52)*BLOCK || duration>(mobile?220:380) ||
    duration*ctx.sampleRate*(info.channels??2)*4>(mobile?76:136)*BLOCK || (!duration && size>6*BLOCK))
  if(usePages) {
    let data:PagedAudio|undefined
    try {
      if(!info.marker) info.marker=await largeWavLoop(entry,signal)
      const key=entry.key??await fingerprint(entry,signal)
      data=await PagedAudio.open(entry,signal)
      const marker=markerRegion(info.marker,data)
      const track:Track={info,key,data,peaks:data.peaks,choices:[]}
      if (marker) track.choices=[{...marker,kind:'tag',strong:true}]
      else {
        try {Object.assign(track,await pagedAnalysis(key,data,signal))}
        catch {signal.throwIfAborted(); track.note='长音频分段播放，接点可手动设置。'}
      }
      signal.throwIfAborted()
      return track
    } catch(e) {
      data?.dispose()
      signal.throwIfAborted()
      if(size>40*BLOCK || duration>360 || !duration)
        throw new Error('长音频分段读取失败，请检查格式或重新选择文件。'+(e instanceof Error?e.message:''))
    }
  }
  const raw=demo?Uint8Array.from(atob(DEMO_BASE64[demo]),ch=>ch.charCodeAt(0)).buffer:
    (await readRange(entry,0,size,signal)).buffer
  signal.throwIfAborted()
  if(entry.kind==='WAV'&&!info.marker) info.marker=wavLoop(raw)
  const key=demo?'reprise.v1.'+demo:await trackKey(raw).catch(()=>'') || await fingerprint(entry,signal)
  signal.throwIfAborted()
  const data=await ctx.decodeAudioData(raw)
  signal.throwIfAborted()
  if (data.duration<.1) throw new Error('音频短于 0.1 秒。')
  const marker=markerRegion(info.marker,data)
  const track:Track={info,key,data,peaks:peaks(data),choices:[]}
  if (marker) track.choices.push({...marker,kind:'tag',strong:true})
  else {
    try { track.choices=await analyse(data,signal) }
    catch { signal.throwIfAborted();track.note='自动分析未完成，可以手动指定起点和终点。' }
  }
  return track
}
