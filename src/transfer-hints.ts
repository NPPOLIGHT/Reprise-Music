import type {Entry} from './loader.ts'
import type {Bundle} from './transfer.ts'
import {playable,ref} from './catalog.ts'

export type Hint={title?:string;artist?:string;filename?:string;seconds:number}
const digest=/^reprise\.v1\.[a-f0-9]{64}$/

export function readHints(raw:Record<string,Hint>,ids:Set<string>) {
  if(!raw || typeof raw!=='object' || Array.isArray(raw))
    throw new Error('歌曲关联信息格式无效。')
  const hints:Record<string,Hint>={}
  for(const [id,h] of Object.entries(raw)) {
    if(!digest.test(id)||!ids.has(id)||!h||!Number.isFinite(h.seconds)||h.seconds<=0||h.seconds>96*3600||
       [h.title,h.artist,h.filename].some(v=>v!==undefined &&
         (typeof v!=='string'||v.length>1024||/[\u0000-\u001f]/.test(v)))||
       /[\\/:]/.test(h.filename??''))
      throw new Error('歌曲关联信息无效。请检查摘要、时长和文件名。')
    const {title,artist,filename,seconds}=h
    hints[id]={title,artist,filename,seconds}
  }
  return hints
}

// Keep version labels, punctuation and the order of artist credits. In
// particular, do not reduce "Song (Instrumental)" to "Song".
const fold=(s='')=>s.normalize('NFC').trim().toLowerCase().replace(/\s+/g,' ')
function identity(id:string,h:Hint) {
  const stem=fold(h.filename).replace(/\.(mp3|flac|wav|oga|ogg|opus|m4a|aac|ncm)$/,'')
  const split=stem.indexOf(' - ')
  const file=split>0?stem:''
  const artist=fold(h.artist)
  const name=fold(h.title)
  // The library falls back to the entire stem when tags are absent.
  const title=file && name===file?'':name
  const labels=new Set<string>()
  if(title && artist)labels.add(artist+'\0'+title)
  if(file)labels.add(file.slice(0,split)+'\0'+file.slice(split+3))
  return {id,artist,title,seconds:h.seconds,labels}
}
type Song=ReturnType<typeof identity>

// Index in both directions. If even one other recording could claim this
// target, neither source can use it. No tie-breaking by order or distance.
function lookup(songs:Song[]) {
  const index=new Map<string,Song[]>()
  for(const song of songs)for(const label of song.labels) {
    const key=Math.floor(song.seconds)+':'+label
    const bucket=index.get(key)
    if(bucket)bucket.push(song)
    else index.set(key,[song])
  }
  return (song:Song)=>{
    let hit:Song|undefined
    for(const label of song.labels)for(let offset=-1;offset<=1;offset++) {
      const key=(Math.floor(song.seconds)+offset)+':'+label
      for(const candidate of index.get(key)??[]) {
        if(Math.abs(song.seconds-candidate.seconds)>1)continue
        if(hit && candidate.id!==hit.id)return
        hit=candidate
      }
    }
    return hit
  }
}

// Only the explicitly approved preview is remapped. Audio paths, profile
// offsets, preset sample rates and the original import remain untouched.
export function matchHints(original:Bundle,entries:Entry[]) {
  const links=new Map<string,string>()
  const {hints,songs,lists,likes}=original
  if(!hints)return {bundle:original,links}
  const reserved=new Set([...Object.keys(songs),...likes,...lists.flatMap(l=>l.ids)])
  const known=new Set(entries.filter(e=>!e.missing).map(ref))
  const incoming=Object.entries(hints).filter(([id])=>!known.has(id)).map(([id,h])=>identity(id,h))
  if(!incoming.length)return {bundle:original,links}
  const local=lookup(entries.filter(e=>playable(e)&&!e.demo&&digest.test(ref(e))&&
    Number.isFinite(e.seconds)&&e.seconds!>0).map(e=>identity(ref(e),{
      title:e.name,artist:e.artist,filename:e.filename??e.file?.name,seconds:e.seconds!
    })))
  const source=lookup(incoming)
  for(const song of incoming) {
    const hit=local(song)
    if(!hit||reserved.has(hit.id)||source(hit)?.id!==song.id)continue
    // Identical filenames cannot override contradictory tags or make an
    // imported loop fit inside a shorter recording.
    if(song.artist&&hit.artist&&song.artist!==hit.artist ||
       song.title&&hit.title&&song.title!==hit.title ||
       songs[song.id]?.presets.some(p=>p.selection.b>Math.round(p.rate*hit.seconds)+1))continue
    links.set(song.id,hit.id)
  }
  const mapped=(id:string)=>links.get(id)??id
  const bundle:Bundle={...original,hints:undefined,
    songs:Object.fromEntries(Object.entries(songs).map(([id,p])=>[mapped(id),p])),
    lists:lists.map(list=>({...list,ids:list.ids.map(mapped)})),likes:likes.map(mapped)}
  return {bundle,links}
}
