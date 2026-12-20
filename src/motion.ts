import {fft} from 'pleco-xa'
import {android} from './native.ts'
import {foreground,onForeground} from './foreground.ts'
import {MotionEnvelope} from './easing.ts'
import {FrameClock,PaintBudget} from './frame-budget.ts'
import {RimClock} from './rim-speed.ts'
import { Glints } from './sparkle.ts'

// One analyser samples the playback bus only. No microphone, no file
// redecoding and no effects are inserted into the audio signal.
type Energy = {
  bass:number; middle:number; treble:number; hit:number; loud:number;
  phase:number; angle:number; bands:Float32Array; rises:Float32Array; elapsed:number; alive:boolean
}
const TAU = Math.PI*2
const clamp = (x:number)=>Math.min(1,Math.max(0,x))
const blank = ():Energy=>({
  bass:0,middle:0,treble:0,hit:0,loud:0,phase:0,angle:0,bands:new Float32Array(48),rises:new Float32Array(48),elapsed:0,alive:false
})

function makeCanvas(selector:string,name:string,w:number,h:number,scale=1) {
  const c=document.createElement('canvas')
  c.width=Math.round(w*scale); c.height=Math.round(h*scale); c.className='reactive '+name
  c.setAttribute('aria-hidden','true')
  document.querySelector(selector)!.append(c)
  const ctx=c.getContext('2d')!
  ctx.scale(c.width/w,c.height/h)
  return ctx
}

export class Spectrum {
  private fft:AnalyserNode
  private energy=blank()
  private freq:Float32Array<ArrayBuffer>
  private time:Float32Array<ArrayBuffer>
  private bins:{from:number;to:number;hz:number}[]
  private readonly floors=new Float32Array(48)
  private last=0
  constructor(source:AudioNode) {
    this.fft=source.context.createAnalyser()
    this.fft.fftSize=2048
    this.fft.smoothingTimeConstant=0.43
    this.freq=new Float32Array(this.fft.frequencyBinCount)
    this.time=new Float32Array(this.fft.fftSize)
    const step=this.fft.context.sampleRate/this.fft.fftSize
    this.bins=Array.from({length:48},(_,k)=>{
      const from=Math.max(1,Math.round(40*335**(k/48)/step))
      const to=Math.min(this.freq.length,Math.max(from+1,Math.round(40*335**((k+1)/48)/step)))
      return {from,to,hz:from*step}
    })
    source.connect(this.fft)
  }

