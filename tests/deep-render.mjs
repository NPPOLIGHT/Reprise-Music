import {scheduleBuffer} from '../src/transport.ts'
import {positionAt,region,TailPatch} from '../src/loop.ts'

// Render *both* transitions. Neither B has been reached at adoption time.
// The source is deliberately non-periodic so even a one-frame error shows.
export async function verifySwitch() {
  const results=[]
  for(const sr of [32000,44100,48000,96000]) {
    const ctx=new OfflineAudioContext(2,sr*9,sr)
    const data=ctx.createBuffer(2,sr*5,sr)
    const gain=ctx.createGain()
    gain.connect(ctx.destination)
    for(let ch=0;ch<2;ch++) {
      const s=data.getChannelData(ch)
      for(let i=0;i<s.length;i++)s[i]=((i*(237+ch*64))%541)/280-1
    }
    const initial=region(0,data.length,data,0)
    const quick=region(sr*.8+2,sr*2+1,data,55)
    const deep=region(sr*.5+5,sr*4+7,data,120)
    const patch=new TailPatch()
    patch.apply(data,deep)
    const ref=[0,1].map(c=>data.getChannelData(c).slice())
    patch.restore()
    const start=128
    const plan=scheduleBuffer(ctx,data,gain,patch,0,initial,undefined,()=>{},start/sr)
    const steps=[quick,deep].map((points,i)=>ctx.suspend(.25+i*.5).then(async()=>{
      if(!plan.adopt(points))throw Error('Early switch refused')
      await ctx.resume()
    }))
    const rendered=await ctx.startRendering()
    await Promise.all(steps)
    let wrong=0
    for(let ch=0;ch<2;ch++) {
      const y=rendered.getChannelData(ch)
      for(let i=start+Math.ceil(.01*sr);i<y.length;i++)
        if(Math.abs(y[i]-ref[ch][positionAt(0,i-start,deep)])>1e-5)wrong++
    }
    results.push({sr,wrong})
  }
  return results
}
