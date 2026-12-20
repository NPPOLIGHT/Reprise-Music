import {horizontalDrag} from './horizontal-drag.ts'

// Keep the media queries in step with the existing modal layouts.
const narrow='(max-width:745px)'
const drawer='(max-width:700px)'
const compact='(orientation:landscape) and (max-height:530px)'
const interactive='button,a,label,input,select,textarea,summary,canvas,[contenteditable],[role=button],[role=listbox],.grip,#tracks,#scanRows,#lyricLines'

export function markSheet(box:HTMLDialogElement) {
  if(box.id==='custom')box.dataset.sheet='editor'
  else if(box.id==='drawer')box.dataset.sheet=matchMedia(drawer).matches?'bottom':'side'
  else if(box.classList.contains('toolbox'))
    box.dataset.sheet=matchMedia(narrow).matches && !(box.id==='looks' && matchMedia(compact).matches)?'bottom':'center'
}

// Utility sheets are single-use. Native close, focus return and close-event
// handlers stay synchronous with the existing app; only DOM disposal waits.
export function removeSheet(box:HTMLDialogElement) {
  if(box.open)return
  const out=box.getAnimations().find(a=>
    (a instanceof CSSTransition && a.transitionProperty==='translate') ||
    (a instanceof CSSAnimation && a.animationName==='sheetOut'))
  if(out)void out.finished.catch(()=>{}).then(()=>{if(!box.open)box.remove()})
  else box.remove()
}

type Pull={box:HTMLDialogElement;id:number;x:number;y:number;height:number;dy:number}
export function bottomSheets() {
  const reduced=matchMedia('(prefers-reduced-motion:reduce)')
  const discrete=CSS.supports('(overlay:auto) and (transition-behavior:allow-discrete)')
  const layout=()=>{
    for(const box of document.querySelectorAll<HTMLDialogElement>('dialog'))markSheet(box)
  }
  layout()
  for(const query of [drawer,narrow,compact])matchMedia(query).addEventListener('change',layout)

  // Older WebViews remove the modal layer immediately. Leave an inert
  // presentation in normal stacking order for the very short exit only.
  if(!discrete)document.addEventListener('close',e=>{
    const box=e.target
    if(!(box instanceof HTMLDialogElement))return
    if(box.open || !box.hasAttribute('data-sheet') || reduced.matches ||
      document.documentElement.matches('[data-power=low],[data-motion="0"]')) {
      box.style.removeProperty('--sheet-from')
      return
    }
    box.setAttribute('data-retract','')
    box.inert=true
    const done=()=>{
      box.removeAttribute('data-retract')
      box.style.removeProperty('--sheet-from')
      box.inert=false
    }
    const exit=box.getAnimations().find(a=>a instanceof CSSAnimation && a.animationName==='sheetOut')
    if(exit)void exit.finished.then(done,done)
    else done()
  },true)

  // The queue is a bottom sheet on narrow phones and a right drawer on
  // wider screens. Its reorder handles and batch interactions stay native.
  const queue=document.querySelector<HTMLDialogElement>('#drawer')!
  horizontalDrag(queue,e=>{
    const active=()=>queue.open && queue.dataset.sheet==='side' &&
      !document.querySelector('dialog.toolbox[open],[role=listbox]:not([hidden])')
    if(!active() || !(e.target instanceof Element) || e.target.closest('.grip,input,select,textarea,[contenteditable]'))return
    const rect=queue.getBoundingClientRect()
    if(e.clientX<rect.left)return
    let x=0
    return {
      direction:1,distance:Math.min(86,rect.width*.22),active,
      move(dx) {
        if(!active() || reduced.matches || document.documentElement.matches('[data-power=low],[data-motion="0"]'))return
        x=Math.min(rect.width,Math.max(0,dx))
        queue.setAttribute('data-pulling','')
        queue.style.translate=x+'px 0'
        queue.style.setProperty('--sheet-dim',String(1-x/rect.width))
      },
      end(_,commit) {
        queue.removeAttribute('data-pulling')
        queue.style.removeProperty('translate')
        queue.style.removeProperty('--sheet-dim')
        if(commit) {
          if(!discrete)queue.style.setProperty('--sheet-from',x+'px 0')
          queue.close()
        }
      }
    }
  })
  let pull:Pull|undefined
  function clear() {
    if(!pull)return
    const {box}=pull
    pull=undefined
    box.removeEventListener('touchmove',move)
    box.removeEventListener('touchend',end)
    box.removeAttribute('data-pulling')
    box.style.removeProperty('translate')
    box.style.removeProperty('--sheet-dim')
  }
  function start(e:TouchEvent) {
    clear()
    if(e.touches.length!==1 || !(e.target instanceof Element))return
    const box=e.target.closest<HTMLDialogElement>('dialog:is([data-sheet=bottom],[data-sheet=editor]:not(.precision))[open]')
    if(!box || e.target.closest(interactive) || document.querySelector('[role=listbox]:not([hidden])'))return
    const point=e.touches[0],rect=box.getBoundingClientRect()
    // Only grab the heading or the track summary. A drag among A/B,
    // timing and preset controls must never discard unsaved adjustments.
    if(box.id==='custom' && point.clientY>rect.top+18 &&
      !e.target.closest('.dialogTitle,.editing'))return
    if(point.clientX<rect.left || point.clientX>rect.right ||
      point.clientY<rect.top || point.clientY>rect.bottom)return
    for(let el:Element|null=e.target;el;el=el.parentElement) {
      if(el.scrollTop>0)return
      if(el===box)break
    }
    pull={box,id:point.identifier,x:point.clientX,y:point.clientY,height:rect.height,dy:0}
    // Only this potential pull needs a cancellable listener. Upward scroll
    // and content whose scroll position is not zero stay native.
    box.addEventListener('touchmove',move,{passive:false})
    box.addEventListener('touchend',end,{passive:false})
  }
  function move(e:TouchEvent) {
    if(!pull)return
    const {box,id,x,y,height}=pull,point=e.touches[0]
    if(!box.open || e.touches.length!==1 || point.identifier!==id || !e.cancelable)return clear()
    const dx=Math.abs(point.clientX-x),dy=point.clientY-y
    if(!box.hasAttribute('data-pulling')) {
      if(Math.max(dx,Math.abs(dy))<7)return
      if(dy<=dx*1.25)return clear()
      box.setAttribute('data-pulling','')
    }
    e.preventDefault()
    pull.dy=Math.max(0,dy)
    box.style.translate='0 '+pull.dy+'px'
    box.style.setProperty('--sheet-dim',String(Math.max(0,1-pull.dy/height)))
  }
  function end(e:TouchEvent) {
    if(!pull)return
    const {box,height,dy}=pull
    const dismiss=box.open && dy>=Math.min(110,Math.max(48,height*.24))
    if(box.hasAttribute('data-pulling') && e.cancelable)e.preventDefault()
    clear()
    if(dismiss) {
      if(!discrete)box.style.setProperty('--sheet-from','0 '+dy+'px')
      // Editor cancellation owns the preview snapshot and unsaved draft.
      if(box.id==='custom')box.querySelector<HTMLButtonElement>('#cancel')!.click()
      else box.close()
    }
  }
  document.addEventListener('touchstart',start,{capture:true,passive:true})
  document.addEventListener('touchcancel',clear,true)
  document.addEventListener('close',e=>{if(pull?.box===e.target)clear()},true)
  window.addEventListener('resize',clear)
  document.addEventListener('visibilitychange',clear)
}
