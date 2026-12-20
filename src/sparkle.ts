// Place a few short-lived highlights on the actual rounded perimeter.
// Opacity eases both ways; there is no page-wide strobe or flashing fill.
import type {RimClock} from './rim-speed.ts'

// Sample the same rounded path once. Animating a CSS offset-distance at
// the monitor's refresh rate used to re-paint the masked star every frame.
function trail(d:string,travel:number) {
  const path=document.createElementNS('http://www.w3.org/2000/svg','path')
  path.setAttribute('d',d)
  const length=path.getTotalLength()
  const start=Math.random()
  // time, opacity, scale, rotation
  const stops=[[0,0,.18,-26],[.36,.97,1,0],[.64,.66,.69,12],[1,0,.18,23]]
  const frames:Keyframe[]=[]
  for(let i=1;i<stops.length;i++) {
    const a=stops[i-1],b=stops[i]
    for(let step=i===1?0:1;step<=6;step++) {
      const at=(j:number)=>a[j]+(b[j]-a[j])*step/6
      const offset=step===6?b[0]:at(0)
      const p=path.getPointAtLength((start+offset*travel)%1*length)
      frames.push({offset,opacity:at(1),transform:
        'translate3d('+p.x+'px,'+p.y+'px,0) translate(-50%,-50%) scale('+at(2)+') rotate('+at(3)+'deg)'})
    }
  }
  return frames
}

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
    const frames=trail(path,large?.04:.11)
    star.style.color=['#97fcff','#e3baff','#ffbedf','#c5fffa'][this.cursor%4]
    const mask=document.createElement('i')
    mask.className='edgeMask'
    mask.style.borderRadius=(r+inset+17)+'px'
    const lane=document.createElement('i')
    lane.className='edgeLane'
    lane.style.inset=(17+inset)+'px'
    lane.append(star)
    mask.append(lane)
    // Keep the trailing text node intact for live selection counts.
    host.prepend(mask)
    this.live.add(mask)
    const shine=star.animate(frames,{duration:(large?1160:860)+Math.random()*350,easing:'ease-in-out'})
    shine.onfinish=()=>{mask.remove();this.live.delete(mask)}
  }
  update(enabled:boolean,loud:number,treble:number,rim:RimClock) {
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
    const items=rim.visible().filter(el=>!el.matches('.railSlot,:disabled') &&
      (!dialog || dialog.contains(el)) && !el.querySelector('.glint'))
    if (!items.length) return
    const target=items[(this.cursor*7+Math.floor(Math.random()*3))%items.length]
    this.emit(target,target.clientWidth>135)
    if (!dialog && expanded && this.cursor%3===0) this.emit(document.querySelector<HTMLElement>('.vinyl')!,true)
    this.cursor++
    this.next=now+Math.max(230,520-270*treble-(crest?110:0))+Math.random()*110
  }
}
