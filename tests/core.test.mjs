import {test} from 'node:test'
import assert from 'node:assert/strict'
import { valid,region,maxFade,convert,positionAt,previewWindow,blend,forMode,TailPatch } from '../src/loop.ts'
import { metadata,markerRegion,vorbisLoop,wavLoop,trackKey } from '../src/tracks.ts'
import { reduce,refine,search } from '../src/analysis.ts'
import { edges,recommend } from '../src/automatic.ts'
import { splitPlayback,aggregate,durationText } from '../src/listening.ts'
import { nextTime,envelope,clockText } from '../src/timing.ts'

const format={length:30*48000,sampleRate:48000}
const point=region(4*48000,24*48000,format,15)
const near=(a,b,tol=1e-6)=>assert.ok(Math.abs(a-b)<=tol,String(a)+' != '+b)
const mock=(y,sampleRate=8000)=>({
  numberOfChannels:1,length:y.length,sampleRate,
  getChannelData:()=>y,copyFromChannel:(v,ch,start)=>v.set(y.subarray(start,start+v.length)),
  copyToChannel:(v,ch,start)=>y.set(v,start)
})

test('the first pass includes the introduction and the loop stops before B',()=>{
  assert.equal(positionAt(0,0,point),0)
  assert.equal(positionAt(0,point.b-1,point),point.b-1)
  for(let lap=0;lap<20000;lap++) {
    const t=point.b+lap*(point.b-point.a)
    assert.equal(positionAt(0,t,point),point.a)
    assert.equal(positionAt(0,t+333,point),point.a+333)
  }
  assert.equal(positionAt(point.b-17,17,point),point.a)
  assert.equal(positionAt(point.b-1,2),point.b+1)
  assert.equal(forMode('once',point,format),undefined)
  assert.deepEqual(forMode('whole',point,format),{a:0,b:format.length,fade:0})
})

test('bad points cannot escape the decoder buffer',()=>{
  for(const [k,v] of [['a',-1],['a',NaN],['b',Infinity],['b',format.length+3],['b',point.a+100],
      ['b',point.a],['a',point.b+1],['fade',-1],['fade',3*format.sampleRate+1],['a',0.5]]) {
    assert.equal(valid({...point,[k]:v},format),false)
  }
  assert.equal(maxFade({a:73,b:8000},format),73)
  assert.equal(convert(point,0,format),undefined)
  assert.equal(convert({...point,b:99999999},44100,format),undefined)
  assert.deepEqual(convert({a:44100,b:3*44100,fade:441},44100,format),{a:48000,b:144000,fade:480})
  assert.equal(region(0,80000,format,80).fade,0)
  const brief=region(500,14400,format)
  assert.deepEqual(previewWindow(brief,format),{start:0,frames:14400+13900})
})

test('pre-roll smoothing joins without dropping the attack or accumulating changes',()=>{
  const sr=8000
  const x=Float32Array.from({length:sr*4},(_,i)=>.56*Math.sin(i*.021)+.2*Math.cos(.04*i))
  const original=x.slice()
  const buffer=mock(x)
  const r=region(4000,23000,buffer,32)
  const change=new TailPatch()
  change.apply(buffer,r)
  assert.equal(x[r.b-r.fade],original[r.b-r.fade])
  assert.equal(x[r.b-1],original[r.a-1])
  assert.equal(x[r.a],original[r.a])
  assert.ok(Math.abs(x[r.a]-x[r.b-1])<.03)
  const patched=x.slice()
  for(let k=0;k<40;k++) change.apply(buffer,r)
  assert.deepEqual(x,patched)
  change.apply(buffer,region(3200,22111,buffer,20))
  change.restore()
  assert.deepEqual(x,original)
})

test('correlated and anti-phase stereo transitions stay bounded',()=>{
  const y=Float32Array.from({length:500},(_,i)=>.99*Math.sin(i*.2))
  const z=y.map(x=>-x)
  const [same]=blend([y],[y])
  for(let i=0;i<y.length;i++) near(same[i],y[i])
  for(const pair of [[y,z],[z,y],[y,y.map(v=>Math.sign(v))]]) {
    const out=blend([y,z],pair)
    assert.ok(out.every(ch=>ch.every(x=>Number.isFinite(x)&&Math.abs(x)<=1)))
  }
})

function riff(start,last,kind=0) {
  const b=Buffer.alloc(44+10+68+16000)
  b.write('RIFF',0)
  b.writeUInt32LE(b.length-8,4)
  b.write('WAVEfmt ',8)
  b.writeUInt32LE(16,16)
  b.writeUInt16LE(1,20)
  b.writeUInt16LE(1,22)
  b.writeUInt32LE(8000,24)
  b.writeUInt32LE(16000,28)
  b.writeUInt16LE(2,32)
  b.writeUInt16LE(16,34)
  b.write('JUNK',36);b.writeUInt32LE(1,40)
  b.write('data',46);b.writeUInt32LE(16000,50)
  const p=54+16000
  b.write('smpl',p)
  b.writeUInt32LE(60,p+4)
  b.writeUInt32LE(1,p+36)
  b.writeUInt32LE(kind,p+48)
  b.writeUInt32LE(start,p+52)
  b.writeUInt32LE(last,p+56)
  return b.buffer
}
test('read a forward WAV sample marker after an odd-size chunk and audio data',async()=>{
  const raw=riff(1600,6399)
  const info=await metadata(new File([raw],'带标记.wav',{type:'audio/wav'}),raw)
  assert.deepEqual(info.marker,{a:1600,b:6400,rate:8000})
  assert.deepEqual(markerRegion(info.marker,format),{a:9600,b:38400,fade:0})
  assert.equal(wavLoop(riff(1600,6400,1)),undefined)
  assert.equal(wavLoop(raw.slice(0,raw.byteLength-2)),undefined)
  assert.equal(wavLoop(new ArrayBuffer(4)),undefined)
  assert.equal(wavLoop(riff(999,128)),undefined)
  assert.deepEqual(await trackKey(raw),await trackKey(raw.slice(0)))
  assert.notEqual(await trackKey(raw),await trackKey(riff(1601,6399)))
})
test('Vorbis loop aliases, lengths and bad tags',()=>{
  const pair=[{id:'loop_start',value:'22050'},{id:'LOOPLENGTH',value:'110250'}]
  assert.deepEqual(vorbisLoop(pair,44100),{a:22050,b:132300,rate:44100})
  assert.deepEqual(vorbisLoop([pair[0],{id:'TXXX:LOOPEND',value:66000}],44100),
    {a:22050,b:66000,rate:44100})
  assert.equal(vorbisLoop([pair[0],{id:'LOOPEND',value:'1:02'}],44100),undefined)
  assert.equal(vorbisLoop([{id:'LOOPEND',value:9999999}],44100),undefined)
})

