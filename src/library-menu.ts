import {sidebars} from './sidebars.ts'
import {action,description,type Glyph} from './dialogs.ts'
import {button,byId,replaceIcon,icon,time} from './ui.ts'
import {android,windows,sendHost} from './native.ts'
import type {Entry} from './loader.ts'
import {durationText} from './listening.ts'

declare const REPRISE_VERSION:string
export type SongSummary={ms:number;returns:number;days:number;last?:string;partial:boolean}
export type LibraryTools={
  album:()=>import('./albums.ts').Album|undefined;viewAlbum:()=>void;assignAlbum:()=>void
  scan?:()=>void;addFiles:()=>void; folder:()=>void;refresh:()=>void;lists:()=>void;transfer:()=>void
  select:()=>void; exportM3u:()=>void;importM3u:()=>void;status:()=>string;current:()=>Entry|undefined
  view:()=>string;addSongs:()=>void;removeSongs:()=>void;addCurrent:()=>void;history:()=>Promise<SongSummary>
}
type Item=[string,Glyph,()=>void,string]
export function libraryTools(actions:LibraryTools) {
  const publicClick=(id:string)=>()=>button(id).click()
  const sound=()=>window.dispatchEvent(new Event('reprise-eq'))
  function mainMenu() {
    const body=byId('mainMenu')
    function section(title:string) {
      const h=document.createElement('h3')
      h.textContent=title
      const group=document.createElement('div')
      group.className='mainGroup'
      body.append(h,group)
      return group
    }
    function existing(group:HTMLElement,id:string,label:string) {
      const btn=button(id)
      btn.className=''
      btn.replaceChildren(btn.querySelector('svg')!,label)
      group.append(btn)
    }
    function list(group:HTMLElement,...items:Item[]) {
      for(const [text,glyph,run,id] of items)group.append(action(text,glyph,run,id))
    }
    const quick=byId('globalActions')
    existing(quick,'open',android?'扫描本机':'添加音乐')
    existing(quick,'stats','听歌统计')
    existing(quick,'appearance','外观与节电')
    const playback=section('播放')
    list(playback,['音效与输出','eq',sound,'showEffects'],['定时关闭','controls',publicClick('timer'),'showTimer'])
    if(windows)list(playback,['开关桌面歌词','lyrics',()=>sendHost('toggleLyrics'),'desktopLyrics'],
      ['收进托盘','down',()=>sendHost('tray'),'tray'])
    if(android) {
      existing(playback,'audio','后台与音频')
      list(playback,['系统输出设置','settings',()=>sendHost('output'),'routeLink'])
    }
    const library=section('音乐管理')
    list(library,['我的歌单','next',actions.lists,'myPlaylists'],['添加文件夹','folder',actions.folder,'folderMenu'],
      ['本地迁移','transfer',actions.transfer,'transferLibrary'],
      ['导入 M3U8','upload',actions.importM3u,'importM3u'])
    description(body,'余韵  ·  '+REPRISE_VERSION).className='versionLabel'
  }
  // Stats and the Android audio panel register their triggers during boot.
  queueMicrotask(mainMenu)
  let last='',lastArt:string|null=null
  function show(detail=false) {
    const current=actions.current(),view=actions.view()
    const title=detail?'歌曲信息':byId('heading').textContent||'当前列表'
    const body=byId('railContent')
    const album=detail?actions.album():undefined
    const src=detail?null:byId('miniArt').getAttribute('src')
    const key=JSON.stringify([detail,view,title,album?.id,current?.id,current?.name,current?.artist,byId('spec').textContent,
      byId('currentLine').hidden,actions.status(),byId('summary').textContent])
    if(body.childElementCount && key===last && src===lastArt)return
    lastArt=src
    last=key
    body.replaceChildren()
    byId('railTitle').textContent=title
    byId('railTitle').title=title
    function subtitle(label:string) {
      const header=document.createElement('h3')
      header.textContent=label
      body.append(header)
    }
    const group=(entries:Item[])=>{
      const pane=document.createElement('div');pane.className='actionsGrid'
      for(const [text,glyph,run,id] of entries)pane.append(action(text,glyph,()=>{close();return run()},id))
      body.append(pane)
      return pane
    }
    if(detail && current) {
      const title=document.createElement('h3')
      title.textContent=current.name;title.id='songInfoTitle'
      body.append(title)
      description(body,current.artist||'未知歌手')
      if(album) {
        const link=action('专辑 · '+album.title,'lyrics',()=>{close();actions.viewAlbum()},'viewAlbum')
        link.title=album.title
        body.append(link)
        description(body,[album.artist,album.year,album.tracks.length+' 首'].filter(Boolean).join(' · ')).className='fine'
      }
      description(body,[byId('spec').textContent,time(current.seconds??0)].filter(Boolean).join(' · ')).id='songFormat'
      const card=document.createElement('div')
      card.id='songHistory';card.setAttribute('role','status')
      card.textContent='正在读取本机收听记录…'
      body.append(card)
      void actions.history().then(({ms,returns,days,last,partial})=>{
        if(!card.isConnected)return
        card.replaceChildren()
        for(const [key,value] of [['累计收听',durationText(ms)],['听歌天数',days+' 天'],['循环回跳',returns+' 次']]) {
          const item=document.createElement('span'),amount=document.createElement('strong')
          amount.textContent=value
          item.append(key,amount);card.append(item)
        }
        if(last||partial)description(card,[last?'最近收听 '+last:'',partial?'仅显示可读取的记录':''].filter(Boolean).join(' · '))
      }).catch(()=>{card.textContent='暂时无法读取本机记录。'})
      const commands:Item[]=[
        ['加入歌单','next',actions.addCurrent,'addPlaying'],
        ['指定专辑','lyrics',actions.assignAlbum,'assignAlbum'],
        ['自定义循环','controls',publicClick('customize'),'editPlaying'],
        ['音效与输出','eq',sound,'songEffects'],
        ['定时关闭','controls',publicClick('timer'),'songTimer']
      ]
      if(!byId('currentLine').hidden)
        commands.push(['歌词与偏移','lyrics',()=>window.dispatchEvent(new Event('reprise-lyrics')),'showLyrics'])
      group(commands)
      return
    }
    if(view==='local') {
      subtitle('曲库管理')
      const pane=group([['添加歌曲','add',actions.addFiles,'chooseSongs'],['添加文件夹','folder',actions.folder,'chooseFolder'],
        ['刷新曲库','refresh',actions.refresh,'scanLibrary']])
      if(android && actions.scan) {
        const scan=action('扫描本机','select',()=>{close();actions.scan?.()},'scanMusic')
        replaceIcon(scan,'scan')
        pane.prepend(scan)
      }
      description(body,actions.status()).className='fine'
    } else if(view==='playlist') {
      subtitle('歌单管理')
      group([['添加歌曲','plus',actions.addSongs,'addHere'],['移除歌曲','trash',actions.removeSongs,'removeHere'],
        ['编辑封面','edit',publicClick('editPlaylistCover'),'editHere'],['管理歌单','next',actions.lists,'listHere']])
    }
    if(view==='albums') {
      subtitle('浏览专辑')
      description(body,byId('summary').textContent??'')
      group([['添加音乐','add',publicClick('open'),'chooseSongs'],['添加文件夹','folder',actions.folder,'chooseFolder']])
    } else {
      subtitle('列表操作')
      group([['批量操作','select',actions.select,'selectMany'],['导出当前列表','download',actions.exportM3u,'exportM3u']])
    }
    if(current) {
      subtitle('当前歌曲')
      const playing=button('expand')
      const card=document.createElement('button')
      card.id='railPlaying'
      card.title='打开播放详情'
      const image=new Image()
      image.alt=''
      if(src)image.src=src
      const copy=document.createElement('span'),name=document.createElement('strong'),artist=document.createElement('small')
      name.textContent=current.name
      artist.textContent=current.artist||'未知歌手'
      copy.append(name,artist)
      card.append(image,copy)
      card.onclick=()=>{close();playing.click()}
      body.append(card)
    }
  }
  const more=action('当前列表的更多操作','more',()=>{},'moreTools',true)
  more.classList.add('panelButton')
  document.querySelector('.quick')!.append(more)
  const focus=action('歌曲信息与收听记录','more',()=>{},'moreNow',true)
  byId('detail').append(focus)
  let close:()=>void
  queueMicrotask(()=>{close=sidebars(show)})
}
