import {test} from 'node:test'
import assert from 'node:assert/strict'
import {PcmCache} from '../src/playback-cache.ts'

function audio(length,channels=1,bins=0) {
  return {data:{length,numberOfChannels:channels},peaks:new Float32Array(bins)}
}

test('decoded PCM cache counts channels and waveform bytes and evicts by recency',()=>{
  const cache=new PcmCache(64)
  const a=audio(4,2,2), b=audio(6), c=audio(5)
  cache.put('a',a)
  cache.put('b',b)
  assert.equal(cache.get('a'),a)
  cache.put('c',c)
  assert.equal(cache.get('b'),undefined)
  assert.equal(cache.get('c'),c)
  assert.equal(cache.get('a'),a)
  cache.put('c',audio(7))
  assert.equal(cache.get('a'),undefined)
  cache.put('huge',audio(20))
  assert.equal(cache.get('huge'),undefined)
  assert.equal(cache.get('c').data.length,7)
})

test('replacement removes the old weight and the entry count is bounded',()=>{
  const cache=new PcmCache(1024)
  cache.put('1',audio(200))
  for(let i=1;i<=17;i++)cache.put(String(i),audio(8))
  assert.equal(cache.get('1'),undefined)
  for(let i=2;i<=17;i++)assert.equal(cache.get(String(i)).data.length,8)
  cache.put('2',audio(257))
  assert.equal(cache.get('2'),undefined)
})