function phrase(sr) {
  const y=new Float32Array(32*sr)
  for(let i=0;i<32*sr;i++) {
    const t=i/sr,local=t<4?t-4:(t-4)%20, step=Math.floor(local*2), u=local-step*.5
    const f=step<0?164:220*2**(((step*13%17)+(step%4===0?-12:0))/12)
    y[i]=(.4*Math.sin(Math.PI*2*f*u)*Math.exp(-5*u)+.25*Math.sin(Math.PI*2*70*u)*Math.exp(-26*u))*(t>30?(32-t)/2:1)
  }
  return y
}

test('select a 20 s musical body over a 2 s repeating opening',()=>{
  for(const sr of [8000,32000,44100,48000]) {
    const y=phrase(sr)
    const channels=sr===32000?[new Float32Array(y.length),y]:[y,y.map(x=>-x)]
    const matches=refine(search(reduce(channels,sr)),channels,sr)
    assert.ok(matches[0]?.strong)
    assert.ok(matches[0].a>=sr*3.96)
    assert.ok(matches[0].a<=sr*8.5)
    near(matches[0].b-matches[0].a,sr*20,1)
  }
})
test('silence, a sweep, noise and short fragments do not force a jump',()=>{
  const sr=8000
  let seed=1234
  for(const y of [new Float32Array(11*sr), phrase(sr).slice(0,4*sr),
      Float32Array.from({length:sr*22},(_,i)=>Math.sin((125+i/sr*17)*Math.PI*i/sr)),
      Float32Array.from({length:sr*24},()=>((seed=(Math.imul(1103515245,seed)+12345)>>>0)/4294967296-.5))]) {
    const choices=refine(search(reduce([y],sr)),[y],sr)
    assert.ok(!choices.some(m=>m.strong))
    assert.equal(recommend({choices,data:mock(y)}).source,'full')
  }
})
test('edge fallback ignores short breaths and silence in the middle',()=>{
  const y=new Float32Array(12*8000)
  y.fill(.25,8000,8000*4)
  y.fill(.17,8000*6,8000*11)
  const {source,points}=edges(mock(y))
  assert.equal(source,'edges')
  assert.deepEqual(points,{a:7520,b:88640,fade:0})
  const tag={a:10,b:25000,fade:0,kind:'tag',strong:true}
  assert.equal(recommend({choices:[tag],data:mock(y)}).points,tag)
})

test('listening duration counts rendered frames and loop returns independently',()=>{
  const song={id:'one',title:'Song',artist:'artist'}
  const now=new Date(2026,11,17,10,2)
  const base={rate:1000,offset:0,loop:{a:2000,b:9000,fade:15},from:0,to:47000,endMs:now.getTime()}
  const a=splitPlayback(song,base)
  assert.equal(a[0].returns,6)
  assert.equal(a[0].ms,47000)
  const b=splitPlayback(song,{...base,offset:8999,from:0,to:2})
  assert.equal(b[0].ms,2)
  assert.equal(b[0].returns,1)
  const sums=aggregate([...a,...b],1,now)
  assert.equal(sums.rows.length,1)
  assert.equal(sums.returns,7)
  assert.equal(sums.ms,47002)
  assert.equal(durationText(sums.ms),'47 秒')
})
test('split correctly across local midnight, with no extra plays or double count',()=>{
  const song={id:'one',title:'Song',artist:'artist'}
  const now=new Date(2026,11,18,0,0,6)
  const pieces=splitPlayback(song,{from:0,to:12000,rate:1000,offset:0,endMs:now.getTime(),
    loop:{a:1000,b:5000,fade:10}})
  assert.deepEqual(pieces.map(a=>[a.day,a.ms,a.returns]),[['2026-12-17',6000,1],['2026-12-18',6000,1]])
  assert.equal(aggregate(pieces,1,now).ms,6000)
  assert.equal(aggregate(pieces,7,now).rows.length,1)
  assert.equal(aggregate(pieces,0,now).ms,12000)
})
test('next clock time handles tomorrow and the last seconds of fade',()=>{
  const evening=new Date(2026,11,17,23,58)
  assert.equal(nextTime('00:01',evening.getTime())-evening.getTime(),180000)
  assert.ok(Number.isNaN(nextTime('25:00')))
  assert.equal(clockText(3721000),'01:02:01')
  assert.deepEqual(envelope(30000,true),{seconds:30,start:22,level:1})
  assert.deepEqual(envelope(2000,true),{seconds:2,start:0,level:.25})
  assert.deepEqual(envelope(2000,false),{seconds:2,start:0,level:1})
})
