import {MotionEnvelope} from './easing.ts'
import {RimClock} from './rim-speed.ts'
import { Glints } from './sparkle.ts'

// One analyser samples the playback bus only. No microphone, no file
// redecoding and no effects are inserted into the audio signal.
type Energy = {
  bass:number; middle:number; treble:number; hit:number; loud:number;
  phase:number; angle:number; bands:Float32Array; elapsed:number; alive:boolean
}
const TAU = Math.PI*2
const clamp = (x:number)=>Math.min(1,Math.max(0,x))
const blank = ():Energy=>({
  bass:0,middle:0,treble:0,hit:0,loud:0,phase:0,angle:0,bands:new Float32Array(48),elapsed:0,alive:false
})

function makeCanvas(selector:string,name:string,w:number,h:number) {
  const c=document.createElement('canvas')
  c.width=w; c.height=h; c.className='reactive '+name
  c.setAttribute('aria-hidden','true')
  document.querySelector(selector)!.append(c)
  return c.getContext('2d')!
}

export class Spectrum {
  private fft:AnalyserNode
  private energy=blank()
  private freq:Float32Array<ArrayBuffer>
  private time:Float32Array<ArrayBuffer>
  private slowBass=0
  private last=0
  constructor(source:AudioNode) {
    this.fft=source.context.createAnalyser()
    this.fft.fftSize=2048
    this.fft.smoothingTimeConstant=0.43
    this.freq=new Float32Array(this.fft.frequencyBinCount)
    this.time=new Float32Array(this.fft.fftSize)
    source.connect(this.fft)
  }

  read(now:number) {
    this.fft.getFloatFrequencyData(this.freq)
    this.fft.getFloatTimeDomainData(this.time)
    const e=this.energy, step=this.fft.context.sampleRate/this.fft.fftSize
    const dt=Math.max(0,Math.min((now-this.last)/1000,.09))
    this.last=now
    const follow=(prev:number,target:number,up=.044,down=.23)=>
      prev+(target-prev)*(1-Math.exp(-dt/(target>prev?up:down)))
    let rms=0
    for (const v of this.time) rms+=v*v
    const level=Math.sqrt(rms/this.time.length)
    const gate=clamp((level-.00018)/.006)
    e.loud=follow(e.loud,Math.min(1,Math.sqrt(level*4.8))*gate)
    let bass=0,mid=0,high=0
    for(let k=0;k<48;k++) {
      const a=Math.max(1,Math.round(40*335**(k/48)/step))
      const b=Math.min(this.freq.length,Math.max(a+1,Math.round(40*335**((k+1)/48)/step)))
      let db=-Infinity
      for(let i=a;i<b;i++) db=Math.max(db,this.freq[i])
      const value=clamp((db+79+0.17*k)/65)*gate
      e.bands[k]=follow(e.bands[k],value**1.5,.032,.2)
      if (a*step<175) bass=Math.max(bass,value)
      else if (a*step<2200) mid=Math.max(mid,value)
      else high=Math.max(high,value)
    }
    this.slowBass=follow(this.slowBass,bass,.57,.57)
    e.hit=follow(e.hit,clamp((bass-this.slowBass-.035)*3.5),.018,.16)
    e.bass=follow(e.bass,bass)
    e.middle=follow(e.middle,mid)
    e.treble=follow(e.treble,high)
    e.phase+=dt*(e.loud*1.65+e.middle+e.hit*2.35)
    e.angle=(e.angle+dt*(55*e.loud+110*e.hit+43*e.treble))%360
    e.elapsed+=dt*e.loud
    e.alive=true
    return e
  }
}

