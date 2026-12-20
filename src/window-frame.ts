import {windows, android, onHost, sendHost} from './native.ts'

// Only the Windows host opts in. Resolve pointer targets on demand so the
// renderer never needs to publish drag regions for a scrolling music library.
if (windows && (window as Window & {repriseFrame?:boolean}).repriseFrame) {
  const html=document.documentElement
  const actions=document.createElement('div')
  actions.id='windowActions'
  actions.setAttribute('role','group')
  actions.setAttribute('aria-label','窗口控制')

  function captionButton(command:string,label:string,shape:string) {
    const b=document.createElement('button')
    b.type='button'
    b.id='win'+command
    b.title=label
    b.setAttribute('aria-label',label)
    b.innerHTML='<svg aria-hidden="true" viewBox="0 0 16 16" stroke="currentColor" fill="none">'+shape+'</svg>'
    b.onclick=()=>sendHost('window:'+command)
    actions.append(b)
    return b
  }
  captionButton('Minimize','最小化到托盘','<path d="M2 8.5h12"/>')
  const max=captionButton('Maximize','最大化',
    '<rect x="2.5" y="2.5" width="11" height="11" rx="1"/>'+
    '<path d="M5.5 5V2.5h8v8H11M2.5 5.5h8v8h-8z"/>')
  captionButton('Close','关闭余韵','<path d="m3 3 10 10M13 3 3 13"/>')
  const drag=document.createElement('div')
  drag.id='detailDrag'
  drag.setAttribute('aria-hidden','true')
  document.getElementById('detail')!.append(drag)
  document.body.append(actions)
  html.dataset.frame='integrated'

  function caption(target:EventTarget|null) {
    if(!(target instanceof Element) || target.closest(
      'button,input,select,textarea,a,label,dialog,nav,.quick,[contenteditable],[role=button],[role=slider]'))return false
    return !!target.closest('aside .brand,.toolbar,#detailDrag,#windowActions') ||
      (html.dataset.theme==='paper' && target.matches('aside'))
  }
  // Leave plain clicks with the WebView so a double-click can maximize it.
  // Start the native move loop only once a primary press becomes a drag.
  let press:{id:number;x:number;y:number}|undefined
  document.addEventListener('pointerdown',e=>{
    if(!e.isPrimary)return
    press=e.button===0 && caption(e.target) ? {id:e.pointerId,x:e.clientX,y:e.clientY} : undefined
  })
  document.addEventListener('pointermove',e=>{
    if(!press || press.id!==e.pointerId)return
    if(!(e.buttons&1)){press=undefined;return}
    if(Math.max(Math.abs(e.clientX-press.x),Math.abs(e.clientY-press.y))<2)return
    press=undefined
    sendHost('window:Drag')
  })
  const reset=(e:PointerEvent)=>{if(press?.id===e.pointerId)press=undefined}
  document.addEventListener('pointercancel',reset)
  document.addEventListener('pointerup',reset)
  window.addEventListener('blur',()=>{press=undefined})
  document.addEventListener('dblclick',e=>{
    if(e.button===0 && caption(e.target))sendHost('window:Maximize')
  })
  document.addEventListener('contextmenu',e=>{
    if(!caption(e.target))return
    e.preventDefault()
    sendHost('window:Menu')
  })
  onHost(command=>{
    if(command!=='window:maximized' && command!=='window:normal')return
    const large=command==='window:maximized'
    max.classList.toggle('restore',large)
    max.title=large?'还原窗口':'最大化'
    max.setAttribute('aria-label',max.title)
  })
  sendHost('window:ready')
}

if(android || document.documentElement.dataset.frame) {
  const html=document.documentElement
  const update=()=>{
    const name=html.dataset.theme
    const view=document.body.classList.contains('expanded')?'detail':'library'
    sendHost('window:palette:'+name+':'+view)
  }
  const palette=new MutationObserver(update)
  palette.observe(html,{attributes:true,attributeFilter:['data-theme']})
  const detail=document.getElementById('detail')!
  palette.observe(detail,{attributes:true,attributeFilter:['hidden']})
  update()
}

// The expanded artwork can scroll away. Keep its title in the native sticky
// toolbar without remeasuring a single row during a fling.
const main=document.querySelector('main')!
const tools=main.querySelector<HTMLElement>('.toolbar')!
const tabs=main.querySelector<HTMLElement>('.tabs')!
const heading=document.getElementById('heading')!
const pinned=document.createElement('b')
pinned.id='pinnedHeading'
pinned.setAttribute('aria-hidden','true')
tools.querySelector('.quick')!.before(pinned)
const summary=document.getElementById('summary')!
function syncTitle() {
  const title=heading.textContent??''
  const info=summary.firstChild?.textContent?.trim()??''
  if(pinned.title!==title)pinned.title=pinned.textContent=title
  if(pinned.dataset.summary!==info)pinned.dataset.summary=info
}
syncTitle()
const titleChanges=new MutationObserver(syncTitle)
titleChanges.observe(heading,{childList:true})
titleChanges.observe(summary,{childList:true})
let headingWatch:IntersectionObserver|undefined
const updateBar=()=>{
  const h=tools.offsetHeight,t=tabs.offsetHeight
  main.style.setProperty('--bar-height',h+'px')
  main.style.setProperty('--tabs-height',t+'px')
  headingWatch?.disconnect()
  headingWatch=new IntersectionObserver(([entry])=>{
    main.classList.toggle('withHeading',!entry.isIntersecting &&
      entry.boundingClientRect.bottom<=h+t+main.getBoundingClientRect().top+1)
  },{root:main,rootMargin:'-'+(h+t)+'px 0px 0px'})
  headingWatch.observe(heading)
}
const sizes=new ResizeObserver(updateBar)
sizes.observe(tools)
sizes.observe(tabs)
for(const area of [main,document.querySelector('aside')!]) {
  area.addEventListener('scroll',()=>area.classList.toggle('hasScroll',area.scrollTop>0),{passive:true})
}
