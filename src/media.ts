import {fileSource,tagSource,preload,type AudioSource} from './file-access.ts'
import {openNcm} from './ncm.ts'
import {metadata,type Details} from './tracks.ts'
import {sidecar,windows} from './native.ts'
import type {Entry} from './loader.ts'

// The cover reader already parses the complete tags of normal files. Keep
// a small working set without retaining streams or their abort signals.
const recent=new Map<string,{info:Details;at:number;cost:number}>()
const version=(e:Entry)=>windows && e.localRef && e.key && !e.file && !e.missing?
  [e.key,e.localRef,e.modified,e.size,e.coverRef].join('/'):''
export function recentDetails(entry:Entry) {
  const key=version(entry)
  const saved=recent.get(key)
  if(saved && Date.now()-saved.at<120000)return {...saved.info}
  recent.delete(key)
}

function rememberDetails(entry:Entry,info:Details) {
  const key=version(entry)
  if(!key || !info.sourceRate || (entry.coverRef && !info.cover))return
  const cost=(info.cover?.size??0)+2*(info.lyrics?.length??0)+
    (info.synced?.reduce((n,v)=>n+64+2*v.text.length,0)??0)
  recent.delete(key)
  recent.set(key,{info:{...info},at:Date.now(),cost})
  let bytes=0
  for(const item of recent.values())bytes+=item.cost
  while(recent.size>24 || bytes>12*1024**2) {
    const [first,item]=recent.entries().next().value!
    bytes-=item.cost
    recent.delete(first)
  }
}

export async function inspectFile(entry:Entry,details:boolean,signal?:AbortSignal,playback=false) {
  const file=fileSource(entry)
  // For NCM, choose the audio range before prefetching. A blocked picture
  // slot must never hold the first page or a later seek hostage.
  const wrap=entry.kind==='NCM'?await openNcm(file,signal,playback):undefined
  const audio=wrap??file
  const source:AudioSource=playback && windows && entry.localRef && !entry.file?await preload(audio,signal):audio
  const hit=playback && recentDetails(entry)
  if(hit)return {source,info:hit,codec:wrap?.kind}
  // Playback can also start from a partial index, including an entry
  // without a duration, sample rate or digest. Parse optional tags later.
  if(playback && details) {
    const info:Details={title:entry.name,artist:entry.artist,album:entry.album,
      duration:entry.seconds,sourceRate:entry.rate,channels:entry.channels,
      marker:entry.marker,gain:entry.gain,encoding:source.kind}
    if(wrap)applyWrapper(info,wrap.tags)
    return {source,info,codec:wrap?.kind,
      complete:(s:AbortSignal)=>readDetails(entry,source,wrap,true,s,false),
      artwork:async(s:AbortSignal)=>(await readDetails(entry,source,wrap,true,s)).cover}
  }
  return {source,info:await readDetails(entry,source,wrap,details,signal),codec:wrap?.kind}
}

function applyWrapper(info:Details,m:Details) {
  info.title=m.title??info.title
  info.artist=m.artist??info.artist
  info.album=m.album??info.album
  info.release=m.release??info.release
  info.duration??=m.duration
}

async function readDetails(entry:Entry,source:AudioSource,wrap:Awaited<ReturnType<typeof openNcm>>|undefined,
                           details:boolean,signal?:AbortSignal,artwork=details) {
  signal?.throwIfAborted()
  const info=await metadata(tagSource(source,signal),undefined,details,artwork)
  signal?.throwIfAborted()
  if(wrap) {
    applyWrapper(info,wrap.tags)
    if(artwork && !info.cover)info.cover=await wrap.artwork(signal).catch(()=>undefined)
  }
  if(artwork && !info.cover)info.cover=await sidecar(entry,signal).catch(()=>undefined)
  signal?.throwIfAborted()
  if(artwork)rememberDetails(entry,info)
  return info
}

export async function embeddedCover(entry:Entry,signal?:AbortSignal):Promise<Details['cover']> {
  if(entry.missing || entry.demo)return
  if(entry.kind==='NCM') {
    const src=await openNcm(fileSource(entry),signal)
    const picture=await src.artwork(signal)
    if(picture)return picture
    const {cover}=await metadata(tagSource(src,signal),undefined,true)
    return cover??sidecar(entry,signal)
  }
  return (await inspectFile(entry,true,signal)).info.cover
}
