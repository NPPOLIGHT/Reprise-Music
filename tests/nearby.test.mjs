import {test} from 'node:test'
import assert from 'node:assert/strict'
import {nearbyJob} from '../src/nearby.ts'
import {nearbyPoints} from '../src/nearby-score.ts'
import {valid,TailPatch} from '../src/loop.ts'

function phrase(rate) {
  // An independently chosen period, in samples (not whole ms), with changing
  // pitch and asymmetric attacks. Opposite channels cancel in a naïve downmix.
  const period=Math.round(rate*2.391)+5, x=new Float32Array(period*2+rate)
  for(let i=0;i<x.length;i++) {
    const t=(i%period)/rate,am=0.25+0.6*Math.exp(-8*(t%.407))
    x[i]=am*(.6*Math.sin(2*Math.PI*t*(90+t*92))+.35*Math.cos(2*Math.PI*t*463))
  }
  const channels=[x,x.map(z=>-z)]
  const data={sampleRate:rate,length:x.length,numberOfChannels:2,
    copyToChannel:(x,i,start)=>channels[i].set(x,start),
    getChannelData:i=>channels[i],copyFromChannel:(out,ch,start)=>out.set(channels[ch].subarray(start,start+out.length))}
  const a=rate+41,b=a+period,fade=Math.floor(rate*.025)
  return {channels,data,region:{a,b,fade,limit:4}}
}
async function run(data,selection,key) {
  const req=await nearbyJob(data,selection,key,new AbortController().signal,async()=>{})
  const result=req?nearbyPoints(req):[]
  assert.ok(result.length<=3)
  for(const [i,p] of result.entries()) {
    assert.ok(Math.abs(p.frame-selection[key])<=data.sampleRate*.701)
    assert.ok(valid({...selection,[key]:p.frame},data))
    for(const q of result.slice(0,i))assert.ok(Math.abs(p.frame-q.frame)>=data.sampleRate*.045)
  }
  return result
}
for(const rate of [8000,44100,48000,96000])test('Fixed peer and native frame refinement at '+rate,async()=>{
  const {data,region}=phrase(rate)
  for(const key of ['a','b']) {
    const selection={...region,[key]:region[key]+Math.round(rate*(key==='a'?-.23217:.15541))}
    const items=await run(data,selection,key)
    assert.ok(items.length>=2)
    assert.equal(items[0].frame,region[key])
    assert.equal(items[0].match,'wave')
  }
})
test('Selection does not expose a playing crossfade, or transfer the live data',async()=>{
  const {data,region,channels}=phrase(44100)
  const patch=new TailPatch(),before=channels.map(x=>x.slice())
  const s={...region,b:region.b+7521}
  const refs=await run(data,s,'b')
  patch.apply(data,s)
  const live=channels.map(x=>x.slice())
  assert.deepEqual(await run(data,s,'b'),refs)
  assert.deepEqual(channels,live)
  patch.restore()
  assert.deepEqual(channels,before)
})
test('Bounded page reads, same result as contiguous PCM, abort between pages',async()=>{
  const {data,region,channels}=phrase(48000)
  const s={...region,b:region.b-15213}
  const seen=[],block=32768
  const paged={...data,block,withNearbyReader:(_,run)=>run(i=>paged.page(i)),async page(i){
    seen.push(i)
    return {length:Math.min(data.length-i*block,block),copyFromChannel(out,ch,start){
      out.set(channels[ch].subarray(i*block+start,i*block+start+out.length))
    }}
  }}
  assert.deepEqual(await run(paged,s,'b'),await run(data,s,'b'))
  assert.ok(seen.length<=9)
  seen.length=0
  const cache=new Map()
  for(let n=0;n<2;n++) {
    await nearbyJob(paged,s,'b',new AbortController().signal,async()=>{},cache)
    if(n)assert.equal(seen.length,0)
    else assert.ok(seen.length>0)
    seen.length=0
  }
  const c=new AbortController()
  await assert.rejects(nearbyJob(paged,s,'a',c.signal,async()=>{if(seen.length)c.abort()}),
    {name:'AbortError'})
  assert.equal(seen.length,1)
})
test('No movement outside valid A/B limits, no manufactured silence matches',async()=>{
  const {data,channels}=phrase(44100)
  const full={a:0,b:data.length,fade:0}
  for(const k of ['a','b'])await run(data,full,k)
  const shortest={a:0,b:Math.round(data.sampleRate*.25),fade:0}
  assert.deepEqual(await run(data,shortest,'a'),[])
  channels.forEach(x=>x.fill(0))
  for(const k of ['a','b'])assert.deepEqual(await run(data,full,k),[])
})
