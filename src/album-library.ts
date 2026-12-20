import {indexAlbums,representative,type Album,type AlbumOverride} from './albums.ts'
import {ref} from './catalog.ts'
import type {Covers} from './covers.ts'
import type {Entry} from './loader.ts'
import {action,sheet,description} from './dialogs.ts'
import {message} from './ui.ts'

const storeKey='reprise.albumAssignments.v1'
function read() {
  const result=new Map<string,AlbumOverride>()
  try {
    for(const [key,a] of Object.entries<AlbumOverride>(JSON.parse(localStorage.getItem(storeKey)??'{}'))) {
      if(a && [a.title,a.artist,a.id,a.seed].every(s=>typeof s==='string'&&s.length))
        result.set(key,a)
    }
  } catch {}
  return result
}

// Build from the immutable file credits every time. Do not serialize an
// Entry reference (including File handles) into the on-disk catalog.
export function arrangeAlbums(songs:Entry[]) {
  const links=read()
  const base=indexAlbums(songs),bySong=new Map(songs.map(s=>[ref(s),s]))
  const groups=new Map<string,Album>(),byTrack=new Map<string,Album>()
  for(const song of songs) {
    delete song.albumSource
    delete song.albumOverride
  }
  for(const song of songs) {
    const link=links.get(ref(song))
    const origin=base.of(song)!
    const target=link && link.id!==origin.id ? (base.groups.get(link.id)??link):origin
    if(link && target!==origin) {
      const source=base.groups.get(link.id)?.tracks.find(e=>!links.has(ref(e)))??bySong.get(link.seed)
      Object.defineProperties(song,{
        albumOverride:{value:{...link,title:target.title,artist:target.artist},configurable:true},
        albumSource:{value:link.custom?undefined:source,configurable:true}
      })
    }
    let item=groups.get(target.id)
    if(!item) {
      item={id:target.id,title:target.title,artist:target.artist,year:target.year,tracks:[]}
      groups.set(item.id,item)
    }
    item.tracks.push(song)
    byTrack.set(ref(song),item)
  }
  for(const a of groups.values())a.tracks.sort((a,b)=>
    Number(!!a.albumOverride)-Number(!!b.albumOverride)||
    (a.discNumber||1)-(b.discNumber||1)||(a.trackNumber||Infinity)-(b.trackNumber||Infinity))
  return {groups,of:(e:Entry)=>byTrack.get(ref(e))??base.of(e)}
}
const collator=new Intl.Collator('zh-Hans',{numeric:true,sensitivity:'base'})
export function findAlbums(groups:Map<string,Album>,value:string) {
  const q=value.trim().normalize('NFC').toLowerCase()
  const has=(s:string)=>s.normalize('NFC').toLowerCase().includes(q)
  return [...groups.values()].filter(a=>!q||has(a.title)||has(a.artist)||
    a.tracks.some(e=>has(e.name)||has(e.artist??''))).sort((a,b)=>collator.compare(a.title,b.title)||collator.compare(a.artist,b.artist))
}

export function albumTile(album:Album,covers:Covers,click:()=>void,compact=false) {
  const tile=document.createElement('button')
  tile.className=compact?'albumOption':'albumTile'
  const seed=representative(album)
  tile.dataset.id=ref(seed)
  const image=new Image()
  const title=document.createElement('strong'),info=document.createElement('small')
  title.textContent=album.title
  info.textContent=[album.artist,album.year,album.tracks.length+' 首'].filter(Boolean).join(' · ')
  tile.title=album.title+' · '+info.textContent
  tile.append(image,title,info)
  if(compact)covers.bind(image,seed,album)
  else covers.bindPreview(image,seed,album)
  tile.onclick=click
  return tile
}

export function followAlbumArt(song:Entry,custom:boolean) {
  if(!song.albumOverride)return
  const links=read()
  const item=links.get(ref(song))
  if(!item)return
  item.custom=custom
  localStorage.setItem(storeKey,JSON.stringify(Object.fromEntries(links)))
}

export function selectAlbum(song:Entry,albums:ReturnType<typeof arrangeAlbums>,covers:Covers,refresh:()=>void) {
  const current=albums.of(song)
  const {dialog,body,close}=sheet('albumPicker','指定专辑')
  description(body,song.name+' · '+(current?.title??'未知专辑'))
  const query=document.createElement('input')
  query.type='search';query.placeholder='搜索专辑、歌手或歌曲'
  query.setAttribute('aria-label','搜索目标专辑')
  const options=document.createElement('div')
  options.className='albumOptions'
  function choose(target?:Album) {
    const links=read()
    if(target) {
      const first=representative(target)
      links.set(ref(song),{id:target.id,title:target.title,artist:target.artist,year:target.year,seed:ref(first.albumSource??first)})
    } else links.delete(ref(song))
    try {localStorage.setItem(storeKey,JSON.stringify(Object.fromEntries(links)))}
    catch {message('本机空间不足，未更改专辑归属。');return}
    close()
    refresh()
    message(target?'已归入《'+target.title+'》，封面跟随专辑。':'已恢复原专辑和歌曲封面。')
  }
  function fill() {
    covers.release(options)
    const items=findAlbums(albums.groups,query.value).filter(a=>a.id!==current?.id)
    options.replaceChildren(...items.map(a=>albumTile(a,covers,()=>choose(a),true)))
    if(!items.length)description(options,query.value?'没有匹配的专辑。':'曲库中还没有其他专辑。')
    options.scrollTop=0
  }
  description(body,'指定后跟随专辑封面。原封面和音频文件都会保留。').className='fine'
  if(song.albumOverride)body.append(action('恢复原专辑和封面','refresh',()=>choose(),'restoreAlbum'))
  query.oninput=fill
  body.append(query,options)
  dialog.addEventListener('close',()=>covers.release(options))
  fill()
}
