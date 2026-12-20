import {openDB,type DBSchema} from 'idb'
import type {Entry} from './loader.ts'
import {inspectFile} from './media.ts'
import {InvalidNcm} from './ncm.ts'
import {unsupportedMp4,VideoFile} from './mp4.ts'
import {fingerprint} from './file-access.ts'
import {libraryFiles,hosted,android,type Registered} from './native.ts'

type Snapshot = Omit<Entry,'file'|'lyricFile'|'coverFile'>
const TAG_VERSION=3
// v2 already identified plain files and MP3/FLAC wrappers. Only re-probe
// previously unknown wrappers and MP4 containers, retaining their digests.
function currentTags(e:Entry) {
  return e.tagVersion===TAG_VERSION || (e.tagVersion===2 && e.kind!=='M4A' && e.kind!=='MP4' &&
    (e.kind!=='NCM'||e.codec==='MP3'||e.codec==='FLAC'))
}
interface LibraryDB extends DBSchema { tracks:{key:string;value:Snapshot} }
export const ref=(e:Entry)=>e.key??e.id
// Keep unsupported originals in playlists, but skip them during playback.
export const externalOnly=(e:Entry)=>(e.kind==='NCM' && !e.codec)||unsupportedMp4(e.mp4)
export const playable=(e:Entry)=>!e.missing && !externalOnly(e)
const audio=/\.(mp3|flac|wav|oga|ogg|opus|m4a|aac|ncm)$/i
export const clean=(s:string)=>s.normalize('NFC').replace(/\\/g,'/').toLocaleLowerCase()
const stem=(s:string)=>clean(s).replace(/\.[^./]*$/,'')
export type Manifest={added:number;updated:number;unchanged:number;offline:number;reconnected:number;failed:number}
export function statsText(s:Manifest) {
  return '新增 '+s.added+' · 更新 '+s.updated+' · 未变 '+s.unchanged+' · 重连 '+s.reconnected+
    ' · 离线 '+s.offline+(s.failed?' · 失败 '+s.failed:'')
}
export function portableEntries(items:File[]):Entry[] {
  const links=new Map<string,File>(),art=new Map<string,File>()
  const path=(f:File)=>f.webkitRelativePath||f.name
  for(const f of items) {
    if (/\.lrc$/i.test(f.name)) links.set(stem(path(f)),f)
    if (/\.(jpe?g|png|webp)$/i.test(f.name)) art.set(stem(path(f)),f)
  }
  return items.filter(f=>/\.mp4$/i.test(f.name)?!f.webkitRelativePath:
    audio.test(f.name) || f.type.startsWith('audio/')).map(f=>({
    id:'web:'+path(f),name:f.name.replace(/\.[^.]+$/,''),filename:f.name,
    size:f.size,file:f,path:path(f),root:f.webkitRelativePath?.split('/')[0]||'',
    kind:f.name.split('.').pop()?.toUpperCase(),modified:f.lastModified,lyricFile:links.get(stem(path(f))),
    coverFile:art.get(stem(path(f)))
  }))
}
export function registered(items:Registered[]):Entry[] {
  return items.filter(e=>/^[0-9a-f]{64}$/.test(e.id) &&
    (audio.test(e.name)||(!e.root && /\.mp4$/i.test(e.name)))).map(e=>({
    id:e.id,localRef:e.id,size:e.size,modified:e.modified,filename:e.name,name:e.name.replace(/\.[^.]+$/,''),
    path:e.path||e.name,root:e.root,kind:e.name.split('.').pop()?.toUpperCase(),lyricRef:!!e.lyrics,coverRef:e.cover
  }))
}
export function unchanged(here:Entry,there:Entry) {
  return !!here.key && !!here.modified && here.modified===there.modified && here.size===there.size
}

