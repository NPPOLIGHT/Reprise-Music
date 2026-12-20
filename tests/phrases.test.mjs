import {test} from 'node:test'
import assert from 'node:assert/strict'
import {search,reduce,refine,verify,assess,reviewSeconds} from '../src/analysis.ts'
import {edges,recommend} from '../src/automatic.ts'
import {scheduleStream} from '../src/stream.ts'
import {positionAt} from '../src/loop.ts'

test('remove a long lead-in of digital silence on loop return only',()=>{
  const sampleRate=8000
  const samples=new Float32Array(160*sampleRate)
  samples.fill(.23,17*sampleRate)
  const choice=edges({sampleRate,length:samples.length,getChannelData:()=>samples,numberOfChannels:1})
  assert.equal(choice.source,'edges')
  assert.equal(choice.points.a,16.94*sampleRate)
  assert.equal(positionAt(0,0,choice.points),0)
  assert.equal(positionAt(0,samples.length,choice.points),choice.points.a)
})
test('do not select a matching waveform that has faded 12 dB',()=>{
  const rate=8000
  const samples=Float32Array.from({length:rate*32},(_,i)=>.31*Math.sin(.11*i)+.22*Math.cos(.21*i))
  const a=rate*5,b=rate*21
  samples.set(samples.slice(a-rate*3,a+rate*3).map(v=>v*.25),b-rate*3)
  const proof=verify({a,b,similarity:.86,score:1,alignment:1,balanced:.9,delta:.3,rhythm:.9,texture:.8},[samples],rate)
  assert.equal(proof.strong,false)
})
function repetition(seconds) {
  const sr=8000,s=new Float32Array(sr*100)
  let seed=91
  const rand=()=>((seed=Math.imul(seed,16807)>>>0)/2**32-.5)
  // Independent note sequence outside the injected repetition. A
  // periodic pitch generator would create several equally legitimate loops.
  const pitch=Array.from({length:200},()=>165*2**(Math.floor((rand()+.5)*26)/12))
  for(let i=0;i<s.length;i++) {
    const t=i/sr, u=t%.5,n=Math.floor(t*2)
    const hz=pitch[n]
    s[i]=(.3*Math.sin(u*hz*2*Math.PI)+rand()*.12)*Math.exp(-5*u)
  }
  s.set(s.slice(26*sr,(26+seconds)*sr).map(v=>v*.92+rand()*.01),68*sr)
  const matches=search(reduce([s],sr))
  return {s,sr,matches,choices:refine(matches,[s],sr)}
}
test('a phrase that branches after 13 seconds stays auditionable only, even from paged stereo windows',()=>{
  const {s,sr,matches,choices}=repetition(13)
  const sameLag=c=>Math.abs(c.b-c.a-42*sr)<3
  assert.ok(choices.some(c=>sameLag(c) && c.continuation==='diverges'))
  assert.ok(!choices.some(c=>c.strong))
  const fallback={source:'edges',points:{a:100,b:s.length-100,fade:0}}
  assert.equal(recommend({choices,fallback}),fallback)
  const before=Math.ceil(sr*reviewSeconds.before),size=before+Math.ceil(sr*reviewSeconds.after)
  const format={sampleRate:sr,length:s.length}
  let checked=0
  for(const m of matches.slice(0,8).filter(sameLag)) {
    const full=assess(m,verify(m,[s],sr),format)
    if(!full)continue
    const pair=new Float32Array(size*2)
    pair.set(s.subarray(m.a-before,m.a-before+size))
    pair.set(s.subarray(m.b-before,m.b-before+size),size)
    const proof=verify({...m,a:before,b:before+size},[pair],sr)
    assert.deepEqual(assess(m,proof,format),full)
    assert.equal(full.choice.continuation,'diverges')
    checked++
  }
  assert.ok(checked>0)
})
test('find the earlier coherent entrance when the loudest match is near the end of the repeat',()=>{
  const {sr,choices}=repetition(18)
  assert.equal(choices[0]?.tier,'strict')
  assert.ok(choices[0].strong)
  assert.ok(Math.abs(choices[0].b-choices[0].a-42*sr)<3)
  assert.ok(choices[0].a>24*sr&&choices[0].b<83*sr)
})
test('a streamed voice can adopt a future B during an in-flight read without rescheduling old audio',async()=>{
  const prior=globalThis.window
  globalThis.window=globalThis
  const calls=[],look={value:0}
  const node=()=>({connect(){},start(...args){calls.push(args)},stop(){},disconnect(){}})
  const ctx={sampleRate:8000,get currentTime(){return look.value},createBufferSource:node}
  const source={sampleRate:8000,length:60*8000,block:8000,page:async()=>({})}
  const gain={gain:{setValueAtTime(){},linearRampToValueAtTime(){}}}
  const errors=[]
  const player=scheduleStream(ctx,source,gain,0,{a:0,b:source.length,fade:0},undefined,()=>{},e=>errors.push(e))
  try{
    assert.equal(player.adopt({a:1,b:7990,fade:0}),false)
    assert.equal(player.adopt({a:2*8000,b:6*8000,fade:0}),true)
    await new Promise(resolve=>setTimeout(resolve,12))
    assert.ok(calls.length>=7)
    for(let k=1;k<calls.length;k++) assert.ok(Math.abs(calls[k][0]-calls[k-1][0]-1)<1e-7)
    assert.equal(player.adopt({a:4000,b:12000,fade:0}),false)
    assert.deepEqual(errors,[])
  }finally{
    player.stop(0)
    globalThis.window=prior
  }
})
