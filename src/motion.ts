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
  const glints=new Glints()
  const wide=makeCanvas('.collection','soundField',940,296)
  const ring=makeCanvas('.record','soundRing',800,800)
  const mini=makeCanvas('.miniCover','soundMini',110,110)
  const root=document.documentElement
  const body=document.body
  const reduced=matchMedia('(prefers-reduced-motion: reduce)')
  let active=false, last=0, ticket=0, starOrigin=0, angleOrigin=0
  function draw(raw:Energy) {
    const amount=Number(root.dataset.motion??'100')/100
    const live=raw.alive && amount>0 && root.dataset.power!=='low'
    const e:Energy=amount===1 && live ? raw : {...raw,alive:live,loud:raw.loud*amount,
      bass:raw.bass*amount,middle:raw.middle*amount,hit:raw.hit*amount,treble:raw.treble*amount}
    const theme=root.dataset.theme
    const tech=theme==='prism', thin=theme==='lines', dark=theme==='night', paper=theme==='paper'
    const accent=tech?'#88dfff':thin?'#171a19':dark?'#6fe5c8':paper?'#98442b':'#e14259'
    const detail=body.classList.contains('expanded')
    const v=body.style
    glints.update(tech && e.alive && !reduced.matches,e.loud,e.treble)
    body.classList.toggle('reacting',e.alive)
    if (!e.alive) {
      v.setProperty('--energy','0');v.setProperty('--kick','0')
      return
    }
    v.setProperty('--energy',e.loud.toFixed(3))
    v.setProperty('--kick',(e.bass*.42+e.hit*.58).toFixed(3))
    if (tech) {
      if (!reduced.matches) {
        if(!body.classList.contains('heard')) {
          // Continue from the idle sky instead of jumping to a new pattern.
          const rim=getComputedStyle(document.getElementById('play')!,'::before')
          angleOrigin=(parseFloat(rim.getPropertyValue('--prism-angle'))||0)-e.angle
          starOrigin=(parseFloat(rim.getPropertyValue('--ribbon-phase'))||0)-e.phase*.018
        }
        v.setProperty('--music-angle',(angleOrigin+e.angle).toFixed(1)+'deg')
        v.setProperty('--ribbon-phase',((starOrigin+e.phase*.018)%1).toFixed(5))
      }
      body.classList.add('heard')
    }
    if (reduced.matches) return

    if (!detail && !paper && !dark && window.innerWidth>745) {
      wide.clearRect(0,0,940,296)
      if (thin||tech) {
        for (let i=0;i<20;i++) {
          wide.beginPath()
          wide.strokeStyle=thin?'#141717ae':'hsla('+((e.angle+i*4+166)%360)+',95%,76%,.72)'
          wide.lineWidth=thin?1.25:1.8
          for (let j=0;j<=188;j++) {
            const x=j/188
            const energy=e.bands[Math.min(47,Math.floor(x*48))]
            const shift=TAU*x
            const amp=Math.sin(Math.PI*x)**1.68
            const wave=Math.sin(shift*1.9+i*.13-e.phase*.64)*(5+e.bass*65+e.hit*30)+
              Math.cos(shift*3.35-i*.046+e.phase*.7)*(e.middle*33+5)+Math.cos(shift*7+e.phase)*energy*e.treble*14
            wide.lineTo(j*5,148+amp*wave)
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
    } else if (!detail && dark) {
      wide.clearRect(0,0,940,296)
      for(let i=0;i<48;i++) {
        const h=5+224*amount*e.bands[i]
        wide.fillStyle='rgba(139,255,221,'+(.45+.5*e.bands[i])+')'
        wide.fillRect(i*19.6,286-h,11,h)
      }
    } else if (!detail && paper) {
      wide.clearRect(0,0,940,296)
      wide.strokeStyle=accent;wide.lineWidth=5;wide.beginPath()
      for(let j=0;j<940;j++){
        const pos=j/940
        wide.lineTo(j,148+Math.sin(pos*Math.PI)*(Math.sin(31*pos+e.phase*1.2)*e.bass*96+
          Math.cos(65*pos-e.phase*2)*e.middle*47+Math.sin(155*pos+e.phase)*e.treble*14))
      }
      wide.stroke()
    }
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
  function send(e:Energy) {
    draw(e)
    if (window.parent!==window) window.dispatchEvent(new CustomEvent('reprise-meter',{detail:e}))
  }
  function frame(t:number) {
    if (!active || document.hidden || root.dataset.power==='low' || root.dataset.motion==='0') return
    if (t-last>=(reduced.matches?100:32)) {
      last=t
      send(spectrum.read(t))
    }
    ticket=requestAnimationFrame(frame)
  }
  function motionState() {
    cancelAnimationFrame(ticket)
    if (!active || document.hidden || root.dataset.power==='low' || root.dataset.motion==='0') send(blank())
    else ticket=requestAnimationFrame(frame)
  }
  new MutationObserver(motionState).observe(root,{attributes:true,attributeFilter:['data-power','data-motion']})
  document.addEventListener('visibilitychange',motionState)
  if (window.parent!==window) window.addEventListener('reprise-monitor',evt=>{
    if (!active) draw((evt as CustomEvent<Energy>).detail)
  })
  return (playing:boolean)=>{
    if (playing===active) return
    active=playing
    motionState()
  }
}
