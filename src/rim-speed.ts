// One motion clock, reusing the same two star maps as the track. A static
// local mask crops each compositor layer. Repositioning a scroller never
// needs to rebuild an SVG path or transfer a new screen-sized bitmap.
const hosts='.button,aside nav .active,#prev,#next,#queue,#play,#editPlay,.mode,.themePicker,.quick .icon,.sleepTrigger,.sleeve,.vinyl,.railSlot'
const spin=[{transform:'translate(-50%,-50%) rotate(0turn)'},{transform:'translate(-50%,-50%) rotate(1turn)'}]
const slide=[{transform:'translateX(-192px)'},{transform:'translateX(0)'}]
const duration=36000
type RimLayer={mask:HTMLElement;motion:Animation;watch:MutationObserver}
// A native range can't host a normal child layer. Install its wrapper once,
// before interaction. It remains in place for the entire lifetime of the
// input, even across motion changes or while the thumb has pointer capture.
// Bipolar EQ scales keep their signed centre marker and static contrast.
function prepareRails(root:ParentNode) {
  for(const field of root.querySelectorAll<HTMLInputElement>('input.range[type=range]')) {
    if(field.parentElement?.classList.contains('railSlot'))continue
    const slot=document.createElement('span')
    slot.className='railSlot'
    field.before(slot)
    slot.append(field)
  }
}

// Only these controls can carry a rim on the main page. Keep observers and
// selector walks out of the song table and album grid, even during imports.
const controls='#leftRail,.toolbar,.collection,#batch,#empty,#contextRail,#detail,#dock'
function shape(el:HTMLElement) {
  if(el.classList.contains('railSlot'))return 'slide'
  const w=el.clientWidth,h=el.clientHeight
  if(w>h*1.2 || h>w*1.2)return 'slide'
  const radius=getComputedStyle(el).borderTopLeftRadius
  return w===h && (radius==='50%' || parseFloat(radius)>=w/2)?'disc':'square'
}

