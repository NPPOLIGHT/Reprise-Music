import {byId} from './ui.ts'
import {onForeground} from './foreground.ts'

// The library and player normally see the same canvases through translucent
// surfaces. During a pull the player needs its own opaque backdrop. Composite
// the two existing textures once, without reading pixels or regenerating a sky.
function playerScene(detail:HTMLElement) {
  const ground=byId<HTMLCanvasElement>('landscape')
  const stars=byId<HTMLCanvasElement>('starlight')
  const sheet=document.createElement('canvas')
  sheet.id='detailScene'
  sheet.setAttribute('aria-hidden','true')
  const body=getComputedStyle(document.body)
  sheet.style.backgroundColor=body.backgroundColor==='rgba(0, 0, 0, 0)'?
    getComputedStyle(document.documentElement).backgroundColor:body.backgroundColor
  sheet.style.backgroundImage=body.backgroundImage
  if(ground && stars) {
    sheet.width=ground.width
    sheet.height=ground.height
    const ctx=sheet.getContext('2d')
    if(ctx) {
      ctx.globalAlpha=Number(getComputedStyle(ground).opacity)
      ctx.drawImage(ground,0,0)
      ctx.globalAlpha=Number(getComputedStyle(stars).opacity)*Number(body.getPropertyValue('--scenery')||1)
      ctx.drawImage(stars,0,0)
    }
  }
  detail.before(sheet)
  return sheet
}

// Keep the library mounted and inert during a pull so its scroll position survives.
export function playerGestures(expand:(show:boolean)=>void) {
  const detail=byId('detail'),mini=byId('expand'),dock=byId('dock')
  const classes=document.body.classList
  const reduced=matchMedia('(prefers-reduced-motion:reduce)')
  const mobile=matchMedia('(max-width:745px)')
  const quiet=()=>reduced.matches || document.documentElement.dataset.power==='low' ||
    document.documentElement.dataset.motion==='0'
  let start:{id:number;x:number;y:number;down:boolean;surface:HTMLElement}|undefined
  let moving=false,ignoreTap=false,position=0
  let scene:HTMLCanvasElement|undefined
  let layers:HTMLElement[]=[]
  let animations:Animation[]=[]
  let dismissing=false
  const blocked=()=>detail.inert||!!document.querySelector('dialog[open],[role=listbox]:not([hidden])')
  function prepare(down:boolean) {
    if(down) {
      // An immediate pull can overlap the last few pixels of the entrance.
      detail.getAnimations().find(a=>a instanceof CSSAnimation && a.animationName==='enter')?.finish()
      scene=playerScene(detail)
      layers=[scene,detail,dock]
    } else layers=[dock]
    classes.add('swipingPlayer')
  }
  function offset(y:number) {
    position=y
    for(const item of layers)item.style.translate='0 '+y+'px'
  }
  function stopMotion() {
    for(const animation of animations)animation.cancel()
    animations=[]
    start=undefined
    moving=false
  }
  function reset() {
    stopMotion()
    for(const item of layers)item.style.removeProperty('translate')
    layers=[]
    scene?.remove()
    scene=undefined
    position=0
    dismissing=false
    classes.remove('swipingPlayer','settling')
  }
  function finish() {
    const close=dismissing && !detail.hidden && !blocked()
    reset()
    if(close)expand(false)
  }
  function settle(close:boolean) {
    dismissing=close
    const target=close?innerHeight:0
    if(quiet() || position===target || !layers.length){finish();return}
    classes.add('settling')
    const duration=close?Math.max(135,245*(target-position)/innerHeight):175
    // All surfaces start on the same document timeline, including a tap with
    // no prior drag frame. The browser signals the last frame before unmount.
    const frames=[{translate:'0 '+position+'px'},{translate:'0 '+target+'px'}]
    const motion=layers.map(el=>el.animate(frames,{
      duration,easing:close?'cubic-bezier(.25,.55,.34,1)':'cubic-bezier(.2,.75,.25,1)',fill:'both'
    }))
    animations=motion
    const done=()=>{if(animations===motion)finish()}
    void Promise.all(motion.map(item=>item.finished)).then(done,done)
  }
  function begin(e:PointerEvent) {
    if(e.pointerType!=='touch'||!e.isPrimary||animations.length||blocked())return
    const down=e.currentTarget===detail
    if(down && e.target!==byId('discArt') && (e.target as Element).closest('button,a,input,select,textarea,[role=button]'))return
    start={id:e.pointerId,x:e.clientX,y:e.clientY,down,surface:down?detail:mini}
  }
  function move(e:PointerEvent) {
    if(!start || e.pointerId!==start.id)return
    const {down,surface,x,y}=start
    const dx=Math.abs(e.clientX-x),dy=(e.clientY-y)*(down?1:-1)
    if(!moving) {
      if(Math.max(dx,Math.abs(dy))<10)return
      ignoreTap=true
      if(dy<dx*1.25 || dy<=0 || blocked()){start=undefined;return}
      surface.setPointerCapture(e.pointerId)
      moving=true
      if(!quiet())prepare(down)
    }
    offset(down?Math.max(0,dy):-Math.min(36,Math.max(0,dy)*.24))
  }
  function end(e:PointerEvent) {
    if(!start || e.pointerId!==start.id)return
    // Implicit capture moves from the touched child image to the gesture surface.
    if(e.type==='lostpointercapture' && e.target!==start.surface)return
    const {down,y}=start
    start=undefined
    if(!moving)return
    moving=false
    const dy=(e.clientY-y)*(down?1:-1)
    const commit=e.type==='pointerup' && dy>=Math.min(100,Math.max(56,innerHeight*.11))
    if(commit && !down) {
      reset()
      if(detail.hidden && !blocked())expand(true)
    } else settle(commit)
  }
  for(const surface of [detail,mini]) {
    surface.addEventListener('pointerdown',begin)
    surface.addEventListener('pointermove',move)
    surface.addEventListener('pointerup',end)
    surface.addEventListener('pointercancel',end)
    surface.addEventListener('lostpointercapture',end)
  }
  // A touch ending on the original button can synthesize a click even on a short pull.
  window.addEventListener('pointerdown',e=>{
    if(!e.isPrimary && start){reset();ignoreTap=true}
    else if(e.isPrimary)ignoreTap=false
  },true)
  window.addEventListener('click',e=>{
    if(ignoreTap && e.detail>0){e.preventDefault();e.stopImmediatePropagation();ignoreTap=false}
  },true)
  window.addEventListener('resize',finish)
  window.addEventListener('reprise-detail',reset)
  onForeground(visible=>{if(!visible)finish()})
  return ()=>{
    if(detail.hidden || dismissing)return
    // Android Back can arrive mid-pull or while a short pull is rebounding.
    if(scene) {
      position=scene.getBoundingClientRect().top
      stopMotion()
    } else {
      reset()
      if(mobile.matches && !quiet() && !blocked())prepare(true)
    }
    settle(true)
  }
}
