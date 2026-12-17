import {action,description,sheet,type Glyph} from './dialogs.ts'
import {button,byId} from './ui.ts'
import {android,windows,sendHost} from './native.ts'
import type {Entry} from './loader.ts'

export type LibraryTools={
  addFiles:()=>void; folder:()=>void;refresh:()=>void;lists:()=>void;transfer:()=>void
  select:()=>void; exportM3u:()=>void;importM3u:()=>void;status:()=>string;current:()=>Entry|undefined
}
export function libraryTools(actions:LibraryTools) {
  const publicClick=(id:string)=>()=>button(id).click()
  function show() {
    const {close,body}=sheet('libraryTools','音乐工具')
    const group=(title:string,entries:[string,Glyph,()=>void,string][])=>{
      const h=document.createElement('h3');h.textContent=title
      const pane=document.createElement('div');pane.className='actionsGrid'
      for (const [text,glyph,run,id] of entries) pane.append(action(text,glyph,()=>{close();return run()},id))
      body.append(h,pane)
    }
    const current=actions.current()
    group(current?'正在播放 · '+current.name:'播放',[
      ['歌词与偏移','lyrics',()=>window.dispatchEvent(new Event('reprise-lyrics')),'showLyrics'],
      ['音效与输出','eq',()=>window.dispatchEvent(new Event('reprise-eq')),'showEffects'],
      ['定时关闭','controls',publicClick('timer'),'showTimer'],
      ['外观与节电','settings',publicClick('appearance'),'appearanceLink']
    ])
    group('音乐库',[
      ['添加歌曲','add',actions.addFiles,'chooseSongs'],['添加文件夹','folder',actions.folder,'chooseFolder'],
      ['刷新曲库','refresh',actions.refresh,'scanLibrary'],['批量操作','select',actions.select,'selectMany'],
      ['我的歌单','next',actions.lists,'myPlaylists'],['听歌统计','controls',publicClick('stats'),'showStats']
    ])
    description(body,actions.status()).className='fine'
    group('导入与导出',[
      ['迁移到另一台设备','transfer',actions.transfer,'transferLibrary'],
      ['导入 M3U8','upload',actions.importM3u,'importM3u'],
      ['导出当前列表','download',actions.exportM3u,'exportM3u']
    ])
    if(windows) group('Windows',[
      ['收进托盘','down',()=>sendHost('tray'),'tray'],
      ['开关桌面歌词','lyrics',()=>sendHost('toggleLyrics'),'desktopLyrics']
    ])
    if(android) group('Android',[
      ['后台与音频','headphones',publicClick('audio'),'audioLink'],
      ['系统输出设置','settings',()=>sendHost('output'),'routeLink']
    ])
  }
  const more=action('音乐工具','more',show,'moreTools',true)
  more.classList.add('panelButton')
  document.querySelector('.quick')!.append(more)
  const focus=action('更多播放工具','more',show,'moreNow',true)
  byId('detail').append(focus)
  const link=action('我的歌单','next',actions.lists,'navLists')
  const nav=document.querySelector('aside nav')!
  nav.append(link)
  const mobile=action('歌单','next',actions.lists,'mobileLists')
  mobile.replaceChildren('歌单')
  document.querySelector('.tabs')!.append(mobile)
}
