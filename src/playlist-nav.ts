import {action} from './dialogs.ts'
import {byId} from './ui.ts'
import {editCover,playlistArt} from './playlist-art.ts'
import type {Playlists} from './playlists.ts'
import type {Playlist} from './transfer.ts'
import type {Entry} from './loader.ts'
import type {Covers} from './covers.ts'

export function playlistNav(manager:Playlists,pictures:Covers,
    first:(list:Playlist)=>Entry|undefined,bind:(img:HTMLImageElement,e:Entry,large:boolean)=>void) {
  const aside=document.querySelector('aside nav')!
  const tabs=document.querySelector('.tabs')!
  const small=matchMedia('(max-width:745px)')
  const group=document.createElement('section')
  group.id='playlistGroup'
  group.setAttribute('aria-label','我的歌单')
  const head=document.createElement('div')
  const tray=document.createElement('div')
  tray.id='playlistRows'
  // Keep the horizontal strip in its own scrollport. Moving it to a
  // temporary rail used to lift every row by a full strip while opening.
  const drawer=document.createElement('section')
  drawer.id='drawerPlaylists'
  const drawerHead=document.createElement('div'),drawerRows=document.createElement('div')
  drawerRows.id='drawerRows'
  drawer.setAttribute('aria-label','我的歌单')
  drawer.append(drawerHead,drawerRows)
  const vertical=()=>small.matches?drawerRows:tray
  const library=byId('library')
  const open=()=>manager.open(manager.shown??manager.values[0])
  const header=action('我的歌单','forward',()=>{
    const list=vertical()
    list.hidden=!list.hidden
    header.setAttribute('aria-expanded',String(!list.hidden))
  },'navLists')
  header.className=''
  header.setAttribute('aria-controls',tray.id)
  header.setAttribute('aria-expanded','true')
  const add=action('新建歌单','plus',()=>manager.create(),'createPlaylist',true)
  const more=action('管理歌单','more',()=>manager.choose(),'managePlaylists',true)
  drawerHead.append(action('新建歌单','plus',()=>manager.create(),'drawerCreate',true),
    action('管理歌单','more',()=>manager.choose(),'drawerManage',true))
  head.append(add,more)
  group.append(head,tray)
  const tab=(label:string,id:string)=>{
    const btn=action(label,'next',()=>manager.values.length?open():manager.create(),id)
    btn.replaceChildren(label)
    btn.className=''
    return btn
  }
  const mobile=tab('歌单','mobileLists')
  tabs.append(mobile)
  function place() {
    if(small.matches) {
      tabs.after(group)
      drawerHead.prepend(header)
      aside.append(drawer)
    } else {
      head.prepend(header)
      aside.append(group)
      drawer.remove()
      pictures.release(drawerRows)
      drawerRows.replaceChildren()
    }
    tray.hidden=drawerRows.hidden=false
    header.setAttribute('aria-controls',vertical().id)
    header.setAttribute('aria-expanded','true')
  }
  small.addEventListener('change',()=>{
    place()
    rebuild()
    highlight(library.classList.contains('playlistView')?manager.shown:undefined)
  })
  place()
  const large=byId<HTMLImageElement>('collectionCover')
  const pencil=action('编辑歌单封面','edit',()=>{
    if(manager.shown)editCover(manager.shown,large,()=>manager.save())
  },'editPlaylistCover',true)
  large.parentElement!.append(pencil)
  function art(img:HTMLImageElement,p?:Playlist,entry?:Entry) {
    const key=p?.art
    if(key && img.dataset.art===key)return
    if(key) {
      img.dataset.art=key
      void playlistArt(key).then(url=>{
        if(!img.isConnected||img.dataset.art!==key||!url)return
        pictures.releaseImage(img)
        img.src=url
      })
    }else delete img.dataset.art
    if(entry)bind(img,entry,img===large)
    else {
      pictures.releaseImage(img)
      img.src=pictures.jacket('playlist')
    }
  }
  function rebuild() {
    fill(tray)
    if(small.matches)fill(drawerRows)
  }
  function fill(listEl:HTMLElement) {
    pictures.release(listEl)
    listEl.replaceChildren(...manager.values.map(list=>{
      const btn=document.createElement('button')
      btn.className='playlistRow'
      btn.title=list.name+' · '+list.ids.length+' 首'
      btn.setAttribute('aria-label',btn.title)
      btn.onclick=()=>manager.open(list)
      const img=new Image()
      img.alt=''
      art(img,list,first(list))
      const caption=document.createElement('span')
      const title=document.createElement('strong'),count=document.createElement('span')
      title.textContent=list.name
      count.textContent=list.ids.length+' 首'
      caption.append(title,count)
      btn.append(img,caption)
      return btn
    }))
    if(!manager.values.length) {
      const empty=action('新建歌单','plus',()=>manager.create(),listEl===tray?'firstPlaylist':'drawerFirst')
      empty.className=''
      listEl.append(empty)
    }
  }
  function update(inside:boolean,entry?:Entry) {
    const p=inside?manager.shown:undefined
    library.classList.toggle('playlistView',inside)
    pencil.hidden=!p
    art(large,p,p?first(p):entry)
    for(const tab of [mobile]){
      tab.classList.toggle('active',inside)
      tab.setAttribute('aria-pressed',String(inside))
    }
    highlight(p)
  }
  function highlight(p?:Playlist) {
    if(p && !vertical().querySelector('.active')) {
      vertical().hidden=false
      header.setAttribute('aria-expanded','true')
    }
    highlightRows(tray,p)
    if(small.matches)highlightRows(drawerRows,p)
  }
  function highlightRows(rows:HTMLElement,p?:Playlist) {
    const buttons=[...rows.children]
    for(const [i,btn] of buttons.entries()) {
      const active=!!p && manager.values[i]===p
      btn.classList.toggle('active',active)
      if(active) {
        btn.setAttribute('aria-current','page')
        // Keep the selected tile in view without scrolling the song list.
        const el=btn as HTMLElement
        if(rows===tray && tray.scrollWidth>tray.clientWidth) {
          const r=el.getBoundingClientRect(),t=tray.getBoundingClientRect()
          tray.scrollLeft+=Math.min(0,r.left-t.left)+Math.max(0,r.right-t.right)
        }
      } else btn.removeAttribute('aria-current')
    }
  }
  return {rebuild,update}
}
