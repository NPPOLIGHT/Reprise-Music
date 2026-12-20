import {test} from 'node:test'
import assert from 'node:assert/strict'
import {bands,validCurve,detailedCurve,legacyReserve} from '../src/equalizer.ts'
import {exportBundle,readBundle,commitBundle} from '../src/transfer.ts'

test('legacy bands and headroom survive a half-dB adjustment',()=>{
  const prev=[5,-1,7,4,6]
  const gains=detailedCurve(prev)
  assert.deepEqual(bands.filter((_,i)=>i%2),[80,300,1000,3500,10500])
  assert.deepEqual(gains,[0,5,0,-1,0,7,0,4,0,6])
  gains[0]=0.5
  assert.equal(legacyReserve(prev,gains),22)
  gains[5]-=0.5
  assert.equal(legacyReserve(prev,gains),21.5)
  assert.equal(legacyReserve(prev,Array(10).fill(0)),0)
  assert.ok(validCurve(gains))
  for(const bad of [[1,.5,3,2,0],gains.slice(1),...[12.5,-13,NaN,Infinity,1.25,'1',null].map(x=>[x,...gains.slice(1)])])
    assert.equal(validCurve(bad),false)
})

test('settings bundle carries ten precise gains with a compatible five-band fallback',()=>{
  const cache=new Map()
  globalThis.localStorage={get length(){return cache.size},key:i=>[...cache.keys()][i],
    getItem:k=>cache.get(k)??null,setItem:(k,v)=>cache.set(k,v),removeItem:k=>cache.delete(k)}
  try {
    const base=[1,3,0,0,0]
    const eq=[1,2.5,-3,5,6,-7.5,0,9.5,0,-11]
    cache.set('reprise.eq',JSON.stringify(eq))
    cache.set('reprise.volume','175')
    cache.set('reprise.eqBase',JSON.stringify(base))
    const pack=exportBundle([],[])
    assert.deepEqual(JSON.parse(pack.settings.eq),[3,5,-7,10,-11])
    assert.deepEqual(pack.eq10,eq)
    assert.equal(pack.settings.volume,'100')
    assert.equal(pack.extendedVolume,175)
    for(const invalid of [201,100,151.5,'150',null])
      assert.throws(()=>readBundle(JSON.stringify({...pack,extendedVolume:invalid})))
    const parsed=readBundle(JSON.stringify(pack))
    cache.clear()
    commitBundle(parsed,'merge',false,[])
    assert.equal(cache.has('reprise.eq'),false)
    assert.equal(cache.has('reprise.volume'),false)
    commitBundle(parsed,'merge',true,[])
    assert.equal(cache.get('reprise.volume'),'175')
    assert.deepEqual(JSON.parse(cache.get('reprise.eq')),eq)
    assert.deepEqual(JSON.parse(cache.get('reprise.eqBase')),base)
    assert.throws(()=>readBundle(JSON.stringify({...pack,eq10:[1,2,3,4,5]})))
    const classic=readBundle(JSON.stringify({...pack,eq10:undefined,eqBase:undefined,extendedVolume:undefined}))
    commitBundle(classic,'merge',true,[])
    assert.equal(cache.get('reprise.eq'),pack.settings.eq)
    assert.equal(cache.get('reprise.volume'),'100')
    assert.equal(JSON.parse(cache.get('reprise.eqBase')),null)
  } finally {delete globalThis.localStorage}
})
