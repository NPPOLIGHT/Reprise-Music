import {playlistArt,editCover} from './playlist-art.ts'
import {action,sheet,description} from './dialogs.ts'
import {byId} from './ui.ts'

// Artwork is owned by the local recording, never the album or loop book.
// Only a UUID lives in synchronous storage. Do not read JPEGs until visible.
const storage=(digest:string)=>'reprise.songArt.'+digest
const references=new Map<string,string|undefined>()
export function songArt(key?:string) {
  if(!key)return
  if(!references.has(key)) {
    let id=''
    try {id=localStorage.getItem(storage(key))??''} catch { /* private window */ }
    references.set(key,/^[a-f0-9-]{36}$/.test(id)?id:undefined)
  }
  return references.get(key)
}

export function songArtControl(current:()=>{key:string;name:string;assigned:boolean}|undefined,
  refresh:(key:string)=>void) {
  const disc=byId<HTMLImageElement>('discArt')
  disc.parentElement!.parentElement!.removeAttribute('aria-hidden')
  disc.tabIndex=0
  disc.setAttribute('role','button')
  disc.setAttribute('aria-label','查看歌曲封面')
  disc.draggable=false
  disc.onkeydown=e=>{if(e.key==='Enter'||e.key===' '){e.preventDefault();disc.click()}}
  disc.onclick=()=>{
    const song=current()
    if(!song)return
    const {key,name}=song
    const {body,close}=sheet('songArtwork',name)
    const picture=new Image()
    picture.alt='歌曲封面'
    picture.src=disc.src
    const id=song.assigned?undefined:songArt(key)
    if(id)void playlistArt(id).then(url=>{if(url)picture.src=url})
    const edit=action('自定义歌曲封面','edit',()=>{
      const draft={name,art:id}
      close()
      editCover(draft,picture,()=>{
        if(draft.art)localStorage.setItem(storage(key),draft.art)
        else localStorage.removeItem(storage(key))
        references.set(key,draft.art)
        refresh(key)
      },'编辑歌曲封面')
    },'editSongCover')
    body.append(picture)
    if(song.assigned)description(body,'当前跟随专辑封面。更改只对这首歌生效，恢复默认后继续跟随专辑。')
    body.append(edit)
  }
}
