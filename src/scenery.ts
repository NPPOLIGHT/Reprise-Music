import {foreground,onForeground} from './foreground.ts'

// Offline procedural scenery. Rasterize once per theme/size, then animate
// only the opacity of the highlights. Nothing here runs on the audio thread.
const surface=document.createElement('canvas')
const accents=document.createElement('canvas')
surface.id='landscape'
accents.id='starlight'
surface.setAttribute('aria-hidden','true')
accents.setAttribute('aria-hidden','true')
document.body.prepend(surface,accents)
const style=document.createElement('style')
style.textContent=`
body {isolation:isolate}
#landscape,#starlight {position:fixed;inset:0;width:100vw;height:100dvh;z-index:-1;pointer-events:none}
#starlight {opacity:.48}
[data-theme=prism] #landscape {opacity:var(--dust,.78)}
[data-theme=prism] #starlight {opacity:calc(var(--dust,.78)*.81)}
[data-theme=prism] .reacting #starlight {opacity:calc(var(--dust,.78)*(.56 + var(--energy)*.37 + var(--kick)*.07))}
#appearance {border-radius:50%;min-width:32px}
#looks {width:min(355px,92vw);margin:0;inset:78px 3vw auto auto;padding:16px 22px 24px;box-shadow:0 10px 50px #0003;border-radius:15px}
#looks::backdrop {background:#00000010;backdrop-filter:none}
#looks .formLine {min-height:33px}
#looks select {min-width:128px}
#looks #dust {margin-top:5px}
#looks output {font-variant-numeric:tabular-nums;color:var(--red)}
html:not([data-theme=prism]) #dustControls {display:none}
@media (max-width:745px) {#looks {inset:auto 0 0 0;width:100%;border-radius:19px 19px 0 0;}}
.reacting #starlight {opacity:calc(.26 + var(--energy)*.32 + var(--kick)*.085)}
.expanded #library {visibility:hidden}
[data-theme=prism] #detail {background:linear-gradient(180deg,#00000006,#00000009 61%,#03030496)}
[data-theme=prism] #detail:after {background:linear-gradient(0deg,#00000038,transparent 55%)}
[data-theme=prism] .reacting .backdrop,[data-theme=prism] #detail .backdrop {opacity:.025}
[data-theme=prism] aside {background:#070708b2}
[data-theme=prism] .table {background:linear-gradient(#08080a76,#07070880);border-radius:10px}
[data-theme=prism] .song.current {background:linear-gradient(90deg,#18181aca,#111112b0)}
[data-theme=prism] .collection .linesWide {opacity:.7;color:#cbd2d6;filter:none}
[data-theme=prism] .toolbox[open] {background:#101012fa}
[data-theme=prism] .reacting .record {filter:drop-shadow(0 0 calc(3px + var(--kick)*12px) #b8ced32f)}
[data-theme=prism] .timerSwitch button[aria-pressed=true] {background:#222225;color:var(--ink)}
[data-theme=prism] .table .song.current {box-shadow:inset 0 0 0 1px #ffffff0e}
[data-theme=prism] .brand small {color:#a4a7a9}
[data-theme=paper] main,[data-theme=paper] .toolbar,[data-theme=paper] #detail {background:transparent}
[data-theme=paper] aside {background:#f5efdfad}
[data-theme=paper] .expanded #dock {background:linear-gradient(transparent,#f5f0e5e8)}
[data-theme=lines] #detail {background:transparent}
[data-theme=night] #detail {background:linear-gradient(#0814232b,#0c1c2677)}
[data-theme=night] #detail .backdrop {opacity:.12}
[data-theme=night] .table {background:#0b151e67;border-radius:12px}
[data-theme=classic] .toolbar {background:#ffffff78;backdrop-filter:blur(16px)}
[data-theme=classic] aside {background:#f4f6f9bf}
[data-theme=classic] #detail {background:linear-gradient(#102747a6,#152438cd 64%,#0e1827ed)}
[data-theme=classic] #detail .backdrop {opacity:.36}
[data-theme=classic] #detail:after {background:linear-gradient(transparent 63%,#1116236e)}
[data-theme=paper] #library main {background:transparent}
[data-theme=prism] .collection .about {text-shadow:0 1px 6px #010102}
[data-theme=prism] .collection .about button {text-shadow:none}
[data-theme=prism] .table .song.current {background:linear-gradient(90deg,#1c1c20e8,#101013d8)}
[data-theme=prism] .reacting .soundField {filter:none}
[data-theme=prism] #library main {scrollbar-color:#85858766 transparent}
@media (max-width:745px) {
  [data-theme=prism] .toolbar {background:#060607cc;backdrop-filter:blur(18px)}
  [data-theme=night] .toolbar {background:#0d1a24c9;backdrop-filter:blur(18px)}
  [data-theme=paper] .toolbar {background:#f5efdfcc;backdrop-filter:blur(18px)}
}
@media (prefers-reduced-motion:reduce) {#starlight {opacity:calc(var(--dust,.78)*.72)!important}}
`
document.head.append(style)

