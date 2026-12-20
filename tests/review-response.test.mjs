import {test} from 'node:test'
import assert from 'node:assert/strict'
import {reduce} from '../src/analysis.ts'
import {bufferOverview} from '../src/review-buffer.ts'
import {edges} from '../src/automatic.ts'
import {TailPatch} from '../src/loop.ts'
import {peaks} from '../src/wave.ts'

function buffer(sampleRate,layout) {
  const length=9*sampleRate+51
  const channels=[]
  const left=new Float32Array(length)
  for(let i=sampleRate;i<length-sampleRate;i++)left[i]=Math.sin(i*.07)*.14
  channels.push(left)
  if(layout==='stereo')channels.push(left.map((x,i)=>Math.sin(i*.03)*x))
  if(layout==='anti')channels.push(left.map(x=>-1.1*x))
  if(layout==='silent')channels.unshift(new Float32Array(length))
  if(layout==='surround')channels.push(new Float32Array(length),left.map(x=>x*2))
  return {
    length,sampleRate,numberOfChannels:channels.length,
    getChannelData(ch){return channels[ch]},
    copyFromChannel(target,ch,offset){target.set(channels[ch].subarray(offset,offset+target.length))},
    copyToChannel(src,ch,offset){channels[ch].set(src,offset)}
  }
}

test('chunked analysis preserves phase, silent-channel selection, full peaks and edges during a live fade',async()=>{
  for(const [sr,layout] of [[8000,'mono'],[44100,'anti'],[48000,'stereo'],[96000,'silent'],[32000,'surround']]) {
    const data=buffer(sr,layout)
    const channels=Array.from({length:Math.min(2,data.numberOfChannels)},(_,ch)=>data.getChannelData(ch))
    const small=reduce(channels,sr)
    const active=channels.flatMap((x,ch)=>x.some(y=>Math.abs(y)>1e-6)?[ch]:[])
    const fallback=edges(data),original=peaks(data)
    const fade=new TailPatch()
    fade.apply(data,{a:2*sr,b:7*sr,fade:Math.round(sr*.8)})
    const live=peaks(data)
    const result=await bufferOverview(data,new AbortController().signal)
    assert.deepEqual(result.small,small)
    assert.deepEqual(result.peaks,original)
    assert.deepEqual(result.active,active)
    assert.deepEqual(result.fallback,fallback)
    assert.deepEqual(peaks(data),live)
    fade.restore()
  }
})

test('chunked analysis yields to an input task and honours track cancellation',async()=>{
  const c=new AbortController()
  const song=buffer(48000,'stereo')
  const read=song.copyFromChannel.bind(song)
  let reads=0
  song.copyFromChannel=(...args)=>{
    read(...args)
    if(++reads===1) {
      setTimeout(()=>c.abort(),0)
      const t=performance.now()
      while(performance.now()-t<4){} // force a slice even on a fast machine
    }
  }
  await assert.rejects(bufferOverview(song,c.signal),{name:'AbortError'})
  assert.equal(reads,2)
})
