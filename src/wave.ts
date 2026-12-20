import { byId, time } from './ui.ts'
import type { Region } from './loop.ts'

export function peaks(data:AudioBuffer) {
  const output = new Float32Array(Math.min(data.length,2100))
  for (let ch=0; ch<data.numberOfChannels; ch++) {
    const x=data.getChannelData(ch)
    for (let j=0;j<output.length;j++) {
      let max=output[j]
      const from=Math.floor(j*data.length/output.length)
      const to=Math.floor((j+1)*data.length/output.length)
      for (let i=from;i<to;i++) max=Math.max(max,Math.abs(x[i]))
      output[j]=max
    }
  }
  return output
}

// A stream can fill its peak bins in place. A snapshot keeps the single
// cached path valid even when the same array acquires new samples.
let cached:{w:number;h:number;samples:Float32Array;path:Path2D}|undefined
function outline(peaks:Float32Array,w:number,h:number) {
  if (cached && cached.w===w && cached.h===h && peaks.length===cached.samples.length) {
    const {samples,path}=cached
    let i=0
    while (i<peaks.length && peaks[i]===samples[i])i++
    if(i===peaks.length)return path
  }
  const path=new Path2D()
  const count=Math.max(1,Math.floor(w/(w<450 ? 3.25 : 4)))
  const peak=Math.max(0.01,...peaks)
  const width=w/count*0.65
  for (let j=0;j<count;j++) {
    const x=(j+0.5)*w/count
    let mean=0,n=0
    for (let i=Math.floor(j/count*peaks.length);i<(j+1)/count*peaks.length;i++) {
      mean+=peaks[i]; n++
    }
    const size=Math.max(2,(h-8)*(n?mean/n/peak:0)**0.8)
    if (path.roundRect) path.roundRect(x-width/2,(h-size)/2,width,size,1.3)
    else path.rect(x-width/2,(h-size)/2,width,size)
  }
  cached={w,h,samples:peaks.slice(),path}
  return path
}

export function paintWave(peaks:Float32Array, data:{length:number;sampleRate:number}, selection:Region, used:boolean) {
  const a=selection.a/data.length, b=selection.b/data.length
  const canvas=byId<HTMLCanvasElement>('bars')
  const w=canvas.clientWidth, h=canvas.clientHeight
  const dpr=Math.min(devicePixelRatio,3)
  const width=Math.round(w*dpr),height=Math.round(h*dpr)
  if(canvas.width!==width)canvas.width=width
  if(canvas.height!==height)canvas.height=height
  const ctx=canvas.getContext('2d')!
  ctx.setTransform(dpr,0,0,dpr,0,0)
  ctx.clearRect(0,0,w+1,h+1)
  const gray='#8a909f'
  if (used) {
    const accent=getComputedStyle(canvas).getPropertyValue('--red').trim() || '#e84254'
    const fill=ctx.createLinearGradient(0,0,w,0)
    fill.addColorStop(a,gray)
    fill.addColorStop(a,accent)
    fill.addColorStop(b,accent)
    fill.addColorStop(b,gray)
    ctx.fillStyle=fill
  } else ctx.fillStyle=gray
  ctx.fill(outline(peaks,w,h))
  const gap=byId('custom').classList.contains('precision')?60:45
  byId('scrub').classList.toggle('narrow',(b-a)*w<gap)
  byId('markA').style.left=a*100+'%'
  byId('markB').style.left=b*100+'%'
  byId('shade').style.left=a*100+'%'
  byId('shade').style.right=(1-b)*100+'%'
  byId('scrub').classList.toggle('inactive',!used)
  byId('markA').setAttribute('aria-label','循环起点 A '+time(selection.a/data.sampleRate,true))
  byId('markB').setAttribute('aria-label','循环终点 B '+time(selection.b/data.sampleRate,true))
}
export function frameAt(e:PointerEvent,length:number) {
  const rect=byId('wave').getBoundingClientRect()
  return Math.round(length*Math.max(0,Math.min(1,(e.clientX-rect.left)/rect.width)))
}
