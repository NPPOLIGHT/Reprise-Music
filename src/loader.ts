import {android} from './native.ts'
import {openDB,type DBSchema} from 'idb'
import { rank,reviewSeconds,type Signal,type Assessed } from './analysis.ts'
import { markerRegion, trackKey, wavLoop, type Details, type AlbumTags } from './tracks.ts'
import type {Mp4Info} from './mp4.ts'
import { inspectFile,recentDetails } from './media.ts'
import type { Choice } from './loop.ts'
import { peaks } from './wave.ts'
import { PagedAudio, type AudioDataSource, type ReviewPcm } from './stream.ts'
import { valid, dryChannel } from './loop.ts'
import { EdgeMeter, type Suggestion } from './automatic.ts'
import { active, profile } from './profiles.ts'
import { PcmCache } from './playback-cache.ts'
import { BLOCK, boundedRead, fingerprint, largeWavLoop, readRange } from './file-access.ts'

import {bufferOverview} from './review-buffer.ts'
import {withReview} from './review-worker.ts'
import {minSpan} from './deep.ts'
import {withBreath} from './tiers.ts'
import {deeper} from './review-deep.ts'

export type Entry = AlbumTags & {
  albumSource?:Entry
  albumOverride?:import('./albums.ts').AlbumOverride
  id:string; file?:File; demo?:string; name:string; artist?:string; album?:string;
  channels?:number;marker?:Details['marker'];gain?:Details['gain']
  rate?:number; seconds?:number; kind?:string; localRef?:string; size?:number
  key?:string; modified?:number; filename?:string; path?:string; root?:string; missing?:boolean
  lyricFile?:File; lyricRef?:boolean; stamp?:string
  coverFile?:File; coverRef?:string; codec?:'MP3'|'FLAC'|'M4A'; mp4?:Mp4Info; tagVersion?:number
}
export type Track = {
  details?:Promise<void>
  artwork?:Promise<void>
  review?:Promise<void>
  deep?:boolean
  analyseDeep:(signal:AbortSignal)=>Promise<boolean>
  analyseOnDemand?:()=>Promise<void>
  info: Details; data:AudioDataSource;fallback?:Suggestion; key:string; choices:Choice[]; peaks:Float32Array; note?:string
}

type Retain=(small:Signal)=>void

// Keep the search and all native-rate checks off the UI thread. Each check
// needs only adjoining windows around the proposed A and B, including the
// entire balance and continuation checks. Keep the original candidate order.
async function findMatches(data:AudioDataSource,small:Signal,signal:AbortSignal,
                           channels:number[],retain?:Retain,pcm?:ReviewPcm) {
  const {sampleRate,length}=data
  const format={sampleRate,length},paged='page' in data
  return withReview(signal,async review=>{
    const result=await review(small)
    retain?.(result.small)
    const chosen:Assessed[]=[]
    let windows:Float32Array<ArrayBuffer>[]=[]
    for(const match of paged?result.matches.slice(0,8):result.matches) {
      signal.throwIfAborted()
      if(!channels.length)break
      const before=Math.min(match.a,Math.ceil(sampleRate*reviewSeconds.before))
      const after=Math.min(length-match.b,Math.ceil(sampleRate*reviewSeconds.after))
      if(after<=0)continue
      const count=before+after
      if(windows[0]?.length!==2*count)windows=channels.map(()=>new Float32Array(2*count))
      for(const [i,start] of [match.a-before,match.b-before].entries()) {
        if(paged) {
          const part=await data.read(start,count,pcm)
          signal.throwIfAborted()
          channels.forEach((ch,k)=>part.copyFromChannel(windows[k].subarray(i*count,(i+1)*count),ch))
        } else {
          channels.forEach((ch,k)=>dryChannel(data,ch,start,count,windows[k].subarray(i*count,(i+1)*count)))
        }
      }
      const reply=await review({format,match,before,windows,paged})
      windows=reply.windows
      if(reply.tested)chosen.push(reply.tested)
      if(paged && chosen.length>=6 && chosen.some(item=>item.choice.tier==='strict'))break
    }
    return {choices:rank(chosen,sampleRate),transition:result.transition}
  })
}

