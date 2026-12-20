// Long press, then extend a range in visual order. Retracting a gesture
// restores the selection that existed at touch-down, even across page edges.
export function sweep(root:HTMLElement,selector:string,ids:()=>string[],
    idOf:(row:HTMLElement)=>string|undefined,checked:(id:string)=>boolean,
    apply:(changed:Set<string>,on:boolean)=>void) {
  root.classList.add('sweepable')
  let timer=0, animation=0, start=-1, end=-1, down=-1
  let x=0,y=0,previous=0,held=false,suppress=false
  let origin='',order:string[]=[],index=new Map<string,number>()
  let scroller:HTMLElement
  let initial=new Set<string>()
  const rowAt=(e:Element|null)=>e?.closest<HTMLElement>(selector)
  const finish=()=>{
    clearTimeout(timer)
    cancelAnimationFrame(animation)
    root.classList.remove('sweeping')
    down=start=end=-1
    held=false
    order=[];index.clear();initial.clear()
    document.removeEventListener('pointermove',move,true)
    document.removeEventListener('pointerup',up,true)
    document.removeEventListener('pointercancel',up,true)
    document.removeEventListener('pointerdown',another,true)
    window.removeEventListener('blur',finish)
  }
  function up(e:PointerEvent){if(e.pointerId===down)finish()}
  function another(e:PointerEvent){if(e.pointerId!==down)finish()}
  function extend(to:number) {
    if(to===end || to<0)return
    const a=Math.min(start,to), b=Math.max(start,to)
    const yes=new Set<string>(),no=new Set<string>()
    for(let i=Math.min(end,to);i<=Math.max(end,to);i++){
      const id=order[i]
      const value=i>=a&&i<=b ? !initial.has(origin):initial.has(id)
      if(value!==checked(id))(value?yes:no).add(id)
    }
    end=to
    if(yes.size)apply(yes,true)
    if(no.size)apply(no,false)
  }
  function update(now:number) {
    animation=0
    if(!held || !root.isConnected || !root.getClientRects().length){finish();return}
    const r=scroller.getBoundingClientRect()
    let top=Math.max(0,r.top)
    let bottom=Math.min(innerHeight,r.bottom)
    if(root.id==='songs') {
      const progress=document.getElementById('progress')?.getBoundingClientRect()
      if(progress?.height && progress.top>top)bottom=Math.min(bottom,progress.top)
      for(const key of ['.toolbar','.tabs','#pinnedHeading','#batch','.th']) {
        const node=document.querySelector<HTMLElement>(key)
        if(!node?.getClientRects().length)continue
        const h=node.getBoundingClientRect()
        if(h.top<=top+8 && h.bottom>top && h.bottom<bottom-30)top=h.bottom
      }
    }
    const zone=Math.min(56,(bottom-top)*.18)
    const speed=y<top+zone?-Math.min(1,(top+zone-y)/zone):
      y>bottom-zone?Math.min(1,(y-bottom+zone)/zone):0
    const was=scroller.scrollTop
    if(speed)scroller.scrollTop+=Math.sign(speed)*Math.max(1,Math.abs(speed)*Math.min(40,now-previous)*.64)
    previous=now
    const box=root.getBoundingClientRect()
    const hit=document.elementFromPoint(Math.max(box.left+2,Math.min(x,box.right-2)),
      Math.max(top+2,Math.min(y,bottom-2)))
    const row=rowAt(hit)
    if(row && root.contains(row))extend(index.get(idOf(row)??'')??-1)
    if(scroller.scrollTop!==was)animation=requestAnimationFrame(update)
  }
  function move(e:PointerEvent) {
    if(e.pointerId!==down)return
    if(!held) {
      if(Math.hypot(x-e.clientX,y-e.clientY)>9)finish()
      return
    }
    x=e.clientX;y=e.clientY
    if(!animation)animation=requestAnimationFrame(update)
  }
  function begin() {
    if(down<0 || !root.isConnected)return
    order=ids()
    start=end=order.indexOf(origin)
    if(start<0){finish();return}
    order.forEach((id,i)=>{index.set(id,i);if(checked(id))initial.add(id)})
    scroller=root
    while(scroller.parentElement && !/auto|scroll/.test(getComputedStyle(scroller).overflowY))
      scroller=scroller.parentElement
    held=suppress=true
    previous=performance.now()
    root.classList.add('sweeping')
    apply(new Set([origin]),!initial.has(origin))
  }
  root.addEventListener('pointerdown',e=>{
    suppress=false
    if(!e.isPrimary || e.button!==0 || down!==-1)return
    const target=e.target as Element
    if(target.closest('button:not(.songButton,.albumLink,.item),a,select,textarea,input:not([type=checkbox])'))return
    const row=rowAt(target)
    const id=row && root.contains(row) && idOf(row)
    if(!id)return
    origin=id;down=e.pointerId;x=e.clientX;y=e.clientY
    document.addEventListener('pointermove',move,true)
    document.addEventListener('pointerup',up,true)
    document.addEventListener('pointercancel',up,true)
    document.addEventListener('pointerdown',another,true)
    window.addEventListener('blur',finish)
    timer=window.setTimeout(begin,360)
  })
  // Registered before the first touch. Before activation scrolling remains
  // native. Changing touch-action after a long press is too late in WebView.
  root.addEventListener('touchmove',e=>{
    if(held && e.cancelable)e.preventDefault()
  },{passive:false})
  root.addEventListener('contextmenu',e=>{if(down!==-1 || suppress)e.preventDefault()})
  root.addEventListener('dragstart',e=>{if(down!==-1)e.preventDefault()})
  root.addEventListener('click',e=>{
    if(!suppress || !e.detail)return
    e.preventDefault();e.stopImmediatePropagation();suppress=false
  },true)
  return finish
}