export class Catalog {
  private db=openDB<LibraryDB>('reprise-library',1,{upgrade(db){db.createObjectStore('tracks',{keyPath:'id'})}}).catch(()=>null)
  private entries=new Map<string,Entry>()
  private controller?:AbortController
  private hidden=new Set<string>()
  private stored:Snapshot[]=[]
  status='本机音乐只读。移除项目不影响原文件。'
  get all() {
    const byKey=new Map<string,Entry>()
    for (const e of this.entries.values()) {
      if (this.hidden.has(e.id)) continue
      if (!byKey.has(ref(e)) || byKey.get(ref(e))?.missing || !e.missing) byKey.set(ref(e),e)
    }
    return [...byKey.values()]
  }
  async restore() {
    try {this.hidden=new Set(JSON.parse(localStorage.getItem('reprise.ignored')??'[]'))}catch{}
    this.stored=await (await this.db)?.getAll('tracks').catch(()=>[])??[]
    for(const e of this.stored) this.entries.set(e.id,{...e,missing:e.localRef?!!e.missing:true})
  }
  async refresh(force=false,progress?:(done:number,count:number)=>void) {
    if(!hosted) throw new Error('请重新选择原文件夹刷新，浏览器只读取本次授权的文件。')
    return this.index(registered(await libraryFiles()),'native',force,progress)
  }
  hide(e:Entry) {
    this.hidden.add(e.id)
    this.storeHidden()
  }
  private storeHidden() {try {localStorage.setItem('reprise.ignored',JSON.stringify([...this.hidden]))} catch{}}
  async index(batch:Entry[],mode:'add'|'native'|'folder',force=false,progress?:(a:number,b:number)=>void) {
    this.controller?.abort()
    const controller=this.controller=new AbortController()
    const signal=controller.signal
    const previous=new Map(this.entries)
    const next=new Map(this.entries)
    const roots=new Set(batch.map(e=>e.root))
    // Offline is a state, never an instruction to delete a track or its settings.
    for(const [id,old] of previous) {
      if((mode==='native' && old.localRef) || (mode==='folder' && old.root && roots.has(old.root))) {
        next.set(id,{...old,missing:true})
      }
    }
    const was=new Set([...previous.values()].map(ref))
    const report:Manifest={added:0,updated:0,unchanged:0,offline:0,reconnected:0,failed:0}
    const modified:Entry[]=[]
    const selected:Entry[]=[]
    let i=0
    for (const incoming of batch) {
      signal.throwIfAborted()
      if (mode!=='native') this.hidden.delete(incoming.id)
      else if (this.hidden.has(incoming.id)) continue
      const old=previous.get(incoming.id)
      let found:Entry
      const same=old && !force && unchanged(old,incoming) && (incoming.localRef || mode==='folder')
      if(same && currentTags(old)) {
        found={...old,...incoming,name:old.name,missing:false}
        if (old.missing) report.reconnected++
        else report.unchanged++
        if(old.missing||old.path!==incoming.path||old.lyricRef!==incoming.lyricRef||old.coverRef!==incoming.coverRef) modified.push(found)
      } else {
        try {
          // Older snapshots only recorded NCM filenames. Refresh their tags
          // once, reusing the original digest so playlists and edits survive.
          // Spread out new full-file digests while Android reports thermal
          // throttling. Never delay reconnects, playback reads or cache hits.
          if(android && !same && i>0 && document.documentElement.dataset.thermal==='limit') {
            await new Promise<void>(done=>setTimeout(done,250))
            signal.throwIfAborted()
          }
          const media=await inspectFile(incoming,false,signal).catch(err=>{
            if(err instanceof InvalidNcm)return
            throw err
          })
          signal.throwIfAborted()
          // The explicit picker accepts .mp4. Never digest a movie or a
          // container without sound just because it passed the name filter.
          if(incoming.kind==='MP4' && !media?.mp4?.tracks.length)throw new VideoFile()
          const digest=same?old.key!:await fingerprint(incoming,signal)
          signal.throwIfAborted()
          const split=incoming.name.indexOf(' - ')
          const m=media?.info
          found={...incoming,key:digest,name:m?.title||(!media&&split>=0?incoming.name.slice(split+3):incoming.name),
            artist:m?.artist??(!media&&split>=0?incoming.name.slice(0,split):undefined),album:m?.album,
            albumArtist:m?.albumArtist,year:m?.year,release:m?.release,discNumber:m?.discNumber,
            trackNumber:m?.trackNumber,tagVersion:TAG_VERSION,codec:media?.codec,mp4:media?.mp4,
            seconds:m?.duration,rate:m?.sourceRate,channels:m?.channels,
            marker:m?.marker,gain:m?.gain,missing:false}
          if(old) report.updated++
          else if(was.has(digest)) report.reconnected++
          else report.added++
          modified.push(found)
        } catch(error) {
          signal.throwIfAborted()
          report.failed++
          if(error instanceof VideoFile && !old) {
            progress?.(++i,batch.length)
            continue
          }
          found={...old??incoming,missing:true}
        }
      }
      if(old && !old.missing && found.key===old.key && !found.missing) {
        Object.assign(old,found)
        found=old
      }
      next.set(found.id,found)
      if(playable(found)) selected.push(found)
      progress?.(++i,batch.length)
    }
    signal.throwIfAborted()
    for(const entry of next.values()) {
      if(entry.missing && !previous.get(entry.id)?.missing) modified.push(entry)
    }
    this.entries=next
    this.storeHidden()
    const conn=await this.db
    if(conn && modified.length) {
      try {
        const tx=conn.transaction('tracks','readwrite')
        for(const e of modified) {
          const {file,lyricFile,coverFile,...row}=e
          void tx.store.put(row)
        }
        await tx.done
      } catch {report.failed++}
    }
    report.offline=this.all.filter(e=>e.missing).length
    this.status=statsText(report)
    return {report,selected}
  }
}