type Inspection={choices:Choice[];fallback:Suggestion;note?:string}
// If the phrase worker is unavailable, the signal-level result is still
// usable. Don't persist a failed analysis as a completed decision.
function onlyEdges(fallback:Suggestion,signal:AbortSignal):Inspection {
  signal.throwIfAborted()
  const note=fallback.source==='edges'?'乐句分析未完成，已去除首尾弱声。':'乐句分析未完成，已保留整曲。可拖动 A、B 调整。'
  return {choices:[],fallback,note}
}
async function inspectEnds(stream:PagedAudio,signal:AbortSignal):Promise<Inspection> {
  const sr=stream.sampleRate
  const frames=Math.min(Math.floor(stream.length*.4),Math.round(sr*16),1024*1024)
  const shift=stream.length-2*frames
  const excerpt=new AudioBuffer({numberOfChannels:Math.min(2,stream.numberOfChannels),length:2*frames,sampleRate:sr})
  const meter=new EdgeMeter(excerpt)
  for(const end of [false,true]) {
    const audio=await stream.read(end?stream.length-frames:0,frames)
    signal.throwIfAborted()
    const samples=Array.from({length:audio.numberOfChannels},(_,i)=>audio.getChannelData(i))
    meter.add(end?frames:0,samples)
    for(let i=0;i<excerpt.numberOfChannels;i++) excerpt.copyToChannel(samples[i],i,end?frames:0)
  }
  const fallback=meter.finish()
  // The middle is unobserved. Never cross the join between the two excerpts
  // even if one whole excerpt is quiet.
  fallback.points.a=Math.min(fallback.points.a,frames)
  fallback.points.b=Math.max(fallback.points.b,frames)+shift
  const {small,active}=await bufferOverview(excerpt,signal)
  const matches=small?await findMatches(excerpt,small,signal,active)
    .then(result=>result.choices).catch(()=>undefined):[]
  if(!matches)return onlyEdges(fallback,signal)
  // The excerpts are adjacent only in this buffer. A path across the
  // artificial join cannot establish a genuine sequence of following bars.
  const choices=matches.filter(m=>m.a<frames && m.b>=frames)
    .map(m=>({...m,b:m.b+shift,bars:undefined,beatsPerBar:undefined,
      strong:false,tier:undefined,continuation:'short' as const,
      method:m.method==='bar'?'phrase' as const:m.method})).filter(m=>valid(m,stream))
  return {choices,fallback}
}

let fullReview:Promise<void>|undefined
async function inspectStream(stream:PagedAudio,signal:AbortSignal,retain:Retain):Promise<Inspection> {
  // Keep a strict ceiling for multi-hour concerts, very high rates and many
  // channels. Typical songs can use motifs anywhere in the recording.
  if(stream.duration>480 || stream.sampleRate>96000 || stream.numberOfChannels>2)
    return inspectEnds(stream,signal)
  if(!stream.reviewBytes)return inspectOverview(stream,signal,retain)
  // decodeAudioData cannot be interrupted mid-call. Cancel queued requests
  // before allocating and allow at most one full temporary decode at a time.
  while(fullReview) {
    await fullReview
    signal.throwIfAborted()
  }
  const release=songs.reserve(stream.reviewBytes)
  if(!release)return inspectOverview(stream,signal,retain)
  let unlock!:()=>void
  fullReview=new Promise(done=>{unlock=done})
  try {
    const pcm=await stream.decodeReview(signal).catch(()=>undefined)
    signal.throwIfAborted()
    if(pcm)return await inspectOverview(stream,signal,retain,pcm)
  } finally {
    release()
    fullReview=undefined
    unlock()
  }
  return inspectOverview(stream,signal,retain)
}

async function inspectOverview(stream:PagedAudio,signal:AbortSignal,retain:Retain,review?:ReviewPcm):Promise<Inspection> {
  let fallback:Suggestion|undefined
  try {
    const meter=new EdgeMeter(stream)
    const overview=await stream.overview(signal,review,undefined,meter)
    fallback=meter.finish()
    const channels=Array.from({length:stream.numberOfChannels},(_,ch)=>ch)
    const result=await findMatches(stream,overview,signal,channels,retain,review)
    return {choices:withBreath(result.choices,result.transition),fallback}
  } catch {
    signal.throwIfAborted()
    return fallback?onlyEdges(fallback,signal):inspectEnds(stream,signal)
  }
}

type Analysis=Inspection & {peaks:Float32Array;deep?:boolean}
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
async function inspectBuffer(data:AudioBuffer,signal:AbortSignal,retain:Retain):Promise<Analysis> {
  const {small,active,fallback,peaks}=await bufferOverview(data,signal)
  if(!small)return {choices:[],fallback,peaks}
  const result=await findMatches(data,small,signal,active,retain).catch(()=>undefined)
  signal.throwIfAborted()
  if(!result)return {...onlyEdges(fallback,signal),peaks}
  return {choices:withBreath(result.choices,result.transition),fallback,peaks}
}

