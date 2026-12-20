import type {Entry} from './loader.ts'

export type Album={id:string;title:string;artist:string;year?:number;tracks:Entry[]}
export type AlbumOverride=Omit<Album,'tracks'> & {seed:string;custom?:boolean}
export const albumName=(entry:Entry)=>entry.albumOverride?.title??entry.album
export const representative=(album:Album)=>album.tracks.find(e=>!e.albumOverride)??album.tracks[0]
const clean=(s?:string)=>s?.trim().normalize('NFC').replace(/\s+/g,' ').toLowerCase()??''
const trackId=(e:Entry)=>e.key??e.id
const known=(e:Entry)=>!!e.album?.trim()&&e.album!=='未知专辑'
const credit=(e:Entry)=>e.albumArtist?.trim()||e.artist?.trim()||''
const group=(e:Entry)=>JSON.stringify([clean(e.album),clean(credit(e))])
const order=(e:Entry)=>e.trackNumber&&e.trackNumber>0?e.trackNumber:Infinity

// Prefer release identifiers over display strings (guest performers, translated
// album names and mixed file formats). Without one, trust the album credit.
// Untagged files never collapse into one enormous "unknown" album.
export function indexAlbums(entries:Entry[]) {
  const releases=new Map<string,Set<string>>()
  for(const e of entries) if(e.release && known(e) && credit(e)) {
    const name=group(e), ids=releases.get(name)??new Set<string>()
    ids.add(e.release)
    releases.set(name,ids)
  }
  const groups=new Map<string,Album>(),byTrack=new Map<string,Album>()
  for(const e of entries) {
    const name=group(e),ids=releases.get(name)
    const release=e.release??(ids?.size===1?[...ids][0]:undefined)
    const id=e.demo?'demo':release??(known(e)&&credit(e)?'credit:'+name:'single:'+trackId(e))
    let album=groups.get(id)
    if(!album) {
      album={id,title:known(e)?e.album!.trim():e.name,artist:'',tracks:[]}
      groups.set(id,album)
    }
    if(!album.year && e.year && e.year>0)album.year=e.year
    album.tracks.push(e)
    byTrack.set(trackId(e),album)
  }
  for(const album of groups.values()) {
    album.tracks.sort((a,b)=>((a.discNumber||1)-(b.discNumber||1))||order(a)-order(b))
    const named=album.tracks.find(e=>e.albumArtist?.trim())?.albumArtist
    const artists=new Set(album.tracks.map(e=>e.artist).filter(Boolean))
    album.artist=named||(artists.size>3?'群星':[...artists].join(' / '))||'未知歌手'
  }
  return {of:(entry:Entry)=>byTrack.get(trackId(entry)),groups}
}