export class RimClock {
  private surface:HTMLDialogElement|null=null
  private layers=new Map<HTMLElement,RimLayer>()
  private seen=new Set<HTMLElement>()
  private targets=new Set<HTMLElement>()
  private roots:Element[]=[]
  private observer=new IntersectionObserver(changes=>{
    for(const change of changes) {
      const el=change.target as HTMLElement
      if(change.isIntersecting && this.targets.has(el))this.seen.add(el)
      else this.seen.delete(el)
    }
    this.sync()
  })
  private resize=new ResizeObserver(entries=>{
    const changed=entries.map(e=>e.target as HTMLElement).filter(el=>
      this.layers.has(el) && el.clientWidth && el.clientHeight && el.dataset.rim!==shape(el))
    for(const el of changed)this.remove(el,this.layers.get(el)!)
    if(changed.length)this.sync()
  })
  private commands=new MutationObserver(changes=>{
    if(!this.roots.length)return
    // #batch is inserted directly under main at startup. Content within
    // main's song and album lists is deliberately outside this observation.
    if(changes.some(c=>c.target===this.main)){this.observe();return}
    const relevant=(node:Node)=>node instanceof HTMLElement && !node.matches('.rimWindow,.edgeMask') &&
      (node.matches(hosts) || node.querySelector(hosts)!==null)
    if(changes.some(c=>{
      if(c.type==='attributes') {
        const el=c.target as HTMLElement
        return this.targets.has(el)!==el.matches(hosts)
      }
      return Array.from(c.addedNodes).some(relevant) || Array.from(c.removedNodes).some(relevant)
    }))this.scan()
  })
  private main=document.querySelector('main')!
  private last=0
  private phase=0
  private speed=1
  private changeAt=0
  private timer=0
  private stepped=false
  private mobile:boolean
  constructor(android=false) {
    this.mobile=android
    prepareRails(document)
  }
  showOnly(dialog:HTMLDialogElement|null) {
    if(dialog)prepareRails(dialog)
    this.surface=dialog
    const enabled=!dialog||!!dialog.querySelector(hosts)
    if(enabled && this.roots.length)this.observe()
    return enabled
  }
  private observe() {
    this.commands.disconnect()
    this.roots=this.surface?[this.surface]:Array.from(document.querySelectorAll(controls))
    if(!this.surface)this.commands.observe(this.main,{childList:true})
    for(const root of this.roots)
      this.commands.observe(root,{subtree:true,childList:true,attributes:true,attributeFilter:['class']})
    this.scan()
  }
  private scan() {
    const targets=new Set<HTMLElement>()
    for(const root of this.roots)
      for(const el of root.querySelectorAll<HTMLElement>(hosts))targets.add(el)
    for(const el of this.targets)if(!targets.has(el)) {
      this.observer.unobserve(el)
      this.seen.delete(el)
    }
    for(const el of targets)if(!this.targets.has(el))this.observer.observe(el)
    this.targets=targets
    this.sync()
  }
  visible() {
    const expanded=document.body.classList.contains('expanded')
    return Array.from(this.seen).filter(el=>el.isConnected && (!expanded || !el.closest('#library')))
  }
  private remove(host:HTMLElement,layer:RimLayer) {
    this.resize.unobserve(host)
    layer.watch.disconnect()
    layer.motion.cancel()
    layer.mask.remove()
    host.removeAttribute('data-rim')
    this.layers.delete(host)
  }
  sync() {
    const visible=new Set(this.visible())
    for(const [host,layer] of this.layers)
      if(!visible.has(host)||layer.mask.parentElement!==host)this.remove(host,layer)
    const add:HTMLElement[]=[]
    for(const el of visible) {
      if(this.layers.has(el))continue
      if(el.classList.contains('railSlot')){add.push(el);continue}
      // Rail command groups and plain buttons can suppress their ring.
      const content=getComputedStyle(el,'::before').content
      if(content!=='none' && content!=='normal')add.push(el)
    }
    // Measure before inserting anything. Keep the existing animation if
    // a resize only changed the diameter and not the mask geometry.
    const shapes=add.map(shape)
    if(add.length)this.advance(performance.now())
    add.forEach((host,i)=>{
      const mask=document.createElement('i')
      const sky=document.createElement('i')
      mask.className='rimWindow'
      mask.setAttribute('aria-hidden','true')
      mask.append(sky)
      host.prepend(mask)
      host.dataset.rim=shapes[i]
      const motion=sky.animate(shapes[i]==='slide'?slide:spin,{duration,iterations:Infinity})
      if(this.stepped)motion.pause()
      motion.currentTime=this.phase
      motion.playbackRate=this.speed
      // replaceChildren/textContent on a live command can discard both
      // decoration nodes. Repair this control before the next paint, without
      // monitoring every mutation in the library or modifying its label.
      const watch=new MutationObserver(()=>{
        if(mask.parentElement===host || !host.isConnected)return
        const layer=this.layers.get(host)
        if(layer?.mask!==mask)return
        this.remove(host,layer)
        if(host.matches(hosts))this.sync()
      })
      watch.observe(host,{childList:true})
      this.layers.set(host,{mask,motion,watch})
      this.resize.observe(host)
    })
    this.idleClock()
  }
  private advance(now:number) {
    if(this.last)this.phase=(this.phase+Math.max(0,now-this.last)*this.speed)%duration
    this.last=now
  }
  // Keeping even a slow infinite transform running can hold the Android
  // compositor at the maximum refresh rate. One shared clock advances all
  // paused masks together. Timer jitter changes cadence, never lap duration.
  private idleClock() {
    if(!this.stepped || !this.layers.size) {
      clearInterval(this.timer)
      this.timer=0
    } else if(!this.timer) {
      this.timer=window.setInterval(()=>{
        this.advance(performance.now())
        for(const {motion} of this.layers.values())motion.currentTime=this.phase
      },1000/15)
    }
  }
  update(live:boolean,rate:number) {
    const now=performance.now()
    this.advance(now)
    const stepped=this.mobile && !live
    if(this.stepped!==stepped) {
      this.stepped=stepped
      this.speed=1
      this.changeAt=0
      for(const {motion} of this.layers.values()) {
        if(stepped)motion.pause()
        motion.playbackRate=1
        motion.currentTime=this.phase
        if(!stepped)motion.play()
      }
      this.idleClock()
    }
    if(!this.roots.length)this.observe()
    // During playback WAAPI interpolates between the audio samples.
    // Do not miss a short attack between two normal speed updates.
    // Share the existing style clock and leave WAAPI in charge of frames.
    const speed=live?Math.max(1,Math.round(rate)):1
    if(now>=this.changeAt || !live || speed>=this.speed+3) {
      if(speed!==this.speed) {
        this.speed=speed
        for(const {motion} of this.layers.values())motion.updatePlaybackRate(speed)
      }
      this.changeAt=now+100
    }
  }
  stop() {
    this.commands.disconnect()
    this.roots=[]
    this.last=this.changeAt=0
    this.speed=1
    this.stepped=false
    this.observer.disconnect()
    this.targets.clear()
    this.seen.clear()
    this.sync()
  }
}