async function remember(db:Awaited<ReturnType<typeof analysisStore>>|null,id:string,result:Analysis) {
  if(db) try {
    const tx=db.transaction('ends','readwrite')
    void tx.done.catch(()=>{})
    await tx.store.put({...result,at:Date.now()},id)
    const surplus=await tx.store.count()-512
    if (surplus>0) for(const k of await tx.store.index('at').getAllKeys(null,surplus)) await tx.store.delete(k)
    await tx.done
  } catch { /* Playback is still available when storage is full. */ }
}

async function cachedAnalysis(id:string,data:AudioDataSource,signal:AbortSignal,retain:Retain):Promise<Analysis> {
  const paged='page' in data
  const db=await analysisStore().catch(()=>null)
  try {
    const hit=await db?.get('ends',id).catch(()=>undefined)
    signal.throwIfAborted()
    if(hit?.peaks instanceof Float32Array && hit.peaks.length===(paged?data.peaks.length:Math.min(2100,data.length)) &&
       hit.peaks.every(Number.isFinite) && hit.fallback?.points && valid(hit.fallback.points,data) &&
       hit.fallback.points.limit===undefined && ['edges','full'].includes(hit.fallback.source) &&
       Array.isArray(hit.choices) && hit.choices.length<=12 && hit.choices.every(c=>c && c.kind==='match' &&
         ['bar','wave','phrase','rhythm','spectrum','pickup','breath'].includes(c.method??'') &&
         (c.method!=='breath'||(!c.strong && !c.tier && !c.continuation && c.fade>0)) &&
         (c.tier===undefined || ['strict','natural','long','wide'].includes(c.tier)) &&
         (c.method!=='bar'||(Number.isSafeInteger(c.bars) && (c.bars??0)>0 && [3,4].includes(c.beatsPerBar??0))) &&
         (c.continuation===undefined || (!c.strong && c.tier!=='strict' && c.tier!=='natural' &&
           ['diverges','short'].includes(c.continuation))) &&
         typeof c.strong==='boolean' && c.limit===undefined && valid(c,data))) {
      if(paged)data.peaks.set(hit.peaks)
      return {choices:hit.choices,deep:hit.deep===true,fallback:hit.fallback,peaks:paged?data.peaks:hit.peaks}
    }
    const result:Analysis=paged?{...await inspectStream(data,signal,retain),peaks:data.peaks}:
      await inspectBuffer(data,signal,retain)
    signal.throwIfAborted()
    if(!result.note)await remember(db,id,result)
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

function prepare(input:Omit<Track,'analyseDeep'>,signal:AbortSignal,automatic:boolean,supplement?:Supplements) {
  const {data,key,info}=input
  let small:Signal|undefined
  const track:Track={...input,analyseDeep:async task=>{
    await track.details
    if(signal.aborted||task.aborted||track.deep||track.note||!track.fallback||track.review||
       active(profile(key),data)||data.numberOfChannels>2)return false
    const span=minSpan(track.choices,data)
    if(!span)return false
    const previous=track.choices
    const current=()=>!task.aborted&&!signal.aborted&&track.choices===previous&&!active(profile(key),data)
    try {
      const source=small
      small=undefined
      const choices=await deeper(data,previous,span,task,source)
      if(!current())return false
      const result:Analysis={choices,deep:true,fallback:track.fallback,peaks:track.peaks}
      Object.assign(track,result)
      cacheResult(result)
      // Complete the UI handoff immediately. Storage may be blocked
      // by another WebView and must never hold back a verified result.
      void analysisStore().then(db=>remember(db,id,result).finally(()=>db.close())).catch(()=>{})
      return true
    } catch {
      // A cancelled read, failed worker or unsupported codec leaves the
      // working quick selection intact. Retry on the next request.
      return false
    }
  }}
  const path='page' in data?data.renderKey||'paged':'buffer'
  const id=['phrases-v11',path,key,data.length,data.sampleRate,data.numberOfChannels].join('/')
  const cacheResult=(result:Analysis)=>{
    if(recentAnalysis.size>=64 && !recentAnalysis.has(id))
      recentAnalysis.delete(recentAnalysis.keys().next().value!)
    recentAnalysis.set(id,result)
  }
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
    const result=await cachedAnalysis(id,data,signal,raw=>{small=raw})
    signal.throwIfAborted()
    Object.assign(track,result)
    if(result.note){small=undefined;return}
    if(!minSpan(result.choices,data)||active(profile(key),data)||data.numberOfChannels>2)small=undefined
    cacheResult(result)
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

export async function loadTrack(entry:Entry,ctx:AudioContext,signal:AbortSignal,_playNow=false,infinite=false):Promise<Track> {
  signal.throwIfAborted()
  if (entry.missing) throw new Error('文件暂时离线，重新连接后刷新曲库即可。')
  const decodeRate=(info:Details)=>{
    const sr=info.sourceRate
    return android && sr!==undefined && Number.isSafeInteger(sr) && sr>=8000 && sr<=96000?sr:ctx.sampleRate
  }
  const known=recentDetails(entry)
  if(known && entry.key) {
    const hit=songs.get([entry.key,decodeRate(known)].join('/'))
    if(hit) {
      // A warm PCM hit needs only a live access check, not the header windows.
      const size=entry.size??0
      await readRange(entry,size-1,size,signal)
      signal.throwIfAborted()
      known.marker??=hit.marker
      return prepare({key:entry.key,info:known,data:hit.data,peaks:hit.peaks,choices:[]},signal,infinite)
    }
  }
  const media=await inspectFile(entry,true,signal,true)
  const size=media.source.size
  const info:Details=media.info
  signal.throwIfAborted()
  const duration=info.duration??entry.seconds??0
  // Keep the declared source clock for small Android files as well. Large
  // and higher-rate files still use the bounded native-rate page decoder.
  const nativeRate=decodeRate(info)
  const bufferId=(key:string)=>[key,nativeRate].join('/')
  if(entry.key) {
    const saved=songs.get(bufferId(entry.key))
    if(saved) {
      // A cached decode shouldn't bypass a disconnected disk or revoked grant.
      await media.source.read(size-1,size,signal)
      signal.throwIfAborted()
      info.marker??=saved.marker
      return prepare({key:entry.key,info,data:saved.data,peaks:saved.peaks,choices:[]},signal,infinite,media)
    }
  }
  const vivid=media.mp4?.vivid
  const requiresPages=vivid || (android && (info.sourceRate??0)>96000) || size>=(mobile?28:52)*BLOCK || duration>(mobile?220:380) ||
    duration*nativeRate*(info.channels??2)*4>(mobile?76:136)*BLOCK || (!duration && size>6*BLOCK)
  // The FLAC page decoder preserves source-frame positions. MP3 decoder
  // delay can differ, so keep short MP3s on their original decode path.
  const fastStart=media.source.kind==='FLAC' && duration>45
  if(requiresPages || fastStart) {
    let data:PagedAudio|undefined
    try {
      if(!info.marker) info.marker=await largeWavLoop(entry,signal,media.source)
      const key=entry.key??await fingerprint(entry,signal)
      const headId=(render:string)=>render?key+'/'+render:key
      data=await PagedAudio.open(media.source,signal,render=>heads.get(headId(render))?.data)
      const head=await data.page(0)
      signal.throwIfAborted()
      if(!data.vivid?.objects)heads.put(headId(data.renderKey),{data:head})
      return prepare({info,key,data,peaks:data.peaks,choices:[]},signal,infinite,media)
    } catch(e) {
      data?.dispose()
      signal.throwIfAborted()
      if(vivid)throw e instanceof Error && /[\u4e00-\u9fff]/.test(e.message)?e:
        new Error('无法解码此 AV3A 臻音全景声文件。')
      if(requiresPages && (size>40*BLOCK || duration>360 || !duration))
        throw new Error('长音频分段读取失败，请检查格式或重新选择文件。'+(e instanceof Error?e.message:''))
    }
  }
  const release=await decodeSlot(signal)
  let handedOff=false
  try {
    signal.throwIfAborted()
    const raw=(await media.source.read(0,size,signal)).buffer
    signal.throwIfAborted()
    if(entry.kind==='WAV'&&!info.marker) info.marker=wavLoop(raw)
    // Start the digest while the decoder consumes the same byte array.
    // WebCrypto takes a snapshot before decodeAudioData detaches its input.
    const digest=(entry.kind==='NCM' || entry.file)?
      entry.key??fingerprint(entry,signal):trackKey(raw).catch(()=>'').then(v=>v||fingerprint(entry,signal))
    const decoded=nativeRate===ctx.sampleRate?ctx.decodeAudioData(raw):
      new OfflineAudioContext(1,1,nativeRate).decodeAudioData(raw)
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
    signal.throwIfAborted()
    return track
  } finally {if(!handedOff)release()}
}