// Orientation and keyboard changes in the precision editor can generate many
// intermediate viewports. Keep the current backdrop until the player is visible.
const editor=document.querySelector<HTMLDialogElement>('#custom')
let lastSize=''
function sky() {
  if(!foreground() || editor?.open)return
  const theme=document.documentElement.dataset.theme
  const size=[theme,innerWidth,innerHeight,devicePixelRatio].join('/')
  if(size===lastSize)return
  lastSize=size
  let seed=0x8191af
  function random() {
    seed=(Math.imul(seed,1664525)+1013904223)>>>0
    return seed/4294967296
  }
  const ratio=Math.min(2,devicePixelRatio,2000/innerWidth,1640/innerHeight)
  const w=surface.width=accents.width=Math.max(1,Math.round(innerWidth*ratio))
  const h=surface.height=accents.height=Math.max(1,Math.round(innerHeight*ratio))
  const c=surface.getContext('2d')!, lights=accents.getContext('2d')!
  function star(x:number,y:number,r:number,bright:boolean,color:string) {
    const g=bright?lights:c
    if (bright || r>1.18*ratio) {
      const halo=g.createRadialGradient(x,y,0,x,y,9*r)
      halo.addColorStop(0,'#eefaff')
      halo.addColorStop(.15,color+'b8')
      halo.addColorStop(.38,color+'32')
      halo.addColorStop(1,color+'00')
      g.fillStyle=halo;g.fillRect(x-9*r,y-9*r,18*r,18*r)
      if(bright) {
        g.beginPath()
        g.moveTo(x,y-r*8);g.lineTo(x+.65*r,y-.65*r)
        g.lineTo(x+r*6,y);g.lineTo(x+.65*r,y+.65*r)
        g.lineTo(x,y+8*r);g.lineTo(x-.65*r,y+.65*r)
        g.lineTo(x-r*6,y);g.lineTo(x-.65*r,y-.65*r)
        g.closePath();g.fillStyle='#f2faff';g.fill()
      }
    }
    g.fillStyle=color
    g.beginPath();g.arc(x,y,r,0,2*Math.PI);g.fill()
  }
  if (theme==='prism') {
    const dust=document.createElement('canvas')
    const dw=dust.width=Math.min(w,1160), dh=dust.height=Math.min(h,940)
    const dc=dust.getContext('2d',{willReadFrequently:true})!
    // Native image interpolation sums independent octaves of spatial noise.
    const octave=document.createElement('canvas')
    for(let i=0;i<7;i++) {
      const nx=octave.width=9*(1<<i),ny=octave.height=8*(1<<i)
      const o=octave.getContext('2d')!
      const field=o.createImageData(nx,ny)
      for(let j=0;j<field.data.length;j+=4) {
        field.data[j]=random()*255;field.data[j+1]=random()*255;field.data[j+2]=random()*255;field.data[j+3]=255
      }
      o.putImageData(field,0,0)
      dc.globalAlpha=i===0?1:[1,.52,.42,.32,.28,.15,.09][i]
      dc.drawImage(octave,0,0,dw,dh)
    }
    const data=dc.getImageData(0,0,dw,dh)
    const pixels=data.data
    const axis=(x:number)=>.715-.64*x+.068*Math.cos(x*6+1)
    for(let y=0;y<dh;y++) for(let x=0;x<dw;x++) {
      const u=x/dw,v=y/dh,k=(x+y*dw)*4
      const warp=(pixels[k+2]-127)/500
      const density=(pixels[k]-80)/101
      const dust=(pixels[k+1]-128)/77
      const distance=v-axis(u)+warp
      const band=Math.exp(-distance*distance*54)
      const haze=Math.exp(-distance*distance*7)
      const streak=1-.86*Math.exp(-((distance+dust*.053)**2)*1320)
      const clouds=Math.max(0,density+0.05)*band*streak
      const silver=2.4+(random()-.5)*2.1+haze*3.4+clouds*(24+4*dust)
      pixels[k]=silver
      pixels[k+1]=silver+.45
      pixels[k+2]=silver+1.5
    }
    dc.putImageData(data,0,0)
    c.drawImage(dust,0,0,w,h)
    const count=Math.min(4100,Math.floor(innerWidth*innerHeight/725))
    const shades=['#e7ecf3','#dcdfe1','#fcfcf6','#d5dae2','#f1f1f4','#e1e1e1']
    for(let i=0;i<count*2;i++){
      const x=random(), clustered=i>=count
      const y=clustered?axis(x)+(random()+random()+random()-1.5)*.22:random()
      const big=!clustered && random()>.992
      const r=ratio*(big ? .97+random()*.48 : .38+random()**5*(clustered ? .63 : .79))
      c.globalAlpha=(.39+random()*.59)*(clustered ? .9 : 1)
      star(x*w,y*h,r,big,shades[i%shades.length])
    }
    c.globalAlpha=1
  } else if (theme==='night') {
    const horizon=h*.65
    const gradient=c.createLinearGradient(0,0,0,h)
    gradient.addColorStop(0,'#080f1c');gradient.addColorStop(.64,'#245063')
    gradient.addColorStop(.65,'#386675');gradient.addColorStop(.651,'#152d40');gradient.addColorStop(1,'#081623')
    c.fillStyle=gradient;c.fillRect(0,0,w,h)
    for(let k=0;k<310;k++) star(w*random(),horizon*random(),ratio*(.17+random()*.63),k%36===0,'#acdadb')
    const moon=w*.78
    const glow=c.createRadialGradient(moon,h*.222,1,moon,h*.222,w*.23)
    glow.addColorStop(0,'#d2ffe5c5');glow.addColorStop(.12,'#88fff437');glow.addColorStop(1,'#91e4ff00')
    c.fillStyle=glow;c.fillRect(0,0,w,horizon)
    c.fillStyle='#cdf6eabf'
    c.beginPath();c.arc(moon,h*.222,Math.min(w,h)*.031,0,Math.PI*2);c.fill()
    for(let i=0;i<2000;i++) {
      const x=random()*w, depth=random(), y=horizon+depth*h*.35
      c.fillStyle=Math.abs(x-moon)<w*random()*.082?'#baf6fe4f':'#87c9e01b'
      c.fillRect(x,y,(4+depth*28)*ratio*random(),ratio*(.25+depth*1.1))
    }
    for(let i=0;i<32;i++) {
      c.strokeStyle='#67b5c135';c.lineWidth=.8*ratio;c.beginPath()
      for(let j=0;j<=90;j++) c.lineTo(w*j/90,h*(.72+i*.009+Math.sin(j*.13+i*.14)*.03+Math.cos(j*.23+i*.1)*.009))
      c.stroke()
    }
  } else if (theme==='paper') {
    const grain=c.createImageData(w,h)
    for(let j=0;j<grain.data.length;j+=4) {
      const d=(random()+random()-1)*16
      grain.data[j]=247+d;grain.data[j+1]=241+d;grain.data[j+2]=226+d;grain.data[j+3]=255
    }
    c.putImageData(grain,0,0)
    c.strokeStyle='#87644518';c.lineWidth=ratio*.6
    for(let k=0;k<w*h/780;k++) {
      const x=random()*w, y=random()*h
      c.beginPath();c.moveTo(x,y);c.lineTo(x+random()*6,y+random()*4-2);c.stroke()
    }
  } else if (theme==='lines') {
    c.lineWidth=.7*ratio
    c.strokeStyle='#48565220'
    for(let i=0;i<49;i++){
      c.beginPath()
      for(let j=0;j<=160;j++){
        const t=j/160
        c.lineTo(w*t,h*(.95+Math.sin(t*7+i*.025)*.088+Math.cos(t*11)*.055-i*.005))
      }
      c.stroke()
    }
  } else {
    const grad=c.createLinearGradient(0,0,0,h*.66)
    grad.addColorStop(0,'#e5edf9');grad.addColorStop(.5,'#fff4f1');grad.addColorStop(1,'#ffffff')
    c.fillStyle=grad;c.fillRect(0,0,w,h)
    for (let j=0;j<360;j++) {
      const x=random()*w, y=h*(.2+.08*Math.sin(6*x/w)+random()*.28)
      c.beginPath();c.ellipse(x,y,w*(.04+random()*.09),h*(.008+random()*.042),-.04,0,2*Math.PI)
      c.fillStyle='#ffffff26';c.fill()
    }
  }
}
let scheduled=0
function update() {clearTimeout(scheduled);scheduled=window.setTimeout(sky,85)}
new MutationObserver(update).observe(document.documentElement,{attributes:true,attributeFilter:['data-theme']})
window.addEventListener('resize',update)
editor?.addEventListener('close',update)
onForeground(visible=>{if(visible)update();else clearTimeout(scheduled)})
sky()
export {}
