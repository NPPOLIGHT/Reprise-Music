import {test} from 'node:test'
import assert from 'node:assert/strict'
import {continuations} from '../src/continuation.ts'

// Hold the bass and the beat identical, even across the wrong transitions.
// Only the lead (the chroma frame) changes. A bar contains the same four
// pitches whether played as A or B, in a different order.
function compare({branch=Infinity,rest=Infinity,both=false,fade=Infinity,tail=24,bar,period=32}={}) {
  const rate=4000,hop=200,fft=400,fps=rate/hop
  const a=2,b=a+period,count=(b+tail)*fps
  const samples=Float32Array.from({length:count*hop+fft},(_,i)=>.2*Math.sin(2*Math.PI*100*i/rate))
  const pitch=new Float32Array(12*count),power=new Float32Array(count)
  const notes=[0,4,7,9]
  for(let i=0;i<count;i++) {
    const second=i>=b*fps
    const t=(i+1)/fps-(second?b:a)
    const beat=(Math.floor(t*2)+4)%4
    const wrong=second && t>=branch && t<branch+2
    pitch[12*i+notes[wrong?3-beat:beat]]=1
    power[i]=(second || both) && t>=rest && t<rest+2?-105:
      -14-(second && t>=fade?6+5*(t-fade):0)
  }
  const features={count,pitch,power,gate:-52,compare:()=>1}
  return continuations(samples,rate,hop,fft,features,bar)(a*rate,b*rate)
}

test('AA vs AB: one reordered bar followed by a full recovery still disqualifies a seamless attack',()=>{
  assert.equal(compare()[10].grade,'strict')
  for(const branch of [2,4,8,13]) {
    const path=compare({branch})
    assert.equal(path.length,21)
    assert.ok(path.every(p=>p.grade==='diverges'),String(branch))
  }
  assert.equal(compare({branch:19,bar:3})[10].grade,'diverges')
})
test('shared rests can agree, one-sided silence and early disagreement before a fade cannot',()=>{
  assert.equal(compare({rest:6,both:true})[10].grade,'strict')
  assert.equal(compare({rest:6})[10].grade,'diverges')
  assert.equal(compare({tail:14,fade:9,branch:9})[10].grade,'natural')
  assert.equal(compare({tail:14,fade:9,branch:4})[10].grade,'diverges')
})
test('an excerpt cannot borrow evidence beyond its end or beyond the first loop',()=>{
  assert.equal(compare({tail:3})[10].grade,'short')
  assert.equal(compare({tail:6})[10].grade,'natural')
  assert.equal(compare({period:3})[10].grade,'short')
  assert.equal(compare({period:7})[10].grade,'natural')
})
