import {validCurve,fiveBand} from './equalizer.ts'
import {isDigest,filename} from './file-access.ts'
import {profile,validateProfile,mergeProfiles,type Profile} from './profiles.ts'
import {ref,clean} from './catalog.ts'
import type {Entry} from './loader.ts'
import {readHints,type Hint} from './transfer-hints.ts'
export {matchHints} from './transfer-hints.ts'

export type Playlist={name:string;ids:string[];art?:string}
export const LISTS='reprise.playlists.v2'
export const LIKES='reprise.likes'
export const PREFS:Record<string,(x:string)=>boolean>={
  theme:x=>['prism','night','classic','paper','lines'].includes(x),
  dayTheme:x=>PREFS.theme(x),nightTheme:x=>PREFS.theme(x),
  dust:percent,background:percent,motion:x=>/^\d+$/.test(x)&&+x<=150,
  volume:percent,saver:toggle,autoTheme:toggle,
  dayStart:hm,nightStart:hm,
  rg:x=>['off','track','album'].includes(x),
  eq:x=>{try {const a=JSON.parse(x);return validCurve(a)}catch{return false}}
}
function percent(x:string){return /^\d{1,3}$/.test(x)&&+x<=100}
function toggle(x:string){return x==='1'||x==='0'}
function hm(x:string){return /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(x)}
// Retired built-in IDs remain valid inputs in old bundles. Never reject
// an entire library or erase its unrelated local profiles because of them.
export function localSong(id:string) {
  return !/^(?:reprise\.v1\.)?(?:tide|glass|metro)$/.test(id)
}
export function songRefs(raw:unknown) {
  return Array.isArray(raw)?[...new Set(raw.filter(isDigest))]:[]
}
export function listsFrom(raw:unknown,local=false):Playlist[] {
  if (!Array.isArray(raw)||raw.length>1000) throw new Error('歌单数量或格式无效。')
  const names=new Set<string>()
  return raw.map(p=>{
    if (!p||typeof p.name!=='string'||!p.name.trim()||p.name.length>64||names.has(p.name)||
        !Array.isArray(p.ids)||p.ids.length>50000||!p.ids.every(isDigest))
      throw new Error('歌单名称重复或歌曲摘要无效。')
    names.add(p.name)
    // Never resolve an external configuration's reference to a local photo.
    const art=local&&typeof p.art==='string'&&/^[a-f0-9-]{36}$/.test(p.art)?p.art:undefined
    return {name:p.name,ids:songRefs(p.ids).filter(localSong),...(art?{art}:{})}
  })
}
export function readLists() {
  try{return listsFrom(JSON.parse(localStorage.getItem(LISTS)??'[]'),true)}catch{return []}
}

