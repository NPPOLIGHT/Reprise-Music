import {TailPatch,positionAt,totalFrames} from '../src/loop.ts'
import {scheduleBuffer} from '../src/transport.ts'
import {PagedAudio,scheduleStream} from '../src/stream.ts'

function wave(ctx,rate) {
  const data=ctx.createBuffer(2,rate*2,rate)
  for(let c=0;c<2;c++){
    const x=data.getChannelData(c)
    for(let i=0;i<x.length;i++) x[i]=.35*Math.sin((c+1)*i*.087)+.23*Math.cos(i*.042)
  }
  return data
}

export async function verifyAdvanced(){
  const results=[]
  for(const sr of [32000,44100,48000,96000]) for(const fade of [0,Math.round(.013*sr)]) {
    const a=Math.round(sr*.249)+3,b=Math.round(sr*.742)+11
    const limit=3,offset=Math.round(a*.75)
    const plan={a,b,fade,limit}
    const frames=totalFrames(offset,sr*2,plan)
    const render=new OfflineAudioContext(2,frames+25,sr)
    const data=wave(render,sr)
    const dry=[0,1].map(i=>data.getChannelData(i).slice())
    const patch=new TailPatch()
    patch.apply(data,plan)
    const mixed=[0,1].map(i=>data.getChannelData(i).slice())
    patch.restore()
    const gain=render.createGain()
    gain.connect(render.destination)
    scheduleBuffer(render,data,gain,patch,offset,plan,undefined,()=>{},0)
    const actual=await render.startRendering()
    const release=b-offset+(limit-1)*(b-a)
    let worst=0,wrong=0
    for(let c=0;c<2;c++) {
      const y=actual.getChannelData(c)
      for(let i=Math.ceil(.02*sr);i<y.length;i++) {
        const expected=i>=frames?0:(i<release?mixed:dry)[c][positionAt(offset,i,plan)]
        const error=Math.abs(expected-y[i])
        if (error>1e-5)wrong++
        worst=Math.max(worst,error)
      }
    }
    results.push({sr,fade,wrong,worst,frames})
  }
  return results
}

export async function segmentedOracle(){
  const results=[]
  for(const sr of [32000,44100,48000,96000]) for(const fade of [0,Math.round(.013*sr)]) {
    const start=Math.ceil(.045*sr)
    const block=Math.round(.47*sr)+71
    // Both the pre-roll and the tail overlap run across a page boundary.
    const r={a:block+17,b:2*block+101,fade,limit:3}
    const count=totalFrames(0,sr*2,r)
    const ctx=new OfflineAudioContext(2,start+count+10,sr)
    const data=wave(ctx,sr)
    // Stress discontinuous source edits immediately before the loop head.
    for(let c=0;c<2;c++)data.getChannelData(c).fill(.88,r.a-25,r.a)
    const patch=new TailPatch()
    patch.apply(data,r)
    const mixed=[0,1].map(c=>data.getChannelData(c).slice())
    patch.restore()
    const mock={__proto__:PagedAudio.prototype,numberOfChannels:2,sampleRate:sr,length:data.length,block,page:async i=>{
      const buf=ctx.createBuffer(2,Math.min(block,data.length-i*block),sr)
      for(let c=0;c<2;c++)buf.copyToChannel(data.getChannelData(c).subarray(i*block,i*block+buf.length),c)
      return buf
    }}
    const target=ctx.createGain();target.connect(ctx.destination)
    let last
    scheduleStream(ctx,mock,target,0,r,undefined,()=>{},err=>last=err)
    await new Promise(done=>setTimeout(done,65))
    if(last)throw last
    const actual=await ctx.startRendering()
    let worst=0,wrong=0
    for(let c=0;c<2;c++){
      const x=data.getChannelData(c),y=actual.getChannelData(c)
      for(let i=Math.ceil(.01*sr);i<count;i++) {
        const signal=i<r.b+(r.limit-1)*(r.b-r.a)?mixed[c]:x
        const err=Math.abs(y[i+start]-signal[positionAt(0,i,r)])
        if(err>1e-5)wrong++
        worst=Math.max(worst,err)
      }
    }
    results.push({sr,fade,wrong,worst,count})
  }
  return results
}
