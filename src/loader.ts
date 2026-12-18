import {openDB,type DBSchema} from 'idb'
import { reduce,refine,assess,rank,verify,reviewSeconds,type Signal,type Match,type Assessed } from './analysis.ts'
import { markerRegion, trackKey, wavLoop, type Details, type AlbumTags } from './tracks.ts'
import { inspectFile,recentDetails } from './media.ts'
import type { Choice } from './loop.ts'
import { peaks } from './wave.ts'
import { PagedAudio, type AudioDataSource, type ReviewPcm } from './stream.ts'
import { region, valid, analysisBuffer } from './loop.ts'
import { edges, type Suggestion } from './automatic.ts'
import { active, profile } from './profiles.ts'
import { PcmCache } from './playback-cache.ts'
import { BLOCK, boundedRead, fingerprint, largeWavLoop, readRange } from './file-access.ts'

declare const ANALYSIS_WORKER: string
declare const DEMO_BASE64: Record<string,string>

export type Entry = AlbumTags & {
  id:string; file?:File; demo?:string; name:string; artist?:string; album?:string;
  channels?:number;marker?:Details['marker'];gain?:Details['gain']
  rate?:number; seconds?:number; kind?:string; localRef?:string; size?:number
  key?:string; modified?:number; filename?:string; path?:string; root?:string; missing?:boolean
  lyricFile?:File; lyricRef?:boolean; stamp?:string
  coverFile?:File; coverRef?:string; codec?:'MP3'|'FLAC'; tagVersion?:number
}
export type Track = {
  details?:Promise<void>
  artwork?:Promise<void>
  review?:Promise<void>
  analyseOnDemand?:()=>Promise<void>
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

let fullReview:Promise<void>|undefined
async function inspectStream(stream:PagedAudio,signal:AbortSignal):Promise<Inspection> {
  // Keep a strict ceiling for multi-hour concerts, very high rates and many
  // channels. Typical songs can use motifs anywhere in the recording.
  if(stream.duration>480 || stream.sampleRate>96000 || stream.numberOfChannels>2)
    return inspectEnds(stream,signal)
  if(!stream.reviewBytes)return inspectOverview(stream,signal)
  // decodeAudioData cannot be interrupted mid-call. Cancel queued requests
  // before allocating and allow at most one full temporary decode at a time.
  while(fullReview) {
    await fullReview
    signal.throwIfAborted()
  }
  const release=songs.reserve(stream.reviewBytes)
  if(!release)return inspectOverview(stream,signal)
  let unlock!:()=>void
  fullReview=new Promise(done=>{unlock=done})
  try {
    const pcm=await stream.decodeReview(signal).catch(()=>undefined)
    signal.throwIfAborted()
    if(pcm)return await inspectOverview(stream,signal,pcm)
  } finally {
    release()
    fullReview=undefined
    unlock()
  }
  return inspectOverview(stream,signal)
}

async function inspectOverview(stream:PagedAudio,signal:AbortSignal,review?:ReviewPcm):Promise<Inspection> {
  const sr=stream.sampleRate
  try {
    const overview=await stream.overview(signal,review)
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
      const a=await stream.read(m.a-before,count,review)
      const b=await stream.read(m.b-before,count,review)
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
type Analysis=Inspection & {peaks:Float32Array}
type CachedEnds=Analysis & {at:number}
interface AnalysisDB extends DBSchema {
  ends:{key:string;value:CachedEnds;indexes:{at:number}}
}

// Browsers can throw synchronously when storage is disabled.
async function analysisStore() {
  return openDB<AnalysisDB>('reprise-analysis',1,{upgrade(db){
    db.createObjectStore('ends').createIndex('at','at')
  }})
}

// Store only automatic results. The two decoders may disagree on priming
// or padding, so don't share frame positions across different decode paths.
const recentAnalysis=new Map<string,Analysis>()
async function inspectBuffer(input:AudioBuffer,signal:AbortSignal):Promise<Analysis> {
  let data=analysisBuffer(input)
  const channels=()=>Array.from({length:Math.min(2,data.numberOfChannels)},(_,ch)=>data.getChannelData(ch))
  let choices:Choice[]=[]
  if(data.duration>=7 && data.duration<=1200) {
    const matches=await findMatches(reduce(channels(),data.sampleRate),signal)
    signal.throwIfAborted()
    // Starting a voice may detach all channel views while the worker runs.
    // Reacquire views and account for any newly installed crossfade.
    data=analysisBuffer(data)
    choices=refine(matches,channels(),data.sampleRate)
  }
  return {choices,fallback:edges(data),peaks:peaks(data)}
}

async function cachedAnalysis(id:string,data:AudioDataSource,signal:AbortSignal):Promise<Analysis> {
  const paged='page' in data
  const db=await analysisStore().catch(()=>null)
  try {
    const hit=await db?.get('ends',id).catch(()=>undefined)
    signal.throwIfAborted()
    if(hit?.peaks instanceof Float32Array && hit.peaks.length===(paged?data.peaks.length:Math.min(2100,data.length)) &&
       hit.peaks.every(Number.isFinite) && hit.fallback?.points && valid(hit.fallback.points,data) &&
       hit.fallback.points.limit===undefined && ['edges','full'].includes(hit.fallback.source) &&
       Array.isArray(hit.choices) && hit.choices.length<=3 && hit.choices.every(c=>c && c.kind==='match' &&
         typeof c.strong==='boolean' && c.limit===undefined && valid(c,data))) {
      if(paged)data.peaks.set(hit.peaks)
      return {choices:hit.choices,fallback:hit.fallback,peaks:paged?data.peaks:hit.peaks}
    }
    const result:Analysis=paged?{...await inspectStream(data,signal),peaks:data.peaks}:
      await inspectBuffer(data,signal)
    signal.throwIfAborted()
    if(db) try {
      const tx=db.transaction('ends','readwrite')
      void tx.done.catch(()=>{})
      await tx.store.put({...result,at:Date.now()},id)
      const surplus=await tx.store.count()-512
      if (surplus>0) for(const k of await tx.store.index('at').getAllKeys(null,surplus)) await tx.store.delete(k)
      await tx.done
    } catch { /* Playback is still available when storage is full. */ }
    return result
  } finally {db?.close()}
}

const mobile=/Android/i.test(navigator.userAgent)
const heads=new PcmCache<{data:AudioBuffer}>((mobile?8:24)*BLOCK)
type Decoded={data:AudioBuffer;peaks:Float32Array;marker?:Details['marker']}
const songs=new PcmCache<Decoded>((mobile?56:200)*BLOCK)

// Show a light overview immediately, then fill in the exact peaks on review.
function quickPeaks(data:AudioBuffer) {
  const bins=new Float32Array(Math.min(2100,data.length))
  for(let ch=0;ch<data.numberOfChannels;ch++) {
    const samples=data.getChannelData(ch)
    const step=Math.max(1,Math.floor(data.length/bins.length/8))
    for(let i=0;i<data.length;i+=step) {
      const bin=Math.floor(i*bins.length/data.length)
      bins[bin]=Math.max(bins[bin],Math.abs(samples[i]))
    }
  }
  return bins
}

type Supplements={
  complete?:(signal:AbortSignal)=>Promise<Details>
  artwork?:(signal:AbortSignal)=>Promise<Blob|undefined>
}

// Partial tags, sidecar files and cover slots are optional. Even a provider
// that ignores AbortSignal must not block the editor or publish stale data.
function optional<T>(signal:AbortSignal,read:(s:AbortSignal)=>Promise<T>,timeout:number,delay=0) {
  return new Promise<T|undefined>(resolve=>{
    if(signal.aborted)return resolve(undefined)
    const controller=new AbortController()
    const stop=()=>{controller.abort();finish()}
    const finish=(value?:T)=>{
      clearTimeout(start)
      clearTimeout(limit)
      signal.removeEventListener('abort',stop)
      resolve(value)
    }
    const limit=setTimeout(stop,timeout)
    const start=setTimeout(()=>{void read(controller.signal).then(finish,()=>finish())},delay)
    signal.addEventListener('abort',stop,{once:true})
  })
}

function prepare(track:Track,signal:AbortSignal,automatic:boolean,supplement?:Supplements) {
  const {data,key,info}=track
  const id=['phrases-v5','page' in data?'paged':'buffer',key,data.length,data.sampleRate,data.numberOfChannels].join('/')
  const mark=()=>{
    const point=markerRegion(info.marker,data)
    if(point)track.choices=[{...point,kind:'tag',strong:true}]
    return !!point
  }
  const known=recentAnalysis.get(id)
  if(!mark() && known)Object.assign(track,known)

  // Never gate first sound on tag parsing or a worker. A pending editor and
  // infinity button share the same promises, including late file markers.
  const yieldTurn=()=>new Promise<void>(done=>setTimeout(done,0))
  if(supplement?.complete)track.details=optional(signal,supplement.complete,2500).then(full=>{
    if(!full || signal.aborted)return
    Object.assign(info,Object.fromEntries(Object.entries(full).filter(([,v])=>v!==undefined)))
    mark()
  })
  if(supplement?.artwork)track.artwork=optional(signal,supplement.artwork,6000,40).then(cover=>{
    if(cover && !signal.aborted)info.cover=cover
  })

  if(known || track.choices.length)return track
  track.analyseOnDemand=()=>track.review??=(track.details??yieldTurn()).then(async()=>{
    signal.throwIfAborted()
    if(mark())return
    const result=await cachedAnalysis(id,data,signal)
    signal.throwIfAborted()
    Object.assign(track,result)
    if(recentAnalysis.size>=64)recentAnalysis.delete(recentAnalysis.keys().next().value!)
    recentAnalysis.set(id,result)
  }).catch(()=>{
    if(!signal.aborted)track.note='自动分析未完成，可以手动指定起点和终点。'
  }).finally(()=>{
    track.review=undefined
    track.analyseOnDemand=undefined
  })
  if(automatic && !active(profile(key),data))void track.analyseOnDemand()
  return track
}

// decodeAudioData cannot be interrupted after handoff. Reserve a slot
// before reading a whole file, and drop cancelled waiters immediately.
let decoding=0
const queued=new Set<()=>void>()
async function decodeSlot(signal:AbortSignal) {
  signal.throwIfAborted()
  while(decoding>=(mobile?1:2)) {
    await new Promise<void>((resolve,reject)=>{
      const clear=()=>{
        clearTimeout(limit)
        queued.delete(wake)
        signal.removeEventListener('abort',cancel)
      }
      const wake=()=>{clear();resolve()}
      const cancel=()=>{clear();reject(signal.reason)}
      const limit=setTimeout(()=>{clear();reject(new Error('音频解码等待超时，请重试。'))},60000)
      queued.add(wake)
      signal.addEventListener('abort',cancel,{once:true})
    })
    signal.throwIfAborted()
  }
  decoding++
  return ()=>{decoding--;queued.forEach(wake=>wake())}
}

export async function loadTrack(entry:Entry,ctx:AudioContext,signal:AbortSignal,playNow=false,infinite=false):Promise<Track> {
  signal.throwIfAborted()
  if (entry.missing) throw new Error('文件暂时离线，重新连接后刷新曲库即可。')
  const demo=entry.demo
  const rateFor=(rate?:number)=>!demo && !mobile && rate && rate>=8000 &&
    rate<ctx.sampleRate && Number.isSafeInteger(rate)?rate:ctx.sampleRate
  const known=recentDetails(entry)
  if(known && entry.key) {
    const hit=songs.get([entry.key,rateFor(known.sourceRate)].join('/'))
    if(hit) {
      // A warm PCM hit needs only a live access check, not the header windows.
      const size=entry.size??0
      await readRange(entry,size-1,size,signal)
      signal.throwIfAborted()
      known.marker??=hit.marker
      return prepare({key:entry.key,info:known,data:hit.data,peaks:hit.peaks,choices:[]},signal,infinite)
    }
  }
  const media=demo?undefined:await inspectFile(entry,true,signal,true)
  const size=media?.source.size??0
  const info:Details=media?.info??{title:entry.name,artist:entry.artist,album:entry.album,encoding:'MP3',sourceRate:entry.rate}
  signal.throwIfAborted()
  const duration=info.duration??entry.seconds??0
  // A 96/192 kHz output device shouldn't double or quadruple the decoded
  // working set of a 44.1 kHz recording. The audio graph resamples on output.
  const nativeRate=rateFor(info.sourceRate)
  const bufferId=(key:string)=>[key,nativeRate].join('/')
  if(entry.key) {
    const saved=songs.get(bufferId(entry.key))
    if(saved) {
      // A cached decode shouldn't bypass a disconnected disk or revoked grant.
      if(media)await media.source.read(size-1,size,signal)
      signal.throwIfAborted()
      info.marker??=saved.marker
      return prepare({key:entry.key,info,data:saved.data,peaks:saved.peaks,choices:[]},signal,infinite,media)
    }
  }
  const requiresPages=!demo && (size>=(mobile?28:52)*BLOCK || duration>(mobile?220:380) ||
    duration*nativeRate*(info.channels??2)*4>(mobile?76:136)*BLOCK || (!duration && size>6*BLOCK))
  // The FLAC page decoder preserves source-frame positions. MP3 decoder
  // delay can differ, so keep short MP3s on their original decode path.
  const fastStart=media?.source.kind==='FLAC' && duration>45
  if(requiresPages || fastStart) {
    let data:PagedAudio|undefined
    try {
      if(!info.marker) info.marker=await largeWavLoop(entry,signal,media!.source)
      const key=entry.key??await fingerprint(entry,signal)
      data=await PagedAudio.open(media!.source,signal,heads.get(key)?.data)
      const head=await data.page(0)
      signal.throwIfAborted()
      heads.put(key,{data:head})
      return prepare({info,key,data,peaks:data.peaks,choices:[]},signal,infinite,media)
    } catch(e) {
      data?.dispose()
      signal.throwIfAborted()
      if(requiresPages && (size>40*BLOCK || duration>360 || !duration))
        throw new Error('长音频分段读取失败，请检查格式或重新选择文件。'+(e instanceof Error?e.message:''))
    }
  }
  const release=await decodeSlot(signal)
  let handedOff=false
  try {
    signal.throwIfAborted()
    const raw=demo?Uint8Array.from(atob(DEMO_BASE64[demo]),ch=>ch.charCodeAt(0)).buffer:
      (await media!.source.read(0,size,signal)).buffer
    signal.throwIfAborted()
    if(entry.kind==='WAV'&&!info.marker) info.marker=wavLoop(raw)
    // Start the digest while the decoder consumes the same byte array.
    // WebCrypto takes a snapshot before decodeAudioData detaches its input.
    const digest=demo?'reprise.v1.'+demo:(entry.kind==='NCM' || entry.file)?
      entry.key??fingerprint(entry,signal):trackKey(raw).catch(()=>'').then(v=>v||fingerprint(entry,signal))
    const decoder=nativeRate===ctx.sampleRate?ctx:new OfflineAudioContext(1,1,nativeRate)
    const decoded=decoder.decodeAudioData(raw)
    // An aborted caller can leave immediately. Keep its slot occupied until
    // the browser really releases the decoder, even if the digest fails.
    void decoded.then(release,release)
    handedOff=true
    const [key,data]=await boundedRead(signal,()=>Promise.all([digest,decoded]),60000)
    signal.throwIfAborted()
    if(data.duration<.1)throw new Error('音频短于 0.1 秒。')
    const initial=info.marker?peaks(data):quickPeaks(data)
    songs.put(bufferId(key),{data,marker:info.marker,peaks:initial})
    const track=prepare({info,key,data,peaks:initial,choices:[]},signal,infinite,media)
    if(demo && !playNow)await track.analyseOnDemand?.()
    signal.throwIfAborted()
    return track
  } finally {if(!handedOff)release()}
}
