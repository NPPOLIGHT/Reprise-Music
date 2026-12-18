import { button, byId, icon, input, message, time } from './ui.ts'
import {isBuffering} from './stream.ts'
import {Covers} from './covers.ts'
import {indexAlbums,type Album} from './albums.ts'
import {InvalidNcm} from './ncm.ts'
import Sortable from 'sortablejs'
import {Catalog,externalOnly,playable,ref,registered,portableEntries} from './catalog.ts'
import {playlistNav} from './playlist-nav.ts'
import {Playlists} from './playlists.ts'
import {PlayOrder,move} from './order.ts'
import {libraryTools} from './library-menu.ts'
import {action,confirmAction,sheet} from './dialogs.ts'
import { android, hosted, sendHost, onHost, watchImports, pickFiles, forget } from './native.ts'
import type { Entry } from './loader.ts'

const names={demo:'循环试听集',local:'本地音乐',liked:'我喜欢的音乐',recent:'最近播放'}
type LibraryView=keyof typeof names|'playlist'
type View=LibraryView|'album'
function list(key:string):string[] {
  try {
    const ids=JSON.parse(localStorage.getItem('reprise.'+key)??'[]')
    return Array.isArray(ids)?ids.filter(x=>typeof x==='string'):[]
  } catch { return [] }
}
function save(key:string,ids:string[]) {
  try {localStorage.setItem('reprise.'+key,JSON.stringify(ids))} catch { /* session only */ }
}

