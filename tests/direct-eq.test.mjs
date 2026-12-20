import test from 'node:test'
import assert from 'node:assert/strict'
import {DirectEQ,eqTrim} from '../src/direct-eq.ts'
import {bands,detailedCurve} from '../src/equalizer.ts'

const flat=bands.map(()=>0)
const mixed=[4.5,-3,-2,1.5,0,5,-3.5,1,-.5,4]
const rates=[8000,44100,48000,96000,192000]
const signal=n=>Float32Array.from({length:n*2},(_,i)=>
  i%2?.31*Math.cos(.0107*i):.35*Math.sin(.015*i)+.09*Math.cos(.28*i))

function play(rate,curve,data) {
  const eq=new DirectEQ(rate)
  eq.set(curve)
  eq.process(data)
  return data
}

test('flat is bit transparent, including signed zero and values above full scale',()=>{
  for(const rate of rates)for(const curve of [flat,flat.slice(0,5)]) {
    const src=new Float32Array([-0,0,1,-1,1.23,-1.333,1e-38,-1e-38])
    assert.equal(eqTrim(rate,curve),1)
    assert.deepEqual(play(rate,curve,src.slice()),src)
  }
})

test('sample rate, shelf corners, peak centres and stereo independence',()=>{
  for(const rate of rates)for(const [i,db] of [[0,9],[1,-6],[5,5],[8,-8],[9,12]]) {
    const curve=flat.slice()
    curve[i]=db
    const f=Math.min(rate*.46,bands[i])
    const n=Math.round(rate*.4)
    // The shelf corner is exactly half the requested dB by definition.
    const gain=10**( (db*(i===1||i===9 ? .5 : 1)-Math.max(0,db))/20 )
    const x=new Float32Array(2*n)
    for(let j=0;j<n;j++)x[j*2]=.4*Math.cos(2*Math.PI*f*j/rate)
    const y=play(rate,curve,x.slice())
    let a=0,b=0,leak=0
    for(let j=n;j<2*n;j+=2) {
      a+=x[j]**2;b+=y[j]**2
      leak=Math.max(leak,Math.abs(y[j+1]))
    }
    assert.equal(leak,0)
    assert.ok(Math.abs(Math.sqrt(b/a)-gain)<.0003,[rate,f,db,gain,Math.sqrt(b/a)])
  }
})

test('a single fixed trim covers overlapping boosts even near Nyquist',()=>{
  for(const rate of rates)for(const curve of [mixed,flat.map(()=>12),[4,9,1,5,7]]) {
    const g=eqTrim(rate,curve)
    assert.ok(g>0&&g<1)
    assert.equal(g,eqTrim(rate,detailedCurve(curve)))
    const n=Math.ceil(rate*.5)
    // Measure a rendered impulse independently of the trim estimator.
    const y=new Float32Array(2*n)
    y[0]=1
    play(rate,curve,y)
    for(const f of [0,31,52,80,104,250,550,1000,1840,3300,6200,8000,10500,rate*.46,rate*.5]){
      if(f>rate*.5)continue
      const w=2*Math.PI*f/rate
      let re=0,im=0
      for(let i=0;i<n;i++){re+=y[2*i]*Math.cos(i*w);im+=y[2*i]*Math.sin(i*w)}
      assert.ok(Math.hypot(re,im)<=1.00001,[rate,f,Math.hypot(re,im)])
    }
  }
  assert.equal(eqTrim(48000,flat.map(()=>-3)),1)
  const x=signal(8000)
  assert.deepEqual(play(48000,mixed,x.map(v=>v*8)),play(48000,mixed,x).map(v=>v*8))
})

test('one-shot, short packets, unchanged settings and repeated material agree sample for sample',()=>{
  const x=signal(9001)
  const joined=new Float32Array([...x,...x,...x])
  const eq=new DirectEQ(48000)
  const y=joined.slice()
  for(let i=0;i<y.length;i+=326){
    eq.set(mixed.slice())
    eq.process(y.subarray(i,i+326))
  }
  assert.deepEqual(y,play(48000,mixed,joined))
  const old=[4,-2,1,5,2]
  assert.deepEqual(play(48000,old,x.slice()),play(48000,detailedCurve(old),x.slice()))
})

test('live edits are smooth, independent of packet sizes and return to exact bypass',()=>{
  const input=new Float32Array(48000).fill(.45)
  function edits(chunk) {
    const x=input.slice(),eq=new DirectEQ(48000)
    let start=0
    for(const [curve,end] of [[flat,1200],[[0,-12,0,0,0,0,0,0,0,0],2200],
      [[0,9,0,0,0,0,0,0,0,0],16000],[flat,48000]]) {
      eq.set(curve)
      while(start<end){
        eq.process(x.subarray(start,Math.min(end,start+chunk)))
        start=Math.min(end,start+chunk)
      }
    }
    return x
  }
  const y=edits(48000)
  assert.deepEqual(y,edits(38))
  assert.ok(y.some(v=>v<.3))
  for(let i=2;i<y.length;i++)assert.ok(Math.abs(y[i]-y[i-2])<.002)
  assert.deepEqual(y.subarray(22000),input.subarray(22000))
})