export type Bundle={schema:'reprise/2';songs:Record<string,Profile>;settings:Record<string,string>;lists:Playlist[];likes:string[];extendedVolume?:number;edgeWidth?:string;eq10?:number[];eqBase?:number[];hints?:Record<string,Hint>}
export function exportBundle(lists:Playlist[],likes:string[]):Bundle {
  const songs:Record<string,Profile>={},settings:Record<string,string>={
    theme:'prism',dayTheme:'classic',nightTheme:'prism',dust:'78',background:'100',motion:'100',
    volume:'75',saver:'0',autoTheme:'0',dayStart:'07:00',nightStart:'19:00',rg:'track',eq:'[0,0,0,0,0]'
  }
  for(let i=0;i<localStorage.length;i++) {
    const key=localStorage.key(i)
    if(!isDigest(key)) continue
    const p=profile(key)
    if(p.presets.length || p.shift) songs[key]=p
  }
  for(const key of Object.keys(PREFS)){
    const value=localStorage.getItem('reprise.'+key)
    if(value!==null && PREFS[key](value)) settings[key]=value
  }
  const savedVolume=localStorage.getItem('reprise.volume')??''
  const extended=/^1\d{2}$|^200$/.test(savedVolume) && Number(savedVolume)>100
  if(extended)settings.volume='100'
  // A v0.2.0 reader checks every key inside settings and ignores optional
  // top-level fields. Keep the exchange file readable in both directions.
  const width=localStorage.getItem('reprise.edgeWidth')??'3'
  const edgeWidth=validEdge(width)?width:'3'
  const curve=JSON.parse(settings.eq) as number[]
  settings.eq=JSON.stringify(fiveBand(curve))
  let base:unknown
  try {base=JSON.parse(localStorage.getItem('reprise.eqBase')??'null')} catch {}
  return {schema:'reprise/2',songs,settings,lists:listsFrom(lists),likes:songRefs(likes),edgeWidth,
    ...(extended?{extendedVolume:Number(savedVolume)}:{}),
    ...(curve.length===10?{eq10:curve}:{}),
    ...(curve.length===10 && validCurve(base) && base.length===5?{eqBase:base}:{})}
}
function validEdge(width:unknown):width is string {
  return typeof width==='string' && /^(?:[1-4](?:\.5)?|5)$/.test(width)
}
export function readBundle(text:string):Bundle {
  const raw=JSON.parse(text.replace(/^\uFEFF/,'')) as Bundle
  if(raw?.schema!=='reprise/2'||typeof raw.songs!=='object'||!raw.songs||
     typeof raw.settings!=='object'||!raw.settings||!Array.isArray(raw.likes)||!raw.likes.every(isDigest))
    throw new Error('请选择余韵设置 JSON。')
  const songs:Record<string,Profile>={},settings:Record<string,string>={}
  for(const [id,p] of Object.entries(raw.songs)){
    if(!isDigest(id)) throw new Error('文件包含无效歌曲摘要。')
    songs[id]=validateProfile(p)
  }
  for(const [key,value] of Object.entries(raw.settings)) {
    if(!Object.hasOwn(PREFS,key)||typeof value!=='string'||value.length>120||!PREFS[key](value))
      throw new Error('文件包含无法识别的设置。')
    settings[key]=value
  }
  if(raw.edgeWidth!==undefined && !validEdge(raw.edgeWidth))throw new Error('灯带宽度应为 1 至 5 像素。')
  const lists=listsFrom(raw.lists),likes=songRefs(raw.likes)
  const bundle:Bundle={schema:'reprise/2',songs,settings,lists,likes,edgeWidth:raw.edgeWidth}
  if(raw.extendedVolume!==undefined) {
    if(!Number.isInteger(raw.extendedVolume)||raw.extendedVolume<=100||raw.extendedVolume>200||
       settings.volume!=='100')throw new Error('扩展音量设置无效。')
    bundle.extendedVolume=raw.extendedVolume
  }
  if(raw.eq10!==undefined) {
    if(!validCurve(raw.eq10)||raw.eq10.length!==10)throw new Error('十段均衡器设置无效。')
    bundle.eq10=raw.eq10
  }
  if(raw.eqBase!==undefined) {
    if(!raw.eq10||!validCurve(raw.eqBase)||raw.eqBase.length!==5)throw new Error('均衡器原有增益无效。')
    bundle.eqBase=raw.eqBase
  }
  if(raw.hints!==undefined)
    bundle.hints=readHints(raw.hints,new Set([...Object.keys(songs),...likes,...lists.flatMap(l=>l.ids)]))
  return bundle
}
export type Strategy='keep'|'merge'|'replace'
type Conflict={key:string;title:string} & (
  {kind:'song';here:Profile;incoming:Profile} | {kind:'list';here:Playlist;incoming:Playlist}
)
export function preview(bundle:Bundle,entries:Entry[],lists:Playlist[]) {
  const known=new Map(entries.filter(e=>!e.missing).map(e=>[ref(e),e]))
  const keys=new Set([...Object.keys(bundle.songs),...bundle.lists.flatMap(l=>l.ids),...bundle.likes])
  const conflicts:Conflict[]=[]
  let matches=0
  for(const id of keys) {
    const here=profile(id)
    if(known.has(id)) matches++
    if((here.presets.length||here.shift) && bundle.songs[id] && JSON.stringify(here)!==JSON.stringify(bundle.songs[id]))
      conflicts.push({kind:'song',key:id,title:known.get(id)?.name??'离线歌曲 · '+id.slice(-12),
        here,incoming:bundle.songs[id]})
  }
  for(const incoming of bundle.lists) {
    const same=lists.find(p=>p.name===incoming.name)
    if(same && JSON.stringify(same.ids)!==JSON.stringify(incoming.ids)) conflicts.push({
      kind:'list',key:'list:'+incoming.name,title:'歌单 · '+incoming.name,here:same,incoming})
  }
  return {matches,unmatched:keys.size-matches,conflicts}
}
export function commitBundle(b:Bundle,base:Strategy,preferences:boolean,likes:string[],
    decisions:ReadonlyMap<string,Strategy>=new Map()) {
  // Validate the full write set first. No deletion or audio path is ever imported.
  const writes=new Map<string,string>()
  const lists=readLists()
  for(const [id,p] of Object.entries(b.songs)) {
    const strategy=decisions.get(id)??base
    const old=profile(id)
    const conflict=old.presets.length>0||old.shift!==0
    if(strategy==='keep' && conflict) continue
    writes.set(id,JSON.stringify(strategy==='merge'&&conflict?mergeProfiles(old,p):p))
  }
  for(const incoming of b.lists){
    const strategy=decisions.get('list:'+incoming.name)??base
    const here=lists.find(p=>p.name===incoming.name)
    if(!here) lists.push(incoming)
    else if(strategy==='merge') here.ids=songRefs(here.ids.concat(incoming.ids))
    else if(strategy==='replace') here.ids=incoming.ids
  }
  writes.set(LISTS,JSON.stringify(listsFrom(lists,true)))
  writes.set(LIKES,JSON.stringify([...new Set(likes.concat(b.likes))]))
  if(preferences) {
    for(const [key,v] of Object.entries(b.settings)) writes.set('reprise.'+key,v)
    if(b.extendedVolume!==undefined)writes.set('reprise.volume',String(b.extendedVolume))
    if(b.eq10)writes.set('reprise.eq',JSON.stringify(b.eq10))
    if(b.eq10 || b.settings.eq)writes.set('reprise.eqBase',JSON.stringify(b.eqBase??null))
    if(b.edgeWidth!==undefined)writes.set('reprise.edgeWidth',b.edgeWidth)
  }
  const previous=new Map<string,string|null>()
  try {
    for(const [key,value] of writes) {
      previous.set(key,localStorage.getItem(key));localStorage.setItem(key,value)
    }
  } catch {
    for(const [key,value] of [...previous].reverse()) {
      if(value===null) localStorage.removeItem(key)
      else localStorage.setItem(key,value)
    }
    throw new Error('本机存储不足，已撤回导入。')
  }
}

