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

export function paintWave(peaks:Float32Array, data:{length:number;sampleRate:number}, selection:Region, used:boolean) {
  const a=selection.a/data.length, b=selection.b/data.length
  const canvas=byId<HTMLCanvasElement>('bars')
  const w=canvas.clientWidth, h=canvas.clientHeight
  const dpr=Math.min(devicePixelRatio,3)
  canvas.width=Math.round(w*dpr)
  canvas.height=Math.round(h*dpr)
  const ctx=canvas.getContext('2d')!
  ctx.scale(dpr,dpr)
  const count=Math.max(1,Math.floor(w/(w<450 ? 3.25 : 4)))
  const peak=Math.max(0.01,...peaks)
  const accent=getComputedStyle(canvas).getPropertyValue('--red').trim() || '#e84254'
  for (let j=0;j<count;j++) {
    const t=(j+0.5)/count
    const x=t*w
    let mean=0,n=0
    for (let i=Math.floor(j/count*peaks.length);i<(j+1)/count*peaks.length;i++) {
      mean+=peaks[i]; n++
    }
    const size=Math.max(2,(h-8)*(n?mean/n/peak:0)**0.8)
    ctx.fillStyle=used && t>=a && t<b ? accent : '#8a909f'
    const width=w/count*0.65
    ctx.beginPath()
    if (ctx.roundRect) ctx.roundRect(x-width/2,(h-size)/2,width,size,1.3)
    else ctx.rect(x-width/2,(h-size)/2,width,size)
    ctx.fill()
  }
  byId('scrub').classList.toggle('narrow',(b-a)*w<45)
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
