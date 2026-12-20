import assert from 'node:assert/strict'
import {test} from 'node:test'
import {PagedAudio} from '../src/stream.ts'

class Audio {
  constructor(options) {
    Object.assign(this,options)
    this.data=new Float32Array(this.length)
  }
  copyToChannel(y,ch,offset) { this.data.set(y,offset) }
  getChannelData(){ return this.data }
}

test('re-read damaged lossless pages once, never count duplicate samples as coverage',async t=>{
  globalThis.AudioBuffer=Audio
  t.after(()=>{delete globalThis.AudioBuffer})
  const starts=[]
  let good=false
  const source=Object.assign(Object.create(PagedAudio.prototype),{
    length:24000,block:8000,duration:3,sampleRate:8000,numberOfChannels:1,
    first:0,continuous:true,limit:4,reads:new Map(),peaks:new Float32Array(2100),
    sink:{async *buffers(start) {
      starts.push(start)
      const packet=(timestamp,length)=>({timestamp,buffer:new Audio({length,sampleRate:8000})})
      yield packet(1,4000)
      if(good && start<.4)yield packet(1.5,4000)
      else {
        yield packet(1,4000)
        yield packet(1.75,2000)
      }
    }}
  })
  await assert.rejects(source.page(1),/无损音频分段不完整/)
  assert.equal(source.cachedFrames,0)
  assert.equal(starts.length,2)
  assert.ok(starts[1]<starts[0])
  good=true
  const silence=await source.page(1)
  assert.equal(starts.length,4)
  assert.equal(silence.data.every(x=>x===0),true)
  assert.equal(await source.page(1),silence)
  assert.equal(starts.length,4)
})