export function m3uText(list:Entry[]) {
  const lines=['#EXTM3U']
  const safe=(v:string)=>v.replace(/[\n\r\0]/g,' ')
  for (const e of list) {
    if (!e.demo && !e.missing) {
      lines.push('#EXTINF:'+Math.floor(e.seconds??-1)+','+safe((e.artist?e.artist+' - ':'')+e.name))
      if(isDigest(e.key)) lines.push('#REPRISE-ID:'+e.key)
      const relative=safe(e.path||filename(e)).replace(/\\/g,'/')
      lines.push(relative.startsWith('#')?'./'+relative:relative)
    }
  }
  if(lines.length===1) throw new Error('M3U8 需要至少一首可用的本地歌曲。')
  return lines.join('\r\n')+'\r\n'
}

export function parseM3u(text:string,entries:Entry[]) {
  const found=new Set<string>(),skipped:string[]=[]
  const direct=new Map<string,string>(),paths=new Map<string,string>(),names=new Map<string,string>()
  const assign=(map:Map<string,string>,name:string,id:string)=>{
    map.set(name,map.has(name)&&map.get(name)!==id?'':id)
  }
  for(const e of entries.filter(e=>!e.demo&&!e.missing)){
    direct.set(ref(e),ref(e))
    assign(paths,clean(e.path||filename(e)),ref(e))
    assign(names,clean(filename(e)),ref(e))
  }
  let hint=''
  for(const row of text.split(/\r?\n/)) {
    const line=row.trim()
    if(!line)continue
    if(line.startsWith('#REPRISE-ID:')) {hint=line.slice(12);continue}
    if(line.startsWith('#')) continue
    if(/^[a-z]+:\/\//i.test(line)&&!line.startsWith('file://')) {skipped.push(line);hint='';continue}
    let value=line.replace(/^file:\/\//,'')
    try {value=decodeURI(value)} catch { /* literal percent signs */ }
    const path=clean(value).replace(/^\.\//,'')
    const id=isDigest(hint)?direct.get(hint):paths.get(path)||names.get(path.split('/').pop()!)
    if(id) found.add(id)
    else skipped.push(line)
    hint=''
  }
  return {ids:[...found],skipped}
}
