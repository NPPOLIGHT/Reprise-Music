import {fileSource,tagSource,type AudioSource} from './file-access.ts'
import {openNcm} from './ncm.ts'
import {metadata,type Details} from './tracks.ts'
import {sidecar} from './native.ts'
import type {Entry} from './loader.ts'

export async function inspectFile(entry:Entry,details:boolean,signal?:AbortSignal) {
  const original=fileSource(entry)
  const wrap=entry.kind==='NCM'?await openNcm(original,signal):undefined
  const source:AudioSource=wrap??original
  const info=await metadata(tagSource(source,signal),undefined,details)
  signal?.throwIfAborted()
  if(wrap) {
    // The wrapper usually has the full artist list. Keep musical tags such as
    // ReplayGain, disc/track, lyrics and loop markers from the inner stream.
    const m=wrap.tags
    info.title=m.title??info.title
    info.artist=m.artist??info.artist
    info.album=m.album??info.album
    info.release=m.release??info.release
    info.duration??=m.duration
    if(details && !info.cover)info.cover=await wrap.artwork(signal).catch(()=>undefined)
  }
  if(details && !info.cover)info.cover=await sidecar(entry,signal).catch(()=>undefined)
  signal?.throwIfAborted()
  return {source,info,codec:wrap?.kind}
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
