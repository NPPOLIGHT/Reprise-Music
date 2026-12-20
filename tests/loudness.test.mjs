import {test} from 'node:test'
import assert from 'node:assert/strict'
import {LoudnessMeter} from '../src/loudness.ts'

function close(actual,expected,tolerance) {
  assert.ok(Number.isFinite(actual) && Math.abs(actual-expected)<=tolerance,
    `expected ${expected} ± ${tolerance}, got ${actual}`)
}

function measure(rate,pcm) {
  const meter=new LoudnessMeter(rate,pcm.length)
  meter.push(pcm)
  return meter.finish()
}

// Low bass and a bright upper partial on one side, a mid tone on the
// other. The first second is below the absolute gate, the third below
// the relative gate. Both channels contribute to the same gate.
function programme(rate) {
  const left=new Float32Array(4*rate), right=new Float32Array(left.length)
  const levels=[.0001,.9,.02,.33]
  for(let i=0;i<left.length;i++) {
    const w=2*Math.PI*(i/rate), gain=levels[Math.floor(i/rate)]
    left[i]=gain*(.3*Math.sin(w*70)+.2*Math.sin(w*7500))
    right[i]=gain*.14*Math.sin(w*1200)
  }
  return [left,right]
}

// Offline reference: pyloudnorm 0.2.0 Meter(rate,filter_class='DeMan')
// on the float32 fixture cast to float64. Peak reference: SciPy upfirdn
// with BS.1770-5 annex 2 (4x), or resample_poly with Kaiser beta 10 (8x
// independent reference at 96 kHz). No downloads or codecs in the tests.
for(const [rate,lufs,peak] of [
  [44100,-14.999168769132472,.45092124983420945],
  [48000,-15.002993056508409,.45021880183685425],
  [96000,-15.02469771437209,.44998609353763097],
]) {
  test(`${rate} Hz: reference loudness and peak, arbitrary chunk boundaries`,()=>{
    const pcm=programme(rate), whole=measure(rate,pcm)
    close(whole.lufs,lufs,1e-6)
    close(whole.peak,peak,rate===96000?1e-5:1e-7)
    const meter=new LoudnessMeter(rate,2)
    const sizes=[1,3,1127,8192,5,rate/2+13,127]
    for(let pos=0,j=0;pos<pcm[0].length;j++) {
      const end=pos+sizes[j%sizes.length]
      meter.push(pcm.map(x=>x.subarray(pos,end)))
      pos=end
    }
    assert.deepEqual(meter.finish(),whole)
    assert.deepEqual(meter.finish(),whole)
    assert.throws(()=>meter.push(pcm))
  })
}

test('1 kHz mono and dual mono differ by the power sum of two channels',()=>{
  const x=Float32Array.from({length:48000},(_,i)=>.1*Math.sin(i*Math.PI/24))
  const mono=measure(48000,[x]),stereo=measure(48000,[x,x])
  close(stereo.lufs,-20,.05)
  close(stereo.lufs-mono.lufs,10*Math.log10(2),1e-9)
  assert.equal(stereo.peak,mono.peak)
})

test('tail and right-channel intersample peak span single-frame pushes',()=>{
  const meter=new LoudnessMeter(48000,2)
  const left=Float32Array.of(0), right=Float32Array.of(0)
  for(const value of [.75,.75,-.75,-.75]) {
    right[0]=value
    meter.push([left,right])
  }
  right[0]=0
  // scipy.signal.upfirdn (annex 2), including the FIR tail.
  assert.deepEqual(meter.finish(),{lufs:null,peak:1.007720947265625})
})

test('96 kHz midpoint interpolation retains peaks missed by both sample neighbours',()=>{
  const x=Float32Array.from({length:9600},(_,i)=>
    Math.min(1,i/500,(9599-i)/500)*Math.sin((i+.5)*Math.PI/4))
  assert.ok(Math.max(...x)<.93)
  close(measure(96000,[x]).peak,1,.002)
})

test('silence, incomplete blocks and invalid samples cannot poison later measurements',()=>{
  assert.deepEqual(new LoudnessMeter(48000,1).finish(),{lufs:null,peak:0})
  assert.deepEqual(measure(48000,[new Float32Array(48000)]),{lufs:null,peak:0})
  const short=new Float32Array(19199)
  short[113]=1.25
  const meter=new LoudnessMeter(48000,1)
  meter.push([new Float32Array(0)])
  meter.push([short])
  assert.deepEqual(meter.finish(),{lufs:null,peak:1.25})
  const dirty=short.slice()
  dirty.set([NaN,Infinity,-Infinity])
  const clean=Float32Array.from([...short,0])
  const expected=measure(48000,[clean])
  assert.ok(Number.isFinite(expected.lufs))
  assert.deepEqual(measure(48000,[Float32Array.from([...dirty,0])]),expected)
  assert.equal(measure(192000,[dirty]).peak,1.25)
})

test('invalid sample rate or mismatched channel count is rejected before processing',()=>{
  assert.throws(()=>new LoudnessMeter(NaN,1),RangeError)
  assert.throws(()=>new LoudnessMeter(48000,6),RangeError)
  const meter=new LoudnessMeter(48000,2)
  assert.throws(()=>meter.push([Float32Array.of(1)]),RangeError)
  assert.throws(()=>meter.push([Float32Array.of(1),Float32Array.of(1,2)]),RangeError)
  assert.deepEqual(meter.finish(),{lufs:null,peak:0})
})
