import {horizontalDrag} from './horizontal-drag.ts'

// Route a completed swipe through the same controls used by taps. Keep one
// library tree: album art, search, selection and queue state remain shared.
export function homeSwipe() {
  const main=document.querySelector<HTMLElement>('#library main')!
  const tabs=main.querySelector<HTMLElement>('.tabs')!
  const batch=document.getElementById('batch')!
  const detail=document.getElementById('detail')!
  const small=matchMedia('(max-width:745px)')
  const reduced=matchMedia('(prefers-reduced-motion:reduce)')
  const content=main.querySelectorAll<HTMLElement>('.collection,.table')
  const controls='.toolbar,#playlistGroup,#batch,.grip,input,textarea,select,label,a,[contenteditable]'
  const springs=new Set<Animation>()

  function stopSprings() {
    for(const spring of springs)spring.cancel()
    springs.clear()
  }
  for(const query of [small,reduced])query.addEventListener('change',stopSprings)
  function available() {
    return small.matches && !main.inert && detail.hidden && batch.hidden &&
      !document.querySelector('dialog[open],[role=listbox]:not([hidden])')
  }
  function motion() {
    const {power,motion}=document.documentElement.dataset
    return !reduced.matches && power!=='low' && motion!=='0'
  }
  function neighbor(tab:HTMLButtonElement,dx:number) {
    const next=dx<0?tab.nextElementSibling:tab.previousElementSibling
    if(!(next instanceof HTMLButtonElement) || next.hidden || next.disabled)return
    // Tapping an empty playlist tab asks for a name. A swipe should never do that.
    if(next.id==='mobileLists' && !main.querySelector('#playlistRows .playlistRow'))return
    return next
  }
  horizontalDrag(main,e=>{
    if(!available() || !(e.target instanceof Element) || e.target.closest(controls))return
    const tab=tabs.querySelector<HTMLButtonElement>('button.active')
    if(!tab)return // Album details own their return path and scroll anchor.
    let offset=0
    const active=()=>tab.classList.contains('active') && available()
    return {
      distance:Math.min(58,Math.max(38,innerWidth*.115)),active,
      move(dx) {
        if(springs.size)stopSprings()
        if(!motion())return
        // Resist dragging past an end tab. Move only the content, so that
        // the toolbar and tabs remain pinned even during a fast reversal.
        const limit=neighbor(tab,dx)?56:16
        offset=limit*Math.tanh(dx*.54/limit)
        for(const part of content)part.style.translate=offset+'px'
      },
      end(dx,commit) {
        const next=commit?neighbor(tab,dx):undefined
        next?.click()
        const from=next?-Math.sign(dx)*30:offset
        for(const part of content) {
          part.style.removeProperty('translate')
          if(!from || !motion())continue
          const spring=part.animate([{translate:from+'px'},{translate:'0px'}],
            {duration:185,easing:'cubic-bezier(.18,.72,.24,1)'})
          springs.add(spring)
          spring.onfinish=spring.oncancel=()=>springs.delete(spring)
        }
      }
    }
  })
}