export function connectMotion(node:AudioNode) {
  const spectrum=new Spectrum(node)
  const glints=new Glints(),rim=new RimClock()
  const lights=document.getElementById('starlight')!.style
  const turn=document.getElementById('discArt')!.style
  const record=document.querySelector<HTMLElement>('.record')!.style
  const sleeve=document.querySelector<HTMLElement>('.sleeve')!
  const backdrop=document.querySelector<HTMLElement>('.backdrop')!.style
  const wide=makeCanvas('.collection','soundField',940,296)
  const ring=makeCanvas('.record','soundRing',800,800)
  const mini=makeCanvas('.miniCover','soundMini',110,110)
  const root=document.documentElement
  const body=document.body
  const reduced=matchMedia('(prefers-reduced-motion: reduce)')
  const ease=new MotionEnvelope()
  let fieldVisible=false,sleeveVisible=false
  const viewport=new IntersectionObserver(entries=>{
    for(const entry of entries) {
      if(entry.target===sleeve)sleeveVisible=entry.isIntersecting
      else fieldVisible=entry.isIntersecting
    }
    // The idle wave also needs a repaint after a resize or returning to
    // the top. Observing the canvas honors each theme's display rules.
    if(fieldVisible)wake()
  })
  viewport.observe(wide.canvas)
  viewport.observe(sleeve)
  const idle=blank()
  let active=false,last=0,ticket=0,mirrored=false
  let lastSignal=idle
  function allowed(){
    return !document.hidden && root.dataset.power!=='low' &&
      root.dataset.motion!=='0' && !reduced.matches
  }
  function draw(raw:Energy,playing:boolean,dt:number) {
    const amount=Number(root.dataset.motion??'100')/100
    const mix=ease.advance(playing,dt,raw.loud*amount,raw.hit*amount,raw.treble*amount)
    const live=mix>0
    const e:Energy={...raw,alive:live,loud:raw.loud*amount*mix,
      bass:raw.bass*amount*mix,middle:raw.middle*amount*mix,
      hit:raw.hit*amount*mix,treble:raw.treble*amount*mix}
    const theme=root.dataset.theme
    const tech=theme==='prism', thin=theme==='lines', dark=theme==='night', paper=theme==='paper'
    const accent=tech?'#88dfff':thin?'#171a19':dark?'#6fe5c8':paper?'#98442b':'#e14259'
    const detail=body.classList.contains('expanded')
    // Keep inherited signals off body. Updating one value there forces
    // every invisible playlist row to participate in style recalculation.
    const energy=e.loud.toFixed(3),kick=(e.bass*.42+e.hit*.58).toFixed(3),response=mix.toFixed(4)
    glints.update(tech && allowed(),playing?e.loud:0,e.treble,rim)
    body.classList.toggle('reacting',live)
    if(tech && live && !body.classList.contains('heard'))body.classList.add('heard')
    if(tech)rim.update(live,ease.speed,kick)
    lights.setProperty('--energy',energy)
    lights.setProperty('--kick',kick)
    if(detail) {
      record.setProperty('--kick',kick)
      record.setProperty('--energy',energy)
      record.setProperty('--response',response)
      backdrop.setProperty('--energy',energy)
      turn.setProperty('--turn',ease.rotation.toFixed(2)+'deg')
    } else {
      mini.canvas.style.setProperty('--response',response)
      if(fieldVisible)wide.canvas.style.setProperty('--response',response)
      if(sleeveVisible) {
        sleeve.style.setProperty('--kick',kick)
        sleeve.style.setProperty('--energy',energy)
      }
    }
    if (!live && !thin && !tech)return

    const paintField=fieldVisible && (!detail || !live)
    if (paintField && !paper && !dark) {
      wide.clearRect(0,0,940,296)
      if (thin||tech) {
        // One continuous family of curves. At rest, use the same harmonics
        // as the cover illustration. Bend the curves into the live spectrum
        // without removing a layer or jumping to a different phase.
        for (let i=0;i<23;i++) {
          wide.beginPath()
          wide.strokeStyle=thin?'#141717bd':
            'hsla('+((e.angle+i*4+166)%360)+','+(6+89*mix)+'%,'+(81-5*mix)+'%,.68)'
          wide.lineWidth=thin?1.15:1.55+.25*mix
          for (let j=0;j<=188;j++) {
            const x=j/188
            const energy=e.bands[Math.min(47,Math.floor(x*48))]
            const shift=TAU*x
            const resting=(Math.sin(shift*1.9+i*.128)*55+Math.cos(shift*3.4-i*.036)*20)*(thin?1.35:1.73)
            const moving=Math.sin(shift*1.9+i*.13-e.phase*.64)*(12+raw.bass*65*amount+raw.hit*30*amount)+
              Math.cos(shift*3.35-i*.046+e.phase*.7)*(raw.middle*33*amount+6)+
              Math.cos(shift*7+e.phase)*energy*raw.treble*14*amount
            const wave=resting+(moving-resting)*mix
            wide.lineTo(j*5,148+Math.sin(Math.PI*x)**1.7*wave)
          }
          wide.stroke()
        }
      } else {
        for (let i=0;i<48;i++) {
          const h=3+205*amount*e.bands[i]*(.68+.32*Math.sin(Math.PI*i/47))
          wide.fillStyle='rgba(230,52,73,'+(.26+e.bands[i]*.68)+')'
          wide.fillRect(i*19.65,148-h/2,8,h)
        }
      }
    } else if (paintField && dark) {
      wide.clearRect(0,0,940,296)
      for(let i=0;i<48;i++) {
        const h=5+224*amount*e.bands[i]
        wide.fillStyle='rgba(139,255,221,'+(.45+.5*e.bands[i])+')'
        wide.fillRect(i*19.6,286-h,11,h)
      }
    } else if (paintField && paper) {
      wide.clearRect(0,0,940,296)
      wide.strokeStyle=accent;wide.lineWidth=5;wide.beginPath()
      for(let j=0;j<940;j++){
        const pos=j/940
        wide.lineTo(j,148+Math.sin(pos*Math.PI)*(Math.sin(31*pos+e.phase*1.2)*e.bass*96+
          Math.cos(65*pos-e.phase*2)*e.middle*47+Math.sin(155*pos+e.phase)*e.treble*14))
      }
      wide.stroke()
    }
    if (!live)return
    if (detail) {
      ring.clearRect(0,0,800,800)
      if (thin) {
        for (let i=0;i<39;i++) {
          ring.strokeStyle='#161a19d8';ring.lineWidth=1.35;ring.beginPath()
          for(let j=0;j<=160;j++) {
            const a=TAU*j/160
            const radial=(272-i*4.07)+(27+e.bass*18-i*.37)*Math.sin(4*a-i*.13+e.phase*.3)
              +(14+17*e.middle)*Math.cos(2*a+i*.157-e.phase*.34)
              + e.treble*6*Math.sin(11*a+e.phase*1.51)+e.hit*12
            ring.lineTo(400+Math.cos(a)*radial,400+Math.sin(a)*radial)
          }
          ring.closePath();ring.stroke()
        }
      } else if (dark) {
        for(let i=0;i<48;i++){
          const h=3+amount*e.bands[i]*60
          ring.fillStyle='rgba(137,249,222,'+(.4+e.bands[i]*.56)+')'
          ring.fillRect(88+i*13.08,692-h,6,h)
        }
      } else {
        ring.lineCap='round'
        const count=tech?192:144
        for (let j=0;j<count;j++) {
          const a=j/count*TAU
          const raw=Math.abs((j*4/count)%2-1)*46
          const idx=Math.floor(raw)
          const value=e.bands[idx]+(e.bands[idx+1]-e.bands[idx])*(raw-idx)
          const r=332+e.hit*6
          const size=1.4+Math.pow(value,1.8)*(tech?49:28)*amount
          ring.strokeStyle=tech?'hsla('+((j/count*360+e.angle)%360)+',100%,77%,.94)':
            paper?'#8b3e2466':'rgba(255,255,255,'+(.23+value*.48)+')'
          ring.lineWidth=tech?3.2:2.4
          ring.beginPath()
          ring.moveTo(400+r*Math.cos(a),400+r*Math.sin(a))
          ring.lineTo(400+(r+size)*Math.cos(a),400+(r+size)*Math.sin(a))
          ring.stroke()
        }
      }
    } else {
      mini.clearRect(0,0,110,110)
      mini.fillStyle='#0006';mini.fillRect(0,0,110,110)
      mini.fillStyle='#fff'
      for(let i=0;i<5;i++) {
        const height=4+50*e.bands[5+i*8]
        mini.fillRect(26+i*13,55-height/2,6,height)
      }
    }
  }
  // Audio stops on the audio clock. Only the visual envelope coasts.
  function relay(e:Energy){
    if (window.parent!==window)window.dispatchEvent(new CustomEvent('reprise-meter',{detail:e}))
  }
  function frame(now:number) {
    ticket=0
    if(!allowed())return
    const elapsed=last?now-last:33
    if (elapsed>=30) {
      last=now
      if(active) {
        lastSignal=spectrum.read(now)
        relay(lastSignal)
      }
      draw(lastSignal,active||mirrored,Math.min(.075,elapsed/1000))
    }
    if(active || mirrored || ease.amount>0)ticket=requestAnimationFrame(frame)
  }
  function wake() {
    if(!ticket && allowed()) {
      if(!active && !mirrored)last=0
      ticket=requestAnimationFrame(frame)
    }
  }
  function motionState() {
    if(root.dataset.theme!=='prism' || !allowed())rim.stop()
    if(!allowed()){
      cancelAnimationFrame(ticket);ticket=last=0
      ease.reset()
      glints.update(false,0,0,rim)
      body.classList.remove('reacting','motionReady')
      for(const style of [record,mini.canvas.style,wide.canvas.style])style.setProperty('--response','0')
      if(active)relay(idle)
      return
    }
    if(!ease.amount)draw(idle,false,0)
    body.classList.add('motionReady')
    wake()
  }
  new MutationObserver(motionState).observe(root,{attributes:true,attributeFilter:['data-power','data-motion','data-theme']})
  reduced.addEventListener('change',motionState)
  document.addEventListener('visibilitychange',motionState)
  window.addEventListener('resize',wake)
  if (window.parent!==window)window.addEventListener('reprise-monitor',evt=>{
    if (active)return
    const e=(evt as CustomEvent<Energy>).detail
    mirrored=e.alive
    if(mirrored)lastSignal=e
    wake()
  })
  motionState()
  return (playing:boolean)=>{
    if(playing===active)return
    active=playing
    mirrored=false
    if (!active)relay(idle)
    if(!ticket)last=0
    wake()
  }
}
