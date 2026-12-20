import {test} from 'node:test'
import assert from 'node:assert/strict'
import {TailPatch,dryChannel,maxFade,positionAt,previewWindow,region,valid} from '../src/loop.ts'
import {active,mergeProfiles} from '../src/profiles.ts'
import {readBundle} from '../src/transfer.ts'
import {PagedAudio,segmentAt} from '../src/stream.ts'

test('long blends still fit pre-roll, one quarter of the period and the PCM window budget',()=>{
  const range={a:48000*10,b:48000*32}
  const f={length:48000*40,sampleRate:48000,numberOfChannels:2}
  assert.equal(maxFade(range,f),144000)
  assert.equal(maxFade({...range,a:12000},f),12000)
  assert.equal(maxFade({...range,b:range.a+48000*6+3},f),72000)
  assert.equal(maxFade({...range,a:0},f),0)
  assert.equal(region(range.a,range.b,f).fade,1200)
  assert.equal(region(range.a,range.b,f,4000).fade,144000)
  assert.equal(valid({...range,fade:144001},f),false)
  const high={length:192000*40,sampleRate:192000,numberOfChannels:8}
  const end={a:192000*10,b:192000*32}
  assert.equal(maxFade(end,{...high,numberOfChannels:2}),3*192000)
  assert.equal(maxFade(end,high)*high.numberOfChannels*4,6*1024**2)
})

test('old presets survive merging a long transition, which keeps its duration at another rate',()=>{
  const id='reprise.v1.'+'f'.repeat(64)
  const selection={a:5*48000,b:22*48000,fade:102000,limit:2}
  const preset={name:'新',selection,rate:48000}
  const read=p=>readBundle(JSON.stringify({schema:'reprise/2',songs:{
    [id]:{selected:p.name,presets:[p],shift:0}
  },settings:{},likes:[],lists:[]})).songs[id]
  const next=read(preset)
  const old=read({...preset,name:'旧',selection:{...selection,fade:12000}})
  const merged=mergeProfiles(old,next)
  assert.equal(merged.selected,old.selected)
  assert.deepEqual(merged.presets,[old.presets[0],preset])
  assert.deepEqual(mergeProfiles(merged,next),merged)
  assert.deepEqual(active(next,{sampleRate:44100,length:30*44100}),
    {a:5*44100,b:22*44100,fade:Math.round(2.125*44100),limit:2})
  assert.throws(()=>read({...preset,selection:{...selection,fade:3*48000+1}}))
})

class TestBuffer {
  constructor(format) {
    Object.assign(this,format)
    this.channels=Array.from({length:this.numberOfChannels},()=>new Float32Array(this.length))
  }
  getChannelData(c){return this.channels[c]}
  copyFromChannel(v,c,start){v.set(this.channels[c].subarray(start,start+v.length))}
  copyToChannel(v,c,start){this.channels[c].set(v,start)}
}

test('a multi-page stereo transition renders like a full buffer and leaves the final pass dry',async t=>{
  globalThis.AudioBuffer=TestBuffer
  t.after(()=>{delete globalThis.AudioBuffer})
  const sr=48000,block=32768
  const f={length:sr*20,sampleRate:sr,numberOfChannels:2}
  const r={...region(4*sr+23,18*sr+11,f,2125),limit:2}
  const data=new TestBuffer(f)
  const dry=data.channels.map((x,c)=>{
    for(let i=0;i<x.length;i++)x[i]=.7*Math.sin(i*(.017+c*.003))
    return x.slice()
  })
  const patch=new TailPatch()
  patch.apply(data,r)
  const calls=[]
  const paged=Object.assign(Object.create(PagedAudio.prototype),f,{block,page:async i=>{
    calls.push(i)
    const buf=new TestBuffer({...f,length:Math.min(f.length-i*block,block)})
    dry.forEach((x,c)=>buf.copyToChannel(x.subarray(i*block,i*block+buf.length),c,0))
    return buf
  }})
  for(const vividChannels of [0,6]){
    calls.length=0
    Object.defineProperty(paged,'vividChannels',{value:vividChannels,configurable:true})
    const buffer=await paged.seam(r)
    if(vividChannels){
      // One seek from B to A, never back and forth per decoder page.
      assert.equal(calls.filter((x,i)=>i>0&&calls[i-1]+1!==x).length,1)
    }
    data.channels.forEach((x,c)=>{
      assert.deepEqual(buffer.getChannelData(c),x.subarray(r.b-r.fade,r.b))
      assert.equal(x[r.b-1],dry[c][r.a-1])
      assert.deepEqual(dryChannel(data,c,r.b-r.fade,r.fade),dry[c].subarray(r.b-r.fade,r.b))
    })
  }
  for(const after of [4,16]){
    const {start,frames}=previewWindow(r,f,after)
    assert.ok(start<r.b-r.fade)
    assert.equal(positionAt(start,4*sr,r),r.a)
    assert.equal(frames,4*sr+Math.min(after*sr,r.b-r.a))
  }
  for(let pass=0;pass<=r.limit;pass++){
    const offset=pass*(r.b-r.a)
    let cursor=r.b-r.fade
    while(cursor<r.b){
      const chunk=segmentAt(0,offset+cursor,data.length,block,r)
      assert.equal(chunk.start,cursor)
      assert.equal(chunk.seam,pass<r.limit)
      assert.ok(chunk.frames>0)
      cursor+=chunk.frames
    }
    assert.equal(positionAt(0,offset+r.b,r),pass<r.limit?r.a:r.b)
  }
  patch.restore()
  assert.deepEqual(data.channels,dry)
})
