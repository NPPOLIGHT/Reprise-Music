import { voiceFor, frameTime } from '../src/transport.ts'
import { TailPatch, positionAt, region } from '../src/loop.ts'

// The expected signal is read by direct sample index. The actual signal is
// rendered by Chromium's audio engine over dozens of non-block-aligned laps.
export async function verify() {
  const results=[]
  for(const rate of [22050,32000,44100,48000,96000]) {
    for(const overlap of [0,18]) {
      const a=Math.floor(rate*.251)+3,b=Math.floor(rate*.736)+5
      const n=b+97*(b-a)+118
      const ctx=new OfflineAudioContext(2,n,rate)
      const buffer=ctx.createBuffer(2,rate,rate)
      const original=[]
      for(let ch=0;ch<2;ch++) {
        const x=buffer.getChannelData(ch)
        for(let i=0;i<x.length;i++)
          x[i]=i<a?-.45+ch*.03:i>=b?.79:.37*Math.sin(i*(.023+.015*ch))+.15*Math.cos(.003*i)
        original.push(x.slice())
      }
      const points=region(a,b,buffer,overlap)
      const patch=new TailPatch()
      patch.apply(buffer,points)
      const expected=[0,1].map(i=>buffer.getChannelData(i).slice())
      const source=voiceFor(ctx,buffer,points)
      source.connect(ctx.destination)
      source.start(0)
      const audio=await ctx.startRendering()
      let maximum=0,wrong=0,step=0,unrestored=0
      patch.restore()
      for(let ch=0;ch<2;ch++) {
        const y=audio.getChannelData(ch)
        const saved=buffer.getChannelData(ch)
        for(let i=0;i<n;i++) {
          const error=Math.abs(y[i]-expected[ch][positionAt(0,i,points)])
          maximum=Math.max(maximum,error)
          if (error>.00001) wrong++
        }
        for(let i=0;i<saved.length;i++) if (saved[i]!==original[ch][i]) unrestored++
        step=Math.max(step,Math.abs(y[b]-y[b-1]))
      }
      results.push({rate,overlap,frames:n,maximum,wrong,unrestored,step})
    }
  }
  // Exercise arbitrary endpoints with a high-contrast, nonperiodic waveform.
  let tested=0,wrong=0,maxError=0
  for (const rate of [32000,44100,48000,96000]) {
    const count=36, length=rate
    const render=new OfflineAudioContext(1,count*length,rate)
    const y=render.createBuffer(1,rate,rate)
    const x=y.getChannelData(0)
    for(let i=0;i<x.length;i++) x[i]=((i*2347)%457)/230-1
    const ref=x.slice()
    const tests=[]
    for(let i=0;i<count;i++) {
      const a=(i*8039)%Math.floor(rate*.27)
      const b=i===0?rate:Math.floor(rate*.62)+(i*883)%Math.floor(rate*.3)
      const offset=i%2===0?Math.floor(b*.79):a
      const points=region(a,b,y,0)
      const node=voiceFor(render,y,points)
      node.connect(render.destination)
      node.start(i,frameTime(offset,rate))
      node.stop(i+1)
      tests.push({offset,points})
    }
    const out=(await render.startRendering()).getChannelData(0)
    for (let i=0;i<count;i++) {
      const {offset,points}=tests[i]
      for(let j=0;j<length;j++) {
        const error=Math.abs(out[i*length+j]-ref[positionAt(offset,j,points)])
        if (error>1e-5) wrong++
        maxError=Math.max(maxError,error)
        tested++
      }
    }
  }
  results.push({tested,wrong,maxError})
  return results
}
