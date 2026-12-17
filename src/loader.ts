import {openDB,type DBSchema} from 'idb'
import { reduce,refine,assess,rank,verify,reviewSeconds,type Signal,type Match,type Assessed } from './analysis.ts'
import { markerRegion, trackKey, wavLoop, type Details, type AlbumTags } from './tracks.ts'
import { inspectFile } from './media.ts'
import type { Choice } from './loop.ts'
import { peaks } from './wave.ts'
import { PagedAudio, type AudioDataSource } from './stream.ts'
import { region, valid } from './loop.ts'
import { edges, type Suggestion } from './automatic.ts'
import { BLOCK, fingerprint, largeWavLoop } from './file-access.ts'

declare const ANALYSIS_WORKER: string
declare const DEMO_BASE64: Record<string,string>

export type Entry = AlbumTags & {
  id:string; file?:File; demo?:string; name:string; artist?:string; album?:string;
  rate?:number; seconds?:number; kind?:string; localRef?:string; size?:number
  key?:string; modified?:number; filename?:string; path?:string; root?:string; missing?:boolean
  lyricFile?:File; lyricRef?:boolean; stamp?:string
  coverFile?:File; coverRef?:string; codec?:'MP3'|'FLAC'; tagVersion?:number
}
export type Track = {
  review?:Promise<void>
  info: Details; data:AudioDataSource;fallback?:Suggestion; key:string; choices:Choice[]; peaks:Float32Array; note?:string
}