  private readonly window=Float32Array.from({length:2048},(_,i)=>.5-.5*Math.cos(2*Math.PI*i/2048))
  private readonly input=new Float32Array(2048)
  read(now:number,direct?:(time:Float32Array)=>boolean) {
    if(direct?.(this.time)) {
      // A 48 kHz view of the driver's rendered frames, only while visible.
      // The meter cannot modify the source or start another output stream.
      for(let i=0;i<2048;i++)this.input[i]=this.time[i]*this.window[i]
      const bins=fft(this.input)
      for(let i=0;i<this.freq.length;i++){
        const {real,imag}=bins[i]
        this.freq[i]=10*Math.log10((real*real+imag*imag)/(1024*1024)+1e-15)
      }
    } else {
      this.fft.getFloatFrequencyData(this.freq)
      this.fft.getFloatTimeDomainData(this.time)
    }
    const e=this.energy
    const init=!this.last || now-this.last>350
    const dt=Math.max(0,Math.min((now-this.last)/1000,.09))
    this.last=now
    const follow=(prev:number,target:number,up=.044,down=.23)=>
      prev+(target-prev)*(1-Math.exp(-dt/(target>prev?up:down)))
    let rms=0
    for (const v of this.time) rms+=v*v
    const level=Math.sqrt(rms/this.time.length)
    const gate=clamp((level-.00018)/.006)
    e.loud=follow(e.loud,Math.min(1,Math.sqrt(level*4.8))*gate)
    let bass=0,mid=0,high=0,attack=0
    for(let k=0;k<48;k++) {
      const {from,to,hz}=this.bins[k]
      let db=-Infinity
      for(let i=from;i<to;i++) db=Math.max(db,this.freq[i])
      const value=clamp((db+79+0.17*k)/65)*gate
      // A moving floor for each band lets a kick or a strum lift the rim
      // even if the loudest bass bin is already at the display ceiling.
      // Only use rises in audible bands. Re-seed after a background gap.
      const strength=Math.min(1.3,value>0?(db+79+.17*k)/65*gate:0)
      const rise=init?0:clamp((strength-this.floors[k]-.035)*4.4)*clamp(value*1.45)
      this.floors[k]=init?strength:follow(this.floors[k],strength,.17,.24)
      e.rises[k]=follow(e.rises[k],rise,.019,.11)
      attack=Math.max(attack,rise*(hz<175?1:hz<2200?.72:.46))
      e.bands[k]=follow(e.bands[k],value**1.5,.024,.15)
      if (hz<175) bass=Math.max(bass,value)
      else if (hz<2200) mid=Math.max(mid,value)
      else high=Math.max(high,value)
    }
    e.hit=follow(e.hit,attack,.018,.104)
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

export function connectMotion(node:AudioNode,direct?:(time:Float32Array)=>boolean) {
  const spectrum=new Spectrum(node)
  const handheld=android||matchMedia('(pointer:coarse) and (max-width:745px)').matches
  const glints=new Glints(),rim=new RimClock(android)
  const lights=document.getElementById('starlight')!.style
  const cover=document.getElementById('discArt')!
  const detailView=document.getElementById('detail')!
  let turn:Animation|undefined,turnRate=0
  // The browser can sample the rotation at native display cadence without
  // waking JS, running an FFT or repainting every RGB mask at that cadence.
  function spin(mix:number) {
    const rate=Math.round(mix*24)/24
    if(rate===turnRate)return
    if(!rate) {
      turn?.pause()
      turnRate=0
      return
    }
    if(!turn) {
      turn=cover.animate([{transform:'rotate(0deg)'},{transform:'rotate(360deg)'}],
        {duration:28000,iterations:Infinity})
    } else if(!turnRate)turn.play()
    turn.updatePlaybackRate(rate)
    turnRate=rate
  }
  const record=document.querySelector<HTMLElement>('.record')!.style
  const sleeve=document.querySelector<HTMLElement>('.sleeve')!
  const backdrop=document.querySelector<HTMLElement>('.backdrop')!.style
  // Keep CSS geometry and stroke positions in the original coordinate system.
  const wide=makeCanvas('.collection','soundField',940,296,handheld ? .5 : 1)
  const ring=makeCanvas('.record','soundRing',800,800,handheld ? .72 : 1)
  const mini=makeCanvas('.miniCover','soundMini',110,110,handheld ? .8 : 1)
  const colors=Array.from({length:360},(_,i)=>'hsla('+i+',100%,77%,.94)')
  const points=new Map<number,{x:number;y:number;idx:number;frac:number;hue:number}[]>()
  function spokes(count:number) {
    let values=points.get(count)
    if(!values) {
      values=Array.from({length:count},(_,j)=>{
        const angle=j/count*TAU,bin=Math.abs((j*4/count)%2-1)*46,idx=Math.floor(bin)
        return {x:Math.cos(angle),y:Math.sin(angle),idx,frac:bin-idx,hue:j*360/count}
      })
      points.set(count,values)
    }
    return values
  }
  const clock=new FrameClock(),styles=new FrameClock(),budget=new PaintBudget()
  const root=document.documentElement
  const body=document.body
  const reduced=matchMedia('(prefers-reduced-motion: reduce)')
  let quiet=reduced.matches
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
  let lastSignal=idle,delay=0,hasRim=true
  let modal:HTMLDialogElement|null=null
  function allowed(){
    return foreground() && root.dataset.power!=='low' &&
      root.dataset.motion!=='0' && !quiet
  }
  function draw(raw:Energy,playing:boolean,dt:number,styleFrame=true) {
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
    spin(!modal && detail && !dark && !paper ? mix : 0)
    if(modal) {
      if(tech&&hasRim)rim.update(live,ease.speed)
      return
    }
    if(styleFrame || !live) {
      const energy=e.loud.toFixed(3),kick=(e.bass*.42+e.hit*.58).toFixed(3),response=mix.toFixed(4)
      glints.update(tech && allowed(),playing?e.loud:0,e.treble,rim)
      body.classList.toggle('reacting',live)
      if(tech && live && !body.classList.contains('heard'))body.classList.add('heard')
      if(tech)rim.update(live,ease.speed)
      if(!handheld||tech) {
        lights.setProperty('--energy',energy)
        lights.setProperty('--kick',kick)
      }
      if(detail) {
        record.setProperty('--kick',kick)
        record.setProperty('--energy',energy)
        record.setProperty('--response',response)
        backdrop.setProperty('--energy',energy)
      } else {
        mini.canvas.style.setProperty('--response',response)
        if(fieldVisible)wide.canvas.style.setProperty('--response',response)
        if(sleeveVisible) {
          sleeve.style.setProperty('--kick',kick)
          sleeve.style.setProperty('--energy',energy)
        }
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
          for (let j=0;j<=188;j+=handheld?2:1) {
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
        const segments=handheld?96:160
        for (let i=0;i<39;i++) {
          ring.strokeStyle='#161a19d8';ring.lineWidth=1.35;ring.beginPath()
          for(let j=0;j<=segments;j++) {
            const a=TAU*j/segments
            const wave=(272-i*4.07)+(27+e.bass*39-i*.37)*Math.sin(4*a-i*.13+e.phase*.3)
              +(14+32*e.middle)*Math.cos(2*a+i*.157-e.phase*.34)
              + e.treble*14*Math.sin(11*a+e.phase*1.51)+e.hit*29
            // Soft knee below the narrow mobile viewport, even at 150%.
            const radial=wave>330?330+34*Math.tanh((wave-330)/34):Math.max(26,wave)
            ring.lineTo(400+Math.cos(a)*radial,400+Math.sin(a)*radial)
          }
          ring.closePath();ring.stroke()
        }
      } else if (dark) {
        for(let i=0;i<48;i++){
          const h=3+Math.min(170,amount*(e.bands[i]*118+e.rises[i]*47))
          ring.fillStyle='rgba(137,249,222,'+(.4+e.bands[i]*.56)+')'
          ring.fillRect(88+i*13.08,692-h,6,h)
        }
      } else {
        ring.lineCap='round'
        const count=handheld?(tech?128:96):(tech?192:144)
        // Canvas widths are 138%, 119%, 132% of the record respectively.
        // The spoke feet stay just clear of the artwork's animated edge.
        const r=(tech?296:paper?326:308)+Math.min(1,e.hit)*6
        ring.lineWidth=tech?3.6:3.1
        if(!tech)ring.strokeStyle=paper?'#8b3e2466':'#fff'
        for(const {x,y,idx,frac,hue} of spokes(count)) {
          const value=e.bands[idx]+(e.bands[idx+1]-e.bands[idx])*frac
          const rise=e.rises[idx]+(e.rises[idx+1]-e.rises[idx])*frac
          // Reserve the outer tips for accents, including at high volume.
          const length=value*(.66+.12*value)+rise*.32+raw.hit*.09*value
          const size=1.8+(394-r)*Math.min(1,length*amount)
          if(tech)ring.strokeStyle=colors[Math.floor(hue+e.angle)%360]
          else if(!paper)ring.globalAlpha=.23+value*.48
          ring.beginPath()
          ring.moveTo(400+r*x,400+r*y)
          ring.lineTo(400+(r+size)*x,400+(r+size)*y)
          ring.stroke()
        }
        ring.globalAlpha=1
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
  function stopFrame() {
    clock.reset()
    styles.reset()
    clearTimeout(delay)
    cancelAnimationFrame(ticket)
    delay=ticket=last=0
  }
  function requestFrame() {
    delay=0
    ticket=requestAnimationFrame(frame)
  }
  function frame(now:number) {
    ticket=0
    if(!allowed() || (modal && (!hasRim||root.dataset.theme!=='prism')))return
    const detail=body.classList.contains('expanded')
    const rate=budget.rate(now,handheld,detail,!!modal,body.classList.contains('swipingPlayer'))
    if(clock.due(now,rate)) {
      const start=performance.now()
      const elapsed=last?now-last:1000/rate
      last=now
      if(active) {
        lastSignal=spectrum.read(now,direct)
        relay(lastSignal)
      }
      // CSS masks, glints and large shadows retain a separate low budget.
      const updateStyles=styles.due(now,Math.min(rate,handheld?15:30))
      draw(lastSignal,active||mirrored,Math.min(.075,elapsed/1000),updateStyles)
      budget.sample(now,rate,elapsed,performance.now()-start)
    }
    if(!active && !mirrored && !ease.amount)return
    // Don't poll JS on every display tick while the compositor is spinning.
    const wait=clock.next-performance.now()-12
    if(wait>5)delay=window.setTimeout(requestFrame,wait)
    else requestFrame()
  }
  function wake() {
    if(!ticket && !delay && allowed()) {
      if(!active && !mirrored)last=0
      ticket=requestAnimationFrame(frame)
    }
  }
  function motionState() {
    if(root.dataset.theme!=='prism' || !allowed())rim.stop()
    if(root.dataset.theme==='night'||root.dataset.theme==='paper'||root.dataset.power==='low'||
       root.dataset.motion==='0'||quiet) {
      turn?.cancel()
      turn=undefined
      turnRate=0
    }
    if(!allowed()){
      spin(0)
      stopFrame()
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
  reduced.addEventListener('change',event=>{
    quiet=event.matches
    motionState()
  })
  onForeground(motionState)
  new MutationObserver(changes=>{
    const top=[...document.querySelectorAll<HTMLDialogElement>('dialog[open]')].at(-1)??null
    // The output picker replaces its volume rail in the same open dialog.
    if(top===modal && !changes.some(c=>c.target===top && c.attributeName==='data-audio-page'))return
    modal=top
    spin(0)
    stopFrame()
    hasRim=rim.showOnly(modal)
    if(!hasRim)rim.stop()
    glints.update(false,0,0,rim)
    wake()
  }).observe(body,{subtree:true,attributes:true,attributeFilter:['open','data-audio-page']})
  new MutationObserver(()=>{
    rim.sync()
    if(detailView.hidden)spin(0)
    else budget.transition(performance.now())
    stopFrame()
    wake()
  }).observe(detailView,{attributes:true,attributeFilter:['hidden']})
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
    if(allowed()&&!modal)budget.transition(performance.now())
    stopFrame()
    wake()
  }
}
