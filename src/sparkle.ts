// Place a few short-lived highlights on the actual rounded perimeter.
// Opacity eases both ways; there is no page-wide strobe or flashing fill.
export class Glints {
  private next=0
  private previous=0
  private cursor=0
  private live=new Set<HTMLElement>()
  private emit(host:HTMLElement,large:boolean) {
    const inset=(parseFloat(getComputedStyle(host,'::before').paddingTop)||0)/2
    const w=host.clientWidth-2*inset,h=host.clientHeight-2*inset
    if (w<=0 || h<=0 || host.querySelector('.glint')) return
    const radius=getComputedStyle(host).borderTopLeftRadius
    const r=Math.min(w/2,h/2,radius.includes('%')?h/2:Math.max(1,(parseFloat(radius)||1)-inset))
    const arc='A'+r+' '+r+' 0 0 1 '
    const path='M'+r+' 0H'+(w-r)+arc+w+' '+r+'V'+(h-r)+arc+(w-r)+' '+h+
      'H'+r+arc+'0 '+(h-r)+'V'+r+arc+r+' 0Z'
    const star=document.createElement('i')
    star.className=large?'glint glintBig':'glint'
    star.setAttribute('aria-hidden','true')
    const distance=Math.random()*93
    star.style.offsetPath='path("'+path+'")'
    star.style.color=['#97fcff','#e3baff','#ffbedf','#c5fffa'][this.cursor%4]
    const mask=document.createElement('i')
    mask.className='edgeMask'
    mask.style.borderRadius=(r+inset+17)+'px'
    const lane=document.createElement('i')
    lane.className='edgeLane'
    lane.style.inset=(17+inset)+'px'
    lane.append(star)
    mask.append(lane)
    host.append(mask)
    this.live.add(mask)
    const shine=star.animate([
      {offsetDistance:distance+'%',opacity:0,transform:'scale(.18) rotate(-26deg)'},
      {offset:.36,opacity:.97,transform:'scale(1) rotate(0deg)'},
      {offset:.64,opacity:.66,transform:'scale(.69) rotate(12deg)'},
      {offsetDistance:(distance+(large?4:11))+'%',opacity:0,transform:'scale(.18) rotate(23deg)'}
    ],{duration:(large?1160:860)+Math.random()*350,easing:'ease-in-out'})
    shine.onfinish=()=>{mask.remove();this.live.delete(mask)}
  }
  update(enabled:boolean,loud:number,treble:number) {
    if (!enabled) {
      if (this.live.size) {
        this.live.forEach(s=>s.remove())
        this.live.clear()
      }
      this.next=0
      return
    }
    const now=performance.now()
    const crest=treble-this.previous>.025
    this.previous=treble
    if (loud<.055 || now<this.next || this.live.size>=5) return
    const dialog=document.querySelector('dialog[open]')
    const expanded=document.body.classList.contains('expanded')
    const controls=dialog ? 'dialog[open] .button:not(:disabled),dialog[open] #editPlay' :
      (expanded ? '.vinyl,' : '.sleeve,#playAll,#open,aside nav .active,.quick .icon,.themePicker,')+
      '#play,#next,#prev,#customize,#queue,.mode,.sleepTrigger'
    const items=Array.from(document.querySelectorAll<HTMLElement>(controls))
      .filter(el=>el.offsetWidth && !el.querySelector('.glint'))
    if (!items.length) return
    const target=items[(this.cursor*7+Math.floor(Math.random()*3))%items.length]
    this.emit(target,target.clientWidth>135)
    if (!dialog && expanded && this.cursor%3===0) this.emit(document.querySelector<HTMLElement>('.vinyl')!,true)
    this.cursor++
    this.next=now+Math.max(230,520-270*treble-(crest?110:0))+Math.random()*110
  }
}
