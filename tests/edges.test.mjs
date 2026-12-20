import {test} from 'node:test'
import assert from 'node:assert/strict'
import {edges,EdgeMeter,recommend} from '../src/automatic.ts'
import {positionAt,valid} from '../src/loop.ts'
import {PagedAudio} from '../src/stream.ts'

function audio(sampleRate,...channels) {
  const length=channels[0].length
  return {sampleRate,length,duration:length/sampleRate,numberOfChannels:channels.length,
    getChannelData:i=>channels[i]}
}

test('a quiet noise floor and one stray tick can be skipped without cutting a musical rest',()=>{
  const sr=8000
  const x=new Float32Array(12*sr).fill(.0019)
  x[200]=.5
  x.fill(.22,sr,4*sr)
  x.fill(0,4*sr,8*sr)
  x.fill(.18,8*sr,11*sr)
  const data=audio(sr,x),before=x.slice()
  const fallback=edges(data)
  assert.equal(fallback.source,'edges')
  assert.deepEqual(fallback.points,{a:sr*.94,b:sr*11.08,fade:96})
  const {a,b}=fallback.points
  assert.equal(positionAt(0,0,fallback.points),0)
  assert.equal(positionAt(0,sr*6,fallback.points),sr*6)
  assert.equal(positionAt(0,b,fallback.points),a)
  assert.equal(positionAt(0,b+(b-a)*10,fallback.points),a)
  const choice={kind:'match',strong:false,a:sr,b:4*sr,fade:0}
  assert.equal(recommend({data,fallback,choices:[choice]}),fallback)
  assert.equal(recommend({data,fallback,choices:[{...choice,strong:true}]}).source,'match')
  assert.deepEqual(x,before)
})

test('preserve soft music on quiet masters, audible pickups, short breaths and quiet recordings',()=>{
  const sr=8000
  for(const gain of [1,.01,.0001]) {
    const x=new Float32Array(sr*6).fill(.008*gain)
    x.fill(.25*gain,sr,5*sr)
    x.fill(0,0,.22*sr)
    x.fill(0,5.8*sr)
    assert.equal(edges(audio(sr,x)).source,'full')
  }
  for(const x of [new Float32Array(sr*10),new Float32Array(sr*6).fill(.0002),new Float32Array(111)]) {
    assert.equal(edges(audio(sr,x)).source,'full')
  }
  const noise=new Float32Array(sr*6)
  noise.fill(.6,sr,sr+80)
  assert.equal(edges(audio(sr,noise)).source,'full')
})

test('independent edges handle one-sided silence and retain the fade before the soft tail',()=>{
  const sr=8000
  const y=new Float32Array(sr*8).fill(.2)
  for(let i=6*sr;i<8*sr;i++)y[i]=.2*Math.exp(-6*(i/sr-6))
  const fade=edges(audio(sr,y)).points
  assert.equal(fade.a,0)
  assert.ok(fade.b>6.7*sr && fade.b<7*sr)
  assert.equal(fade.fade,0)
  y.fill(0,0,sr)
  y.fill(.2,6*sr)
  assert.deepEqual(edges(audio(sr,y)).points,{a:.94*sr,b:8*sr,fade:96})
})

test('paged analysis measures original stereo before downmix, independent of packet boundaries',async()=>{
  const sr=44100
  const left=new Float32Array(8*sr+127).fill(.0015)
  const right=left.slice()
  for(let i=sr;i<7*sr;i++) {
    left[i]=.24*Math.sin(i*1.2)
    right[i]=(i<2*sr || i>6*sr)?-left[i]:left[i]
  }
  const data=audio(sr,left,right)
  const expected=edges(data)
  assert.equal(expected.source,'edges')
  assert.equal(expected.points.a,.94*sr)
  assert.equal(expected.points.b,Math.round(7.08*sr))
  assert.ok(valid(expected.points,data))
  for(const block of [1024,4608,32768]) {
    let passes=0
    const stream=Object.assign(Object.create(PagedAudio.prototype),data,{
      first:0,peaks:new Float32Array(2100),
      sink:{async *buffers(){
        passes++
        for(let i=0;i<data.length;i+=block)yield {timestamp:i/sr,buffer:audio(sr,
          left.subarray(i,i+block),right.subarray(i,i+block))}
      }}
    })
    const meter=new EdgeMeter(data)
    await stream.overview(new AbortController().signal,undefined,undefined,meter)
    assert.deepEqual(meter.finish(),expected)
    assert.equal(passes,1)
  }
})
