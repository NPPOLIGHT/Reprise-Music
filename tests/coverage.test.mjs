import {test} from 'node:test'
import assert from 'node:assert/strict'
import {reduce,search,refine,verify,assess,rank} from '../src/analysis.ts'
import {positionAt} from '../src/loop.ts'

function recording(sr,dim=false) {
  // Two copies of a 33 s verse followed by a 2 s pickup and a distinct
  // ending. Only this pickup makes it possible to include both verses.
  const y=new Float32Array(sr*80)
  let seed=42
  const rand=()=>((seed=Math.imul(seed,16807)>>>0)/2**32-.5)
  const pitch=Array.from({length:160},()=>165*2**(Math.floor((rand()+.5)*28)/12))
  for(let i=0;i<y.length;i++) {
    const t=i/sr, u=t%.5,n=Math.floor(t*2)
    y[i]=(.3*Math.sin(u*pitch[n]*2*Math.PI)+rand()*.14)*Math.exp(-5*u)
  }
  y.set(y.slice(10*sr,43*sr),43*sr)
  y.set(y.slice(10*sr,12*sr).map(x=>x*(dim ? .22 : .94)),76*sr)
  return y
}

test('a pickup with a different ending remains auditionable but cannot take over automatic playback',()=>{
  for(const sr of [8000,44100,48000]) {
    const y=recording(sr)
    const matches=search(reduce([y],sr))
    assert.ok(matches.length<=14)
    for(const candidates of [matches.slice(0,3),matches]) {
      const choices=refine(candidates,[y],sr)
      const strict=choices[0]
      assert.equal(strict.tier,'strict')
      assert.equal(strict.method,'wave')
      assert.equal(strict.b-strict.a,33*sr)
      const selected=choices.find(p=>p.method==='pickup')
      assert.ok(selected)
      assert.equal(selected.strong,false)
      assert.equal(selected.continuation,'diverges')
      assert.ok(!['strict','natural'].includes(selected.tier))
      assert.equal(selected.b-selected.a,66*sr)
      assert.ok(selected.a>=10*sr && selected.b<78*sr)
      assert.ok(choices.some(c=>c.strong && c.b-c.a===33*sr))
      assert.equal(positionAt(0,0,selected),0)
      assert.equal(positionAt(0,selected.b,selected),selected.a)
    }
  }
})

test('coverage does not justify jumping to an attenuated or unconfirmed tail',()=>{
  const sampleRate=8000
  const y=recording(sampleRate,true)
  const [pick]=refine(search(reduce([y],sampleRate)),[y],sampleRate)
  assert.ok(pick.strong)
  assert.equal(pick.b-pick.a,33*sampleRate)
  const pair={a:10*sampleRate,b:76*sampleRate,brief:true,similarity:.95,delta:0,
    score:1.6,alignment:1,balanced:1,rhythm:1,texture:1}
  const rated=assess(pair,verify(pair,[y],sampleRate),{length:y.length,sampleRate})
  assert.ok(!rated?.choice.strong)
  if(rated)assert.equal(rank([rated,{choice:pick,score:1}],sampleRate)[0],pick)
})
