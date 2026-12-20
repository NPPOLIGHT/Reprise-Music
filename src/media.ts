import {fileSource,tagSource,preload,type AudioSource} from './file-access.ts'
import {openNcm} from './ncm.ts'
import {inspectMp4,mp4Label} from './mp4.ts'
import {metadata,type Details} from './tracks.ts'
import {sidecar,windows,android} from './native.ts'
import type {Entry} from './loader.ts'

// The cover reader already parses the complete tags of normal files. Keep
// a small working set without retaining streams or their abort signals.
const recent=new Map<string,{info:Details;at:number;cost:number}>()
const version=(e:Entry)=>(windows || (android && (!e.coverRef || /:[1-9]\d*$/.test(e.coverRef)))) &&
  e.localRef && e.key && !e.file && !e.missing?
  [e.key,e.localRef,e.modified,e.size,e.coverRef].join('/'):''
export function recentDetails(entry:Entry) {
  const key=version(entry)
  const saved=recent.get(key)
  if(saved && Date.now()-saved.at<120000) {
    recent.delete(key)
    recent.set(key,saved)
    return {...saved.info}
  }
  recent.delete(key)
}

function rememberDetails(entry:Entry,info:Details) {
  const key=version(entry)
  if(!key || !info.sourceRate || (entry.coverRef && !info.cover))return
  const cost=(info.cover?.size??0)+2*(info.lyrics?.length??0)+
    (info.synced?.reduce((n,v)=>n+64+2*v.text.length,0)??0)
  const budget=(android?6:12)*1024**2
  if(cost>budget)return
  recent.delete(key)
  recent.set(key,{info:{...info},at:Date.now(),cost})
  let bytes=0
  for(const item of recent.values())bytes+=item.cost
  while(recent.size>(android?16:24) || bytes>budget) {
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
  const mp4=source.kind==='M4A'||source.kind==='MP4'?entry.mp4??await inspectMp4(source,signal):undefined
  const hit=playback && recentDetails(entry)
  if(hit)return {source,mp4,info:hit,codec:wrap?.kind}
  // Playback can also start from a partial index, including an entry
  // without a duration, sample rate or digest. Parse optional tags later.
  if(playback && details) {
    const info:Details={title:entry.name,artist:entry.artist,album:entry.album,
      duration:entry.seconds,sourceRate:entry.rate,channels:entry.channels,
      marker:entry.marker,gain:entry.gain,encoding:source.kind}
    if(wrap)applyWrapper(info,wrap.tags)
    if(wrap && android) {
      // NCM usually has a dedicated picture slot. Read it independently of
      // the audio tags and avoid parsing those tags twice on a cold play.
      let tags:Details|undefined,picture:Blob|undefined
      const remember=()=>{
        if(tags && picture && !signal?.aborted)rememberDetails(entry,{...tags,cover:picture})
      }
      return {source,mp4,info,codec:wrap.kind,
        complete:async(s:AbortSignal)=>{
          tags=await readDetails(entry,source,wrap,true,s,false)
          remember()
          return tags
        },
        artwork:async(s:AbortSignal)=>{
          picture=await wrap.artwork(s).catch(()=>undefined)
          s.throwIfAborted()
          if(!picture)return (await readDetails(entry,source,wrap,true,s)).cover
          remember()
          return picture
        }}
    }
    return {source,mp4,info,codec:wrap?.kind,
      complete:(s:AbortSignal)=>readDetails(entry,source,wrap,true,s,false),
      artwork:async(s:AbortSignal)=>(await readDetails(entry,source,wrap,true,s)).cover}
  }
  const info=await readDetails(entry,source,wrap,details,signal)
  if(mp4) {
    const track=mp4.tracks.find(t=>t.codec==='av3a')??mp4.tracks[0]
    info.encoding=mp4Label(mp4)
    info.channels=track?.channels||info.channels
    info.sourceRate=track?.rate||info.sourceRate
    info.duration??=track?.duration
  }
  return {source,mp4,info,codec:wrap?.kind}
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
