// One clock drives the existing star textures, hue and rails. Keep the phase
// continuous when playback changes speed or a scrolled control returns.
const hosts='.button,aside nav .active,#prev,#next,#queue,#play,#editPlay,.mode,.themePicker,.quick .icon,.sleepTrigger,.sleeve,.vinyl,#progress,#volume,#edgeWidth,#level'
export class RimClock {
  private seen=new Set<HTMLElement>()
  private targets=new Set<HTMLElement>()
  private observer=new IntersectionObserver(changes=>{
    for(const change of changes) {
      const el=change.target as HTMLElement
      if(change.isIntersecting && this.targets.has(el))this.seen.add(el)
      else this.seen.delete(el)
    }
  })
  private last=0
  private seconds=0
  private scanAt=0
  private timer=0
  private scan(now:number) {
    if(now<this.scanAt)return
    this.scanAt=now+220
    const targets=new Set(document.querySelectorAll<HTMLElement>(hosts))
    for(const el of this.targets)if(!targets.has(el)) {
      this.observer.unobserve(el)
      this.seen.delete(el)
    }
    for(const el of targets)if(!this.targets.has(el))this.observer.observe(el)
    this.targets=targets
  }
  visible() {
    const expanded=document.body.classList.contains('expanded')
    return Array.from(this.seen).filter(el=>el.isConnected && (!expanded || !el.closest('#library')))
  }
  private paint(rate:number,kick:string) {
    const now=performance.now()
    this.scan(now)
    if(this.last)this.seconds+=Math.min(.25,(now-this.last)/1000)*rate
    this.last=now
    const angle=(this.seconds*10%360).toFixed(2)+'deg'
    const phase=(this.seconds/88%1).toFixed(6)
    for(const el of this.visible()) {
      const style=el.style
      style.setProperty('--ribbon-phase',phase)
      if(el.tagName==='INPUT')continue
      style.setProperty('--prism-angle',angle)
      style.setProperty('--kick',kick)
    }
  }
  private idle=()=>{
    this.paint(1,'0')
    this.timer=window.setTimeout(this.idle,80)
  }
  update(live:boolean,rate:number,kick:string) {
    clearTimeout(this.timer)
    if(live)this.paint(rate,kick)
    else this.idle()
  }
  stop() {
    clearTimeout(this.timer)
    this.last=this.scanAt=0
    for(const el of this.targets)el.style.removeProperty('--kick')
    this.observer.disconnect()
    this.targets.clear()
    this.seen.clear()
  }
}