function analyse(data:AudioBuffer, signal:AbortSignal):Promise<Choice[]> {
  if (data.duration<7 || data.duration>1200) return Promise.resolve([])
  const channels=Array.from({length:Math.min(2,data.numberOfChannels)},(_,ch)=>data.getChannelData(ch))
  return findMatches(reduce(channels,data.sampleRate),signal)
    .then(matches=>refine(matches,channels,data.sampleRate))
}
function findMatches(small:Signal,signal:AbortSignal):Promise<Match[]> {
  signal.throwIfAborted()
  const url=URL.createObjectURL(new Blob([ANALYSIS_WORKER],{type:'text/javascript'}))
  const w=new Worker(url)
  URL.revokeObjectURL(url)
  return new Promise<Match[]>((resolve,reject)=>{
    const cancel=()=>{w.terminate();reject(new Error('已切歌'))}
    signal.addEventListener('abort',cancel,{once:true})
    w.onerror=e=>{
      signal.removeEventListener('abort',cancel)
      e.preventDefault()
      reject(new Error(e.message))
    }
    w.onmessage=({data:result}:MessageEvent<Match[]>)=>{
      signal.removeEventListener('abort',cancel)
      resolve(result)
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

async function inspectStream(stream:PagedAudio,signal:AbortSignal):Promise<Inspection> {
  // Keep a strict ceiling for multi-hour concerts, very high rates and many
  // channels. Typical songs can use motifs anywhere in the recording.
  if(stream.duration>480 || stream.sampleRate>96000 || stream.numberOfChannels>2)
    return inspectEnds(stream,signal)
  const sr=stream.sampleRate
  try {
    const overview=await stream.overview(signal)
    const trimmed=edges({length:overview.samples.length,sampleRate:overview.rate,numberOfChannels:1,
      getChannelData:()=>overview.samples})
    const fallback:Suggestion={source:trimmed.source,points:region(trimmed.points.a*overview.stride,
      stream.length-(overview.samples.length-trimmed.points.b)*overview.stride,stream,0)}
    const matches=await findMatches(overview,signal)
    const chosen:Assessed[]=[]
    for(const m of matches.slice(0,6)) {
      signal.throwIfAborted()
      const before=Math.min(m.a,Math.ceil(sr*reviewSeconds.before))
      const after=Math.min(stream.length-m.b,Math.ceil(sr*reviewSeconds.after))
      const count=before+after
      if(count<=before)continue
      const a=await stream.read(m.a-before,count)
      const b=await stream.read(m.b-before,count)
      const both=Array.from({length:stream.numberOfChannels},(_,ch)=>{
        const joined=new Float32Array(count*2)
        joined.set(a.getChannelData(ch))
        joined.set(b.getChannelData(ch),count)
        return joined
      }).filter(ch=>ch.some(x=>Math.abs(x)>1e-6))
      if(!both.length)continue
      const proof=verify({...m,a:before,b:before+count},both,sr)
      const tested=assess(m,proof,stream)
      if(tested)chosen.push(tested)
      if(chosen.length>=3 && chosen.some(item=>item.choice.strong))break
    }
    const choices=rank(chosen,sr)
    return {choices,fallback}
  } catch {
    signal.throwIfAborted()
    return inspectEnds(stream,signal)
  }
}

type Inspection=Awaited<ReturnType<typeof inspectEnds>>
type CachedEnds=Inspection & {peaks:Float32Array;at:number}
interface AnalysisDB extends DBSchema {
  ends:{key:string;value:CachedEnds;indexes:{at:number}}
}

// Cache only the accepted points, alternatives and downsampled display peaks. A changed
// digest, decoder length, native rate or algorithm revision invalidates it.
async function pagedAnalysis(key:string,data:PagedAudio,signal:AbortSignal):Promise<Inspection> {
  const id=['phrases-v4',key,data.length,data.sampleRate,data.numberOfChannels].join('/')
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
    const result=await inspectStream(data,signal)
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

export async function loadTrack(entry:Entry,ctx:AudioContext,signal:AbortSignal,playNow=false):Promise<Track> {
  if (entry.missing) throw new Error('文件暂时离线，重新连接后刷新曲库即可。')
  const demo=entry.demo
  const media=demo?undefined:await inspectFile(entry,true,signal)
  const size=media?.source.size??0
  const info:Details=media?.info??{title:entry.name,artist:entry.artist,album:entry.album,encoding:'MP3',sourceRate:entry.rate}
  signal.throwIfAborted()
  const mobile=/Android/i.test(navigator.userAgent)
  const duration=info.duration??entry.seconds??0
  // A 96/192 kHz output device shouldn't double or quadruple the decoded
  // working set of a 44.1 kHz recording. The audio graph resamples on output.
  const nativeRate=!demo && !mobile && info.sourceRate && info.sourceRate>=8000 &&
    info.sourceRate<ctx.sampleRate && Number.isSafeInteger(info.sourceRate)?info.sourceRate:ctx.sampleRate
  const usePages=!demo && (size>=(mobile?28:52)*BLOCK || duration>(mobile?220:380) ||
    duration*nativeRate*(info.channels??2)*4>(mobile?76:136)*BLOCK || (!duration && size>6*BLOCK))
  if(usePages) {
    let data:PagedAudio|undefined
    try {
      if(!info.marker) info.marker=await largeWavLoop(entry,signal)
      const key=entry.key??await fingerprint(entry,signal)
      data=await PagedAudio.open(media!.source,signal)
      const marker=markerRegion(info.marker,data)
      const track:Track={info,key,data,peaks:data.peaks,choices:[]}
      if (marker) track.choices=[{...marker,kind:'tag',strong:true}]
      else {
        const review=pagedAnalysis(key,data,signal).then(result=>{
          if(!signal.aborted)Object.assign(track,result)
        }).catch(()=>{track.note='长音频分段播放，接点可手动设置。'})
        if((playNow||mobile) && data.duration>45 && data.duration<=480)track.review=review
        else await review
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
    (await media!.source.read(0,size,signal)).buffer
  signal.throwIfAborted()
  if(entry.kind==='WAV'&&!info.marker) info.marker=wavLoop(raw)
  const key=demo?'reprise.v1.'+demo:entry.kind==='NCM'?
    entry.key??await fingerprint(entry,signal):await trackKey(raw).catch(()=>'') || await fingerprint(entry,signal)
  signal.throwIfAborted()
  const decoder=nativeRate===ctx.sampleRate?ctx:new OfflineAudioContext(1,1,nativeRate)
  const data=await decoder.decodeAudioData(raw)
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
