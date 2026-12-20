import {horizontalDrag} from './horizontal-drag.ts'
import {byId,button} from './ui.ts'

type Side='left'|'right'
const preference='reprise.rails.v1'
export function dismissRail() {
  const shade=button('railShade')
  if(shade.hidden)return false
  shade.click()
  return true
}

// A single copy of every command moves between a persistent panel and
// an overlay. Transient states never write to the wide-window preference.
export function sidebars(render:(detail:boolean)=>void) {
  const left=byId('leftRail'),right=byId('contextRail'),library=byId('library')
  const detail=byId('detail'),shade=button('railShade'),content=byId('railContent')
  const main=document.querySelector('main')!,table=document.querySelector<HTMLElement>('.table')!
  const small=matchMedia('(max-width:745px)'),compact=matchMedia('(max-width:1100px)')
  const prefs={left:true,right:true}
  try {
    const saved=JSON.parse(localStorage.getItem(preference)??'{}')
    for(const side of ['left','right'] as const)prefs[side]=saved[side]!==false
  } catch {}
  let overlay:Side|undefined
  let expanded=false
  let reading={main:0,table:0,left:0,right:0}
  const floating=(side:Side)=>expanded || (side==='left'?small:compact).matches
  const open=(side:Side)=>floating(side)?overlay===side:prefs[side]
  const triggers=()=>({left:button(expanded?'detailLeft':'toggleLeft'),right:button(expanded?'moreNow':'moreTools')})
  const classes=document.body.classList
  function paint(immediate=false) {
    // A breakpoint change or a new parent during detail navigation must
    // not slide a previously pinned rail over the incoming screen.
    if(immediate)classes.add('resetRails')
    const a=open('left'),b=open('right')
    classes.add('railLayout')
    classes.toggle('overlayRails',floating('left'))
    classes.toggle('overlayRight',floating('right'))
    classes.toggle('leftOpen',a)
    classes.toggle('rightOpen',b)
    shade.hidden=!overlay
    main.inert=!!overlay
    detail.inert=!!overlay
    byId('dock').inert=!!overlay
    left.inert=!a||overlay==='right'
    right.inert=!b||overlay==='left'
    triggers().left.setAttribute('aria-expanded',String(a))
    triggers().right.setAttribute('aria-expanded',String(b))
    if(b)render(expanded)
    else if(content.childElementCount) {
      const exit=right.getAnimations().find(a=>a instanceof CSSTransition && a.transitionProperty==='transform')
      if(exit)void exit.finished.then(()=>{if(!open('right'))content.replaceChildren()},()=>{})
      else content.replaceChildren()
    }
    if(immediate) {
      void library.offsetWidth
      classes.remove('resetRails')
    }
  }
  function closeDrawer(restore=true) {
    if(!overlay)return
    const side=overlay
    for(const cancel of pulls)cancel()
    overlay=undefined
    paint()
    if(restore)triggers()[side].focus({preventScroll:true})
  }
  function toggle(side:Side) {
    if(floating(side)) {
      if(overlay===side){closeDrawer();return}
      overlay=side
    } else {
      prefs[side]=!prefs[side]
      try {localStorage.setItem(preference,JSON.stringify(prefs))} catch {}
    }
    paint()
    if(open(side))button(side==='left'?'closeLeft':'closeRight').focus({preventScroll:true})
    else triggers()[side].focus({preventScroll:true})
  }
  for(const id of ['toggleLeft','detailLeft','moreNow','moreTools']) {
    const side=id.startsWith('more')?'right':'left'
    const control=button(id)
    control.setAttribute('aria-controls',side==='left'?left.id:right.id)
    control.onclick=()=>toggle(side)
  }
  button('closeLeft').onclick=()=>toggle('left')
  button('closeRight').onclick=()=>toggle('right')
  shade.onclick=()=>closeDrawer()
  left.addEventListener('click',event=>{
    const b=(event.target as Element).closest('button')
    if(!b||b.id==='closeLeft'||b.id==='navLists')return
    if(overlay==='left')closeDrawer(false)
    if(expanded && b.matches('[data-view],.playlistRow'))button('collapse').click()
  },true)
  function swipe(source:HTMLElement) {
    return horizontalDrag(source,e=>{
      const side=overlay
      if(!side || !(e.target instanceof Element) || e.target.closest('input,textarea,select,.grip,[contenteditable]'))return
      const panel=side==='left'?left:right
      if(source!==panel && source!==shade)return
      const direction=side==='left'?-1:1
      const width=panel.offsetWidth
      const active=()=>overlay===side && !document.querySelector('dialog[open],[role=listbox]:not([hidden])')
      let start:number|undefined
      return {
        direction,distance:Math.min(80,width*.22),active,
        move(dx) {
          if(!active() || reduced.matches || document.documentElement.matches('[data-power=low],[data-motion="0"]'))return
          if(start===undefined) {
            // A pull can catch the final frames of an opening transition.
            const r=panel.getBoundingClientRect()
            start=side==='left'?-r.left:r.right-innerWidth
            classes.add('pullingRail')
          }
          const amount=Math.min(width,Math.max(0,start+direction*dx))
          panel.style.transform='translate3d('+direction*amount+'px,0,0)'
          shade.style.opacity=String(1-amount/width)
        },
        end(_,commit) {
          if(start!==undefined) {
            classes.remove('pullingRail')
            panel.style.removeProperty('transform')
            shade.style.removeProperty('opacity')
          }
          if(commit)closeDrawer()
        }
      }
    })
  }
  const reduced=matchMedia('(prefers-reduced-motion:reduce)')
  const pulls=[left,right,shade].map(swipe)
  function resize(){
    for(const cancel of pulls)cancel()
    overlay=undefined
    paint(true)
  }
  small.addEventListener('change',resize)
  compact.addEventListener('change',resize)
  window.addEventListener('reprise-detail',()=>{
    if(expanded===!detail.hidden)return
    for(const cancel of pulls)cancel()
    expanded=!detail.hidden
    overlay=undefined
    if(expanded) {
      reading={main:main.scrollTop,table:table.scrollTop,left:left.scrollTop,right:right.scrollTop}
      document.body.append(left)
    } else library.prepend(left)
    paint(true)
    if(!expanded) {
      main.scrollTop=reading.main;table.scrollTop=reading.table
      left.scrollTop=reading.left;right.scrollTop=reading.right
    }
  })
  const observer=new MutationObserver(()=>{if(open('right'))render(expanded)})
  observer.observe(byId('currentLine'),{attributes:true,attributeFilter:['hidden']})
  for(const id of ['heading','title','artist','spec','summary','miniArt'])
    observer.observe(byId(id),{childList:true,attributes:true,attributeFilter:['hidden','src']})
  paint(true)
  return ()=>closeDrawer(false)
}
