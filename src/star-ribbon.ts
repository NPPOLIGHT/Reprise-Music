// Generate two small, seamless textures once. All controls reuse the same
// bitmaps, including the playback rail. Their offsets run on the music clock.
const width=192,height=48,resolution=2
const root=document.documentElement
let ready=false

function maps() {
  if(ready || root.dataset.theme!=='prism')return
  ready=true
  let seed=0x1a5c6bf9
  const random=()=>((seed=(Math.imul(seed,1664525)+1013904223)>>>0)/4294967296)
  const tau=Math.PI*2
  for(const close of [false,true]){
    const tile=document.createElement('canvas')
    const w=tile.width=width*resolution,h=tile.height=height*resolution
    const ctx=tile.getContext('2d')!
    if(!close) {
      // Integer wave counts let the wisps wrap on both axes without a seam.
      const fog=ctx.createImageData(w,h)
      for(let i=0;i<w;i++) for(let j=0;j<h;j++) {
        const x=i/w*tau,y=j/h*tau,k=(j*w+i)*4
        const q=y+.58*Math.cos(2*x)+.25*Math.sin(y+3*x)
        const p=x+.17*Math.sin(q-x)
        const n=.5*Math.sin(p*2+q)+.33*Math.cos(6*p-2*q)+
          .21*Math.sin(p*17+q*3)+.095*Math.sin(q*12-p*29)+.21*(random()-.5)
        const bright=n>.22
        fog.data[k]=bright?208:15
        fog.data[k+1]=bright?221:11
        fog.data[k+2]=bright?255:56
        fog.data[k+3]=Math.min(160,bright?(n-.22)*104:(.22-n)*151)
      }
      ctx.putImageData(fog,0,0)
    }
    ctx.scale(resolution,resolution)
    for(let i=0;i<(close?168:345);i++) {
      const x=random()*width,y=random()*height
      const r=close ? .42+random()**2*.6 : .16+random()*.36
      const peak=close && i%13===0
      const alpha=peak ? 1 : close ? .64+random()*.36 : .34+random()*.5
      // Repeat dots that touch the edge of the tile.
      for(const u of x<3?[x,x+width]:x>width-3?[x,x-width]:[x]) {
        for(const v of y<3?[y,y+height]:y>height-3?[y,y-height]:[y]){
          ctx.fillStyle=i%5===0?'#f0e5ff':'#f9fcff'
          ctx.globalAlpha=alpha
          ctx.beginPath()
          if (peak) {
            ctx.moveTo(u,v-2.45)
            ctx.lineTo(u+.49,v-.47);ctx.lineTo(u+2.12,v)
            ctx.lineTo(u+.49,v+.47);ctx.lineTo(u,v+2.45)
            ctx.lineTo(u-.49,v+.47);ctx.lineTo(u-2.12,v)
            ctx.lineTo(u-.49,v-.47);ctx.closePath()
          } else ctx.arc(u,v,r,0,tau)
          ctx.fill()
        }
      }
    }
    tile.toBlob(image=>{
      if(image)root.style.setProperty(close?'--near-stars':'--far-stars','url("'+URL.createObjectURL(image)+'")')
    })
  }
}
new MutationObserver(maps).observe(root,{attributes:true,attributeFilter:['data-theme']})
maps()
export {}
