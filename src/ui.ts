import {
  createElement, Infinity as InfinityIcon, ListMusic, FolderPlus, Repeat1, ChevronDown,
  SkipBack, SkipForward, RotateCcw, RotateCw, Play, Pause, Volume1, Volume2, VolumeX, ScanLine,
  Repeat, Headphones, LocateFixed, Plus, Minus, SlidersHorizontal, HardDrive, Undo2, X,
  FileMusic, Check, AudioLines, CircleStop, ListEnd, Clock3, Heart, Disc3,
  Search, Library, ChevronUp, Folder, Shuffle, ListRestart, FolderOpen, ArrowLeft, Scissors
} from 'lucide'

const icons = {
  trim: Scissors, infinity: InfinityIcon, list: ListMusic, add: FolderPlus, repeat: Repeat1, down: ChevronDown,
  prev:SkipBack, next:SkipForward, back:RotateCcw, forward:RotateCw, play:Play, pause:Pause,
  volume:Volume2, quiet:Volume1, mute:VolumeX, scan:ScanLine, loop:Repeat, phones:Headphones, pin:LocateFixed,
  plus:Plus, minus:Minus, fade:SlidersHorizontal, disk:HardDrive, undo:Undo2, close:X,
  file:FileMusic, check:Check, now:AudioLines, stop:CircleStop, end:ListEnd,
  history:Clock3,heart:Heart,disc:Disc3,search:Search,library:Library,up:ChevronUp,
  folder:Folder,shuffle:Shuffle,nextList:ListRestart,openFolder:FolderOpen,return:ArrowLeft
}
export function icon(name:keyof typeof icons) {
  return createElement(icons[name],{'aria-hidden':'true'})
}
export function replaceIcon(el:HTMLElement,name:keyof typeof icons) {
  if ((el.id==='play' || el.id==='editPlay') && (name==='play'||name==='pause')) {
    // Keep both glyphs mounted so an interrupted transition reverses smoothly.
    if (!el.querySelector('.transportGlyph')) {
      const pair=document.createElement('span')
      pair.className='transportGlyph'
      pair.setAttribute('aria-hidden','true')
      pair.append(icon('play'),icon('pause'))
      el.querySelector('svg')?.replaceWith(pair)
    }
    el.classList.toggle('showPause',name==='pause')
    if (el.id==='editPlay') el.setAttribute('aria-label',name==='pause'?'暂停':'播放')
    return
  }
  el.querySelector('svg')?.replaceWith(icon(name))
}
export function mountIcons() {
  document.querySelectorAll<HTMLElement>('[data-i]').forEach(el=>{
    el.replaceWith(icon(el.dataset.i as keyof typeof icons))
  })
}

export const byId = <E extends HTMLElement=HTMLElement>(id:string) => document.getElementById(id) as E
export const button = (id:string) => byId<HTMLButtonElement>(id)
export const input = (id:string) => byId<HTMLInputElement>(id)
export const select = (id:string) => byId<HTMLSelectElement>(id)
export function time(sec:number, precise=false) {
  const ms=precise ? Math.round(sec*1000) : Math.floor(sec)*1000
  return String(Math.floor(ms/60000)).padStart(2,'0')+':'+
    String(Math.floor(ms/1000)%60).padStart(2,'0')+(precise ? '.'+String(ms%1000).padStart(3,'0') : '')
}
export function parseTime(text:string) {
  const m=/^(?:(\d+):)?(\d+(?:\.\d+)?)$/.exec(text.trim().replace('：',':').replace(',','.'))
  if (!m || (m[1] && Number(m[2])>=60)) return NaN
  return Number(m[1] ?? 0)*60+Number(m[2])
}
export function fillRange(el:HTMLInputElement) {
  const lo=Number(el.min||0), hi=Number(el.max||100)
  el.style.setProperty('--level',100*(el.valueAsNumber-lo)/Math.max(1,hi-lo)+'%')
}
let alertTimer:number
export function message(text:string) {
  const m=byId('message')??document.createElement('div')
  m.id='message'
  m.setAttribute('role','alert')
  const host = [...document.querySelectorAll('dialog[open]')].at(-1) ?? document.body
  if (host!==m.parentElement) host.append(m)
  m.textContent=text
  m.hidden=false
  clearTimeout(alertTimer)
  alertTimer=window.setTimeout(()=>{m.hidden=true},3600)
}