export function makeQueue(
  openTrack:(entry:Entry,play:boolean)=>Promise<boolean>,current:()=>Entry|undefined,
  isPlaying:()=>boolean,enableList:()=>void,
  context:()=>{mode:string;time:number;remaining?:number},restore:(last:{time?:number;mode?:string;remaining?:number})=>void
) {
  const demos:Entry[]=[
    {id:'tide',demo:'tide',name:'潮汐之外',artist:'余韵',album:'循环试听集',seconds:64.8,rate:48000,kind:'MP3'},
    {id:'glass',demo:'glass',name:'玻璃花房',artist:'余韵',album:'循环试听集',seconds:43.2,rate:32000,kind:'MP3'},
    {id:'metro',demo:'metro',name:'凌晨快车',artist:'余韵',album:'循环试听集',seconds:42.24,rate:32000,kind:'MP3'}
  ]
  for(const item of demos) item.key='reprise.v1.'+item.demo
  const pictures=new Covers(isBuffering)
  async function load(entry:Entry,play:boolean) {
    const release=play?pictures.prioritizeAudio():undefined
    try {return await openTrack(entry,play)}
    finally {release?.()}
  }
  let albums=indexAlbums(demos)
  let album:Album|undefined
  let origin:{view:LibraryView;query:string;scroll:number;table:number;song:string}|undefined
  const main=document.querySelector('main')!
  const table=document.querySelector<HTMLElement>('.table')!
  const back=button('albumBack')
  const catalog=new Catalog(), order=new PlayOrder()
  let lookup=new Map<string,Entry>()
  let all:Entry[]=[]
  let liked=new Set(list('likes'))
  let recent=list('recent')
  let view:View='demo',busy=false
  let selecting=false, checked=new Set<string>()
  const drawer=byId<HTMLDialogElement>('drawer')
  const picker=input('files'), search=input('find')
  picker.accept+=',.lrc'
  const folder=document.createElement('input')
  folder.type='file';folder.multiple=true;folder.setAttribute('webkitdirectory','')
  folder.hidden=true;folder.id='folderFiles';document.body.append(folder)
  const batch=document.createElement('div')
  batch.id='batch';batch.hidden=true
  byId('songs').parentElement!.before(batch)
  const manager=new Playlists(()=>all,changed=>{
    if (changed) {
      liked=new Set(list('likes'))
      publishCatalog()
      window.dispatchEvent(new Event('reprise-settings'))
    }
    navigation.rebuild()
    if(view==='playlist' && !manager.shown)view='local'
    render()
  },()=>[...liked],()=>show('playlist'))
  const navigation=playlistNav(manager,pictures,
    list=>{for(const id of list.ids){const e=lookup.get(id);if(e)return e}},
    (img,e,large)=>pictures.bind(img,e,albums.of(e),large))
  function publishCatalog() {
    if(!android)return
    const songs=all.filter(playable).map(e=>({
      id:ref(e),title:e.name.slice(0,120),artist:e.artist?.slice(0,100)??'未知歌手',
      group:e.demo?'demo':'local',liked:liked.has(ref(e))
    }))
    sendHost('catalog:'+JSON.stringify(songs))
  }
  function remap() {
    all=[...demos,...catalog.all]
    albums=indexAlbums(all)
    pictures.reset()
    lookup=new Map()
    for (const entry of all) {lookup.set(entry.id,entry);lookup.set(ref(entry),entry)}
    navigation.rebuild()
    const id=(key:string)=>lookup.has(key)?ref(lookup.get(key)!):key
    recent=[...new Set(recent.map(id))]
    liked=new Set([...liked].map(id))
    save('likes',[...liked]);save('recent',recent)
    publishCatalog()
  }
  function resolve(ids:string[]) {
    return ids.map(k=>lookup.get(k)).filter((e):e is Entry=>!!e)
  }
  const available=()=>new Set(all.filter(playable).map(ref))
  function state() {
    try {
      const saved=JSON.parse(localStorage.getItem('reprise.session')??'{}')
      return saved??{}
    } catch {return {}}
  }
  // A detached drive may be missing for several launches. Never let the
  // paused fallback track overwrite its queue, remaining jumps or cursor.
  let waitingFor:string|undefined
  // The cursor can move several times before the decoder finishes. Only
  // commit the resulting queue together with the song that actually loaded.
  let navigating:{entry:Entry;previous:ReturnType<PlayOrder['snapshot']>}|undefined
  function snapshot() {
    const e=current()
    if (!started || navigating || waitingFor || !e || !order.ids.length || window.parent!==window) return
    try {localStorage.setItem('reprise.session',JSON.stringify({...order.snapshot(),song:ref(e),...context()}))}catch{}
  }
  function cover(entry:Entry) {
    return pictures.peek(entry)??pictures.jacket(entry.demo??'placeholder')
  }
  function openAlbum(entry:Entry) {
    const target=albums.of(entry)
    if(!target)return
    if(drawer.open)drawer.close()
    if(!byId('detail').hidden)button('collapse').click()
    if(view!=='album')origin={view,query:search.value,scroll:main.scrollTop,table:table.scrollTop,song:ref(entry)}
    album=target
    show('album')
    back.focus({preventScroll:true})
  }
  function backToList() {
    if(view!=='album'||!origin)return false
    const previous=origin
    view=previous.view==='playlist'&&!manager.shown?'local':previous.view
    origin=album=undefined
    search.value=previous.query
    selecting=false;checked.clear()
    render()
    main.scrollTop=previous.scroll
    table.scrollTop=previous.table
    const row=[...byId('songs').children].find(e=>(e as HTMLElement).dataset.id===previous.song)
    row?.querySelector<HTMLButtonElement>('.albumLink')?.focus({preventScroll:true})
    return true
  }
  back.onclick=backToList
  function albumLink(entry:Entry,compact:boolean) {
    const btn=document.createElement('button')
    btn.className='albumLink'
    const target=albums.of(entry)
    const img=new Image()
    pictures.bind(img,entry,target)
    btn.append(img)
    if(!compact && selecting) {
      btn.tabIndex=-1
      btn.setAttribute('aria-hidden','true')
    } else {
      btn.title='查看专辑 · '+(target?.title??entry.name)
      btn.setAttribute('aria-label',btn.title)
      btn.onclick=e=>{e.stopPropagation();openAlbum(entry)}
    }
    return btn
  }
  function toggleLike(e:Entry) {
    const id=ref(e)
    if (liked.has(id)) liked.delete(id)
    else liked.add(id)
    save('likes',[...liked]);publishCatalog();render()
  }
  function entries() {
    const songs=view==='album'?album?.tracks??[]:view==='local'?catalog.all:view==='demo'?demos:view==='playlist'?resolve(manager.shown?.ids??[]):
      resolve(view==='liked'?[...liked].reverse():recent)
    const query=search.value.trim().toLowerCase()
    return query ? songs.filter(e=>[e.name,e.artist,e.album,e.filename,e.path].join(' ').toLowerCase().includes(query)):songs
  }
  let loadTicket=0
  async function navigate(entry:Entry,play:boolean,previous:ReturnType<PlayOrder['snapshot']>) {
    const ticket=++loadTicket
    const original=navigating?.previous??previous
    navigating={entry,previous:original}
    const ok=await load(entry,play)
    if(ticket!==loadTicket)return
    navigating=undefined
    if(!ok) order.restore(original)
    else waitingFor=undefined
    snapshot();paintPlayback()
  }
  function choose(entry:Entry,collection?:Entry[]) {
    if (entry.missing) {message('歌曲暂时离线，连接原目录后刷新曲库。');return}
    if(externalOnly(entry)){
      message(new InvalidNcm().message)
      return
    }
    if (drawer.open) drawer.close()
    const previous=navigating?.previous??order.snapshot(),last=current()
    if (last && ref(last)!==ref(entry))order.remember(ref(last))
    if(collection)order.set(collection.filter(e=>!externalOnly(e)).map(ref))
    else {order.pending=[];order.future=[]}
    void navigate(entry,true,previous)
  }
  function nextUp(items:Entry[]) {
    const playing=current()
    const next=items.filter(t=>playable(t)&&(!playing||ref(t)!==ref(playing))).map(ref)
    if(!next.length) {message('请选择其他可用歌曲。');return}
    order.putNext(playing?ref(playing):'',next)
    snapshot();render()
    message('已加入下一首。列表或随机播放会自动接续，单曲循环时点下一首切换。')
  }
  function removeFiles(files:Entry[]) {
    const active=current()
    for(const entry of files) {
      if (entry.demo) continue
      if (!entry.root) forget(entry)
      catalog.hide(entry)
      order.ids=order.ids.filter(id=>id!==ref(entry))
    }
    remap()
    if(!order.ids.length) order.set((catalog.all.some(playable)?catalog.all:demos).filter(e=>!externalOnly(e)).map(ref))
    const removed=(entry?:Entry)=>entry && files.some(e=>ref(e)===ref(entry))
    if(navigating) {
      navigating.previous.ids=navigating.previous.ids.filter(id=>!files.some(e=>ref(e)===id))
    }
    if(removed(navigating?.entry) || (!navigating && removed(active))) {
      void navigate(resolve(order.ids).find(playable)??demos[0],false,order.snapshot())
    }
    render();message('已移出本地音乐，原文件和循环方案已保留。')
  }
  function options(entry:Entry,compact:boolean) {
    const {close,body}=sheet('songMenu',entry.name)
    body.append(action('下一首播放','next',()=>{close();nextUp([entry])},'nextUp'),
      action('加入歌单','plus',()=>{close();manager.add([entry])},'addToList'),
      action(liked.has(ref(entry))?'取消喜欢':'喜欢歌曲','select',()=>{close();toggleLike(entry)}))
    if(compact || view==='playlist') {
      const ordered=compact?order.ids:manager.shown!.ids
      const i=ordered.indexOf(ref(entry))
      for(const d of [-1,1]) {
        const step=action(d===-1?'上移':'下移',d===-1?'up':'down',()=>{
          close()
          const changed=move(ordered,i,i+d)
          if(compact) {order.ids=changed;order.pending=[];snapshot();drawQueue()}
          else manager.order(changed)
        })
        step.disabled=i+d<0||i+d>=ordered.length;body.append(step)
      }
      if (!compact || current()!==entry) body.append(action(compact?'从队列移除':'从歌单移除','trash',()=>{
        close()
        if(compact) {order.ids=ordered.filter(id=>id!==ref(entry));snapshot();render()}
        else manager.remove([ref(entry)])
      }))
    } else if(view==='local') {
      body.append(action('从音乐库移除','trash',()=>{close();removeFiles([entry])},'removeLocal'))
    }
  }
  function line(entry:Entry,index:number,collection:Entry[],compact=false) {
    const active=current() && ref(entry)===ref(current()!)
    const row=document.createElement('li')
    row.dataset.id=ref(entry)
    row.className=(compact?'queueRow':'song')+(active?' current':'')+(entry.missing?' offline':'')
    const ordered=compact || (view==='playlist'&&!search.value&&!selecting)
    const orderCell=document.createElement('span')
    orderCell.className='order'
    const number=String(index+1).padStart(2,'0')
    paintNumber(orderCell,number,!!active)
    const pick=document.createElement('button')
    pick.className=compact?'item':'songButton'
    pick.title=entry.filename??entry.name
    const info=document.createElement('span')
    info.className=compact?'songText':'trackData'
    const song=document.createElement('span')
    if(entry.kind==='NCM'){
      if(externalOnly(entry))row.classList.add('external')
      const badge=document.createElement('em')
      badge.className='formatTag'
      badge.textContent='NCM'
      badge.title=entry.codec?'NCM · '+entry.codec:'格式暂不支持'
      song.append(badge)
    }
    song.append((entry.missing?'[离线] ':'')+entry.name)
    const subtitle=document.createElement('small')
    subtitle.textContent=entry.artist||'未知歌手'
    info.append(song,subtitle)
    pick.append(info)
    const titleCell=document.createElement('div')
    titleCell.className='titleCell'
    titleCell.append(albumLink(entry,compact),pick)
    row.onclick=()=>{
      if(!compact && selecting) {
        const id=ref(entry)
        if (checked.has(id))checked.delete(id);else checked.add(id)
        render();return
      }
      choose(entry,compact?undefined:collection)
    }
    if(ordered){
      const grip=action('拖动排序','grip',()=>{},'',true)
      grip.classList.add('grip')
      row.append(grip)
    } else if(selecting) {
      const box=document.createElement('input')
      box.type='checkbox';box.checked=checked.has(ref(entry));box.setAttribute('aria-label','选择 '+entry.name)
      row.append(box)
    } else row.append(orderCell)
    row.append(titleCell)
    const more=action('更多 · '+entry.name,'more',()=>options(entry,compact),'',true)
    more.classList.add('rowMore')
    if (compact) {row.append(more);return row}
    for (const [key,value] of [['pcArtist',entry.artist||'未知歌手'],['pcAlbum',entry.album||'未知专辑'],
        ['pcTime',entry.seconds?time(entry.seconds):'–']]) {
      const label=document.createElement('span')
      label.className=key;label.title=value
      if(key==='pcAlbum' && !selecting && view!=='album' && entry.album && entry.album!=='未知专辑') {
        const link=document.createElement('button')
        link.textContent=value
        link.onclick=e=>{e.stopPropagation();openAlbum(entry)}
        label.append(link)
      }else label.textContent=value
      row.append(label)
    }
    const like=document.createElement('button')
    const on=liked.has(ref(entry))
    like.className='icon likeRow'+(on?' isLiked':'')
    like.title=on?'取消喜欢':'喜欢'
    like.setAttribute('aria-label',like.title+' '+entry.name)
    like.append(icon('heart'))
    like.onclick=e=>{e.stopPropagation();toggleLike(entry)}
    row.append(like,more)
    return row
  }
  function batchBar() {
    batch.hidden=!selecting
    if (!selecting)return
    const selected=()=>resolve([...checked])
    const take=()=>{const result=selected();selecting=false;checked.clear();render();return result}
    const full=entries().every(e=>checked.has(ref(e)))
    const all=action(full?'取消全选':'全选','select',()=>{
      for(const e of entries())if(full)checked.delete(ref(e));else checked.add(ref(e))
      render()
    })
    const into=action('加入歌单 · '+checked.size,'plus',()=>manager.add(take()),'batchPlaylist')
    const next=action('下一首播放','next',()=>nextUp(take()),'batchNext')
    const drop=action(view==='local'?'移出曲库':'移出歌单','trash',()=>{
      confirmAction('移除所选项目','只修改列表，保留原文件。',()=>{
        if(view==='local')removeFiles(take())
        else manager.remove(take().map(ref))
      })
    })
    into.disabled=next.disabled=drop.disabled=!checked.size
    drop.hidden=view!=='local'&&view!=='playlist'
    const favorite=action('喜欢','select',()=>{for(const e of take())liked.add(ref(e));save('likes',[...liked]);publishCatalog();render()})
    favorite.disabled=!checked.size
    const finish=action('完成','forward',take)
    batch.replaceChildren(all,into,next,favorite,drop,finish)
  }
  function paintNumber(cell:Element,number:string,active:boolean) {
    if(!active){cell.textContent=number;return}
    const n=document.createElement('span')
    n.textContent=number
    cell.replaceChildren(n,icon('now'))
  }
  function paintPlayback() {
    // Preserve the live song buttons, focus, thumbnails and scroll containers.
    // A load can finish long after the listener has scrolled somewhere else.
    const active=current(),id=active && ref(active)
    for(const container of [byId('songs'),...(drawer.open?[byId('tracks')]:[])]) {
      const before=container.querySelector<HTMLElement>('.current')
      const after=id?[...container.children].find(el=>(el as HTMLElement).dataset.id===id):undefined
      if(before===after)continue
      for(const row of [before,after]){
        if(!row)continue
        row.classList.toggle('current',row===after)
        const cell=row.querySelector('.order')
        if(cell)paintNumber(cell,cell.textContent??'',row===after)
      }
    }
    refreshDock(active)
  }
  function refreshDock(active?:Entry) {
    const on=active && liked.has(ref(active))
    button('like').classList.toggle('isLiked',!!on)
    button('like').setAttribute('aria-pressed',String(!!on))
    button('like').title=on?'取消喜欢':'喜欢当前歌曲'
    byId('total').textContent=String(resolve(order.ids).length)
  }
  function render() {
    const scroll=main.scrollTop,inner=table.scrollTop
    document.querySelectorAll<HTMLButtonElement>('[data-view]').forEach(btn=>{
      btn.classList.toggle('active',btn.dataset.view===view)
      btn.setAttribute('aria-pressed',String(btn.dataset.view===view))
    })
    const active=current()
    const rows=entries()
    const detail=view==='album'?album:undefined
    byId('library').classList.toggle('albumView',!!detail)
    back.hidden=!detail
    search.placeholder=detail?'搜索这张专辑':'搜索音乐、歌手、专辑'
    const credit=byId('albumCredit')
    credit.hidden=!detail
    credit.title=credit.textContent=detail?.artist??''
    const heading=byId('heading')
    heading.title=heading.textContent=(view==='album'?detail?.title:view==='playlist'?manager.shown?.name:names[view])||'我的歌单'
    const total=rows.every(e=>e.seconds)?rows.reduce((s,e)=>s+e.seconds!,0):0
    const offline=rows.filter(e=>e.missing).length
    const external=rows.filter(e=>!e.missing&&externalOnly(e)).length
    const year=detail?.year?detail.year+' 年 · ':''
    byId('summary').textContent=year+rows.length+(detail?' 首本地歌曲':' 首歌曲')+(total?' · '+time(total):'')+
      (offline?' · '+offline+' 首离线':'')+(external?' · '+external+' 首格式不支持':'')
    navigation.update(view==='playlist',detail?.tracks[0]??rows[0]??demos[0])
    button('playAll').disabled=!rows.some(playable)
    pictures.release(byId('songs'))
    byId('songs').replaceChildren(...rows.map((entry,i)=>line(entry,i,rows)))
    byId('songs').classList.toggle('selecting',selecting)
    const empty=byId('empty')
    empty.hidden=!!rows.length
    empty.querySelector('p')!.textContent=search.value?'没有找到匹配的歌曲':
      view==='liked'?'点按歌曲旁的爱心，把喜欢的音乐收藏到这里。':
      view==='recent'?'播放过的歌曲将出现在这里。':
      view==='playlist'?'请从本地音乐或试听集中将歌曲加入此歌单。':'从设备上选择歌曲或文件夹。'
    button('emptyAdd').hidden=view!=='local'||!!search.value
    addFolder.hidden=view!=='local' || !!search.value
    refreshDock(active)
    if (drawer.open)drawQueue()
    batchBar()
    if(scroll)main.scrollTop=scroll
    if(inner)table.scrollTop=inner
  }
  function drawQueue() {
    pictures.release(byId('tracks'))
    const rows=resolve(order.ids)
    byId('tracks').replaceChildren(...rows.map((e,i)=>line(e,i,rows,true)))
  }
  function show(viewName:View) {
    search.value='';selecting=false;checked.clear();view=viewName
    if(view!=='album')origin=album=undefined
    main.scrollTop=table.scrollTop=0
    render()
  }
  async function add(items:Entry[],kind:'add'|'native'|'folder',refresh=false) {
    if (busy) {message('曲库正在更新，稍后再试。');return}
    if (!items.length && kind!=='native') {message('没有找到支持的音乐文件。');return}
    busy=true
    const label=byId('libraryState')
    label.hidden=false
    label.textContent='读取曲库…'
    const progress=(n:number,total:number)=>{label.textContent='正在检查 '+n+' / '+total}
    try {
      const result=kind==='native'?await catalog.refresh(false,progress):await catalog.index(items,kind,false,progress)
      remap()
      if(kind==='native'||kind==='folder')message(catalog.status)
      const keep=current()&&lookup.get(ref(current()!))
      if(keep&&playable(keep)) {
        const prior=current()!
        Object.assign(prior,keep)
        window.dispatchEvent(new Event('reprise-reconnect'))
      }
      show('local')
      const returned=waitingFor?lookup.get(waitingFor):undefined
      if (returned && playable(returned) && !isPlaying() && !navigating) {
        const saved=state(),ticket=++loadTicket
        if (await load(returned,false) && ticket===loadTicket) {
          order.restore(saved)
          restore(saved)
          waitingFor=undefined
          snapshot();render()
          message('已重连上次的歌曲，保留了队列和播放位置。')
        }
      } else if (!refresh && result.selected.length) {
        const previous=order.snapshot()
        order.set(catalog.all.filter(e=>!externalOnly(e)).map(ref))
        await navigate(result.selected[0],isPlaying(),previous)
      } else if (refresh && !current() && result.selected.length) {
        order.set(catalog.all.filter(e=>!externalOnly(e)).map(ref))
        await navigate(result.selected[0],false,order.snapshot())
      }
    } catch(err) {message((err as Error).message)}
    finally {busy=false;label.hidden=true}
  }
  const label=document.createElement('span')
  label.id='libraryState';label.hidden=true;label.setAttribute('role','status')
  document.body.append(label)
  function rememberPlayed(e:Entry) {
    waitingFor=undefined
    const key=ref(e)
    if(recent[0]!==key){
      recent=[key,...recent.filter(id=>id!==key)].slice(0,100)
      save('recent',recent)
      // Apply the new order when revisiting Recent, without moving a row under the pointer.
    }
  }
  function updated() {
    if(!navigating)paintPlayback()
  }
  function step(amount:number,random=context().mode==='shuffle') {
    const before=navigating?.previous??order.snapshot(),e=current()
    const from=navigating?.entry??e
    const key=order.route(from?ref(from):'',amount,random,available(),Math.random,e?ref(e):'')
    const next=key?lookup.get(key):undefined
    if (next)void navigate(next,true,before)
    else message('队列内没有已连接的歌曲。')
  }
  const browse=()=>pickFiles(picker)
  const chooseFolder=()=>{if(hosted)sendHost('folder');else folder.click()}
  button('emptyAdd').onclick=button('open').onclick=browse
  const addFolder=action('添加文件夹','folder',chooseFolder,'addFolder')
  byId('emptyAdd').after(addFolder)
  picker.onchange=()=>{void add(portableEntries(Array.from(picker.files??[])),'add');picker.value=''}
  folder.onchange=()=>{void add(portableEntries(Array.from(folder.files??[])),'folder');folder.value=''}
  watchImports(items=>void add(registered(items),'add'))
  onHost(cmd=>{
    if(cmd==='folderReady')void add([],'native',true)
    if(cmd.startsWith('car:')) {
      const song=lookup.get(cmd.slice(4))
      if(song) choose(song,all.filter(e=>!!e.demo===!!song.demo&&playable(e)))
    }
  })
  libraryTools({addFiles:browse,folder:chooseFolder,refresh:()=>hosted?add([],'native',true):chooseFolder(),
    lists:()=>manager.choose(),transfer:()=>manager.transfer(),select:()=>{
      if(!byId('detail').hidden)button('collapse').click()
      selecting=true;render()
    },exportM3u:()=>manager.exportVisible(byId('heading').textContent??'歌曲',entries()),
    importM3u:()=>manager.readM3u(),current,status:()=>catalog.status})
  const setup=(id:string,compact:boolean)=>{
    new Sortable(byId(id),{handle:'.grip',animation:140,ghostClass:'dragging',forceFallback:true,
      onEnd(e){
        if(e.oldIndex===undefined || e.newIndex===undefined)return
        const ids=Array.from(byId(id).children).map(el=>(el as HTMLElement).dataset.id!)
        if(compact){order.ids=ids;order.pending=[];snapshot();drawQueue()}
        else if(view==='playlist'&&!search.value) manager.order(ids)
      }})
  }
  setup('tracks',true);setup('songs',false)
  search.oninput=render
  document.querySelectorAll<HTMLButtonElement>('[data-view]').forEach(btn=>{
    btn.onclick=()=>show(btn.dataset.view as View)
  })
  button('like').onclick=()=>{const e=current();if (e)toggleLike(e)}
  button('queue').onclick=()=>{drawQueue();drawer.showModal()}
  drawer.addEventListener('close',()=>pictures.release(byId('tracks')))
  button('close').onclick=()=>drawer.close()
  drawer.onclick=e=>{
    const rect=drawer.getBoundingClientRect()
    if (e.target===drawer && (e.clientX<rect.left || e.clientY<rect.top)) drawer.close()
  }
  button('playAll').onclick=()=>{
    const rows=entries().filter(playable)
    if(rows.length) { enableList();choose(rows[0],rows) }
  }
  const drop=byId('drop')
  window.ondragover=e=>{e.preventDefault();if(e.dataTransfer?.types.includes('Files'))drop.hidden=false}
  window.ondragleave=e=>{if(!e.relatedTarget) drop.hidden=true}
  window.ondrop=e=>{
    e.preventDefault();drop.hidden=true
    if(!document.querySelector('dialog[open]')) void add(portableEntries(Array.from(e.dataTransfer?.files??[])),'add')
  }
  let started=false
  async function start() {
    const last=state()
    await catalog.restore()
    if(hosted){
      const bar=byId('libraryState')
      try {await catalog.refresh(false,(i,n)=>{if(n>8){bar.hidden=false;bar.textContent='索引 '+i+' / '+n}})}
      catch { message('存储暂时不可用，已保留歌曲和接点。') }
      finally {bar.hidden=true}
    }
    remap()
    order.restore(last)
    const resume=lookup.get(last.song)
    if (resume?.missing) waitingFor=ref(resume)
    const initial=resume && playable(resume) ? resume : catalog.all.find(playable)??demos[0]
    if(!order.ids.includes(ref(initial)))order.set((initial.demo?demos:catalog.all).filter(e=>!externalOnly(e)).map(ref))
    show(!waitingFor && initial.demo?'demo':'local')
    const ticket=loadTicket
    if(await load(initial,false)) {
      if(resume===initial && ticket===loadTicket) restore(last)
    } else if(ticket===loadTicket && !current()) {
      order.set(demos.map(ref));show('demo');await load(demos[0],false)
    }
    started=true
    snapshot()
    if(hosted) sendHost('ready')
  }
  setInterval(()=>{if(started && isPlaying())snapshot()},5000)
  document.addEventListener('visibilitychange',()=>{if(started)snapshot()})
  window.addEventListener('pagehide',()=>{if(started)snapshot()})
  return {step,start,rememberPlayed,updated,cover,snapshot,backToList}
}
