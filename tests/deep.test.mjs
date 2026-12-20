import {test} from 'node:test'
import assert from 'node:assert/strict'
import {checkSeam,longSeams,minSpan} from '../src/deep.ts'
import {pulse} from '../src/pulse.ts'
import {reduce} from '../src/analysis.ts'
import {dryChannel,TailPatch} from '../src/loop.ts'

const sr=16000
function track(seed=42) {
  const random=()=>((seed=Math.imul(seed,16807)>>>0)/2**32-.5)
  const tones=Array.from({length:160},()=>185*2**(Math.floor((random()+.5)*28)/12))
  const levels=tones.map(()=>.14+.22*random())
  const y=new Float32Array(sr*80)
  for(let i=0;i<y.length;i++) {
    const t=i/sr,u=t%.5,k=Math.floor(t*2)
    y[i]=(Math.sin(2*Math.PI*tones[k]*u)+random()*.25)*Math.exp(-u*5)*levels[k]
  }
  y.set(y.slice(10*sr,43*sr),43*sr)
  return y
}

test('deep pass is bounded, skipping markers and sufficiently long strong repeats',()=>{
  const format={sampleRate:sr,length:sr*80}
  const brief={kind:'match',strong:true,a:sr,b:sr*34,fade:20}
  assert.equal(minSpan([brief],format),.67)
  assert.equal(minSpan([{...brief,kind:'tag'}],format),undefined)
  assert.ok(Math.abs(minSpan([{...brief,b:sr*57}],format)-.755)<1e-8)
  assert.equal(minSpan([{...brief,b:sr*61}],format),undefined)
  assert.equal(minSpan([{...brief,b:sr*70}],format),undefined)
  assert.equal(minSpan([{...brief,strong:false,b:sr*70}],format),.67)
  assert.equal(minSpan([],{sampleRate:sr,length:sr*481}),undefined)
  assert.equal(minSpan([],{sampleRate:sr,length:sr*8}),undefined)
})

test('pulse estimation respects fractional tempi and rejects a lone drum break',()=>{
  const frames=50*180
  const clicks=(bpm,lo=0,hi=frames)=>{
    const a=new Float32Array(frames)
    for(let i=lo;i<hi;i+=3000/bpm)a[Math.round(i)]=1
    return a
  }
  for(const bpm of [84,107.5,147.387,164]){
    const beat=pulse(clicks(bpm))
    assert.ok(beat && Math.abs(60/beat.seconds-bpm)<.05)
    assert.ok(beat.confidence>0 && beat.confidence<=1)
  }
  assert.equal(pulse(new Float32Array(frames)),undefined)
  assert.equal(pulse(clicks(120,3150,5150)),undefined)
  assert.equal(pulse(clicks(120,0,300)),undefined)
})

test('a short reprise beyond two verses yields a long period even in anti-phase stereo',()=>{
  const y=track()
  y.set(y.slice(10*sr,10*sr+Math.round(1.16*sr)),76*sr)
  const [candidate]=longSeams(reduce([y,y.map(v=>-v)],sr),.67)
  assert.ok(candidate)
  assert.ok(Math.abs(candidate.b-candidate.a-66)<.011)
  assert.ok(candidate.a>=10 && candidate.b<77.16)
})

test('silent or unrelated noise cannot earn a deep recommendation',()=>{
  let seed=123
  const y=new Float32Array(sr*40)
  assert.deepEqual(longSeams(reduce([y],sr),.67),[])
  for(let i=0;i<y.length;i++)y[i]=(seed=Math.imul(seed,48271)>>>0)/2**32-.5
  assert.deepEqual(longSeams(reduce([y],sr),.67),[])
})

test('native stereo verification aligns the pre-roll, rejecting fades and a missing channel',()=>{
  const y=track(513)
  const half=Math.round(sr*.32)
  const w=new Float32Array(half*4)
  const a=10*sr,b=76*sr
  const drift=Math.round(sr*.009)
  w.set(y.slice(a-half,a+half))
  w.set(y.slice(a-half-drift,a+half-drift),2*half)
  for(const ms of [55,120]) {
    const verify=(...windows)=>checkSeam({format:{sampleRate:sr,length:y.length},
      seam:{a:10,b:76,ms,score:1},windows})
    const pick=verify(w,w.map(v=>-v))
    assert.deepEqual(pick,{a,b:b+drift,fade:Math.round(sr*ms/1000),kind:'match',strong:true})
    const dying=w.map((v,i)=>i<half*2?v:v*.2)
    assert.equal(verify(dying,dying),undefined)
    assert.equal(verify(w,dying),undefined)
    assert.equal(verify(new Float32Array(w.length)),undefined)
  }
})

test('windowing a patched buffer returns only dry samples, preserving the live patch',()=>{
  const input=track(),original=input.slice(),patch=new TailPatch()
  const data={sampleRate:sr,numberOfChannels:1,length:input.length,
    copyFromChannel(dest,_,offset=0){dest.set(input.subarray(offset,offset+dest.length))},
    copyToChannel(src,_,offset=0){input.set(src,offset)}}
  const b=65*sr
  patch.apply(data,{a:3*sr,b,fade:800})
  const live=input.slice()
  for(const offset of [0,b-1000,b-799,b-1,b,b+1])
    assert.deepEqual(dryChannel(data,0,offset,860),original.slice(offset,offset+860))
  assert.deepEqual(input,live)
  patch.restore()
  assert.deepEqual(input,original)
})

test('a shared attack with different accompaniment cannot displace a verified verse',()=>{
  const y=track(8)
  for(let i=0;i<sr*1.16;i++)y[76*sr+i]=y[10*sr+i]+.65*y[76*sr+i]
  const overview=reduce([y],sr)
  assert.ok(longSeams(overview,.67).length)
  assert.deepEqual(longSeams(overview,.67,{a:15,b:48}),[])
})

test('a faithful short reprise can still extend an already matching verse',()=>{
  const y=track()
  y.set(y.slice(10*sr,10*sr+Math.round(1.16*sr)),76*sr)
  const [best]=longSeams(reduce([y],sr),.67,{a:15,b:48})
  assert.ok(best && Math.abs(best.b-best.a-66)<.011)
})
