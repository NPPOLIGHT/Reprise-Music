import {test} from 'node:test'
import assert from 'node:assert/strict'
import {describe,reduce} from '../src/analysis.ts'
import {breath} from '../src/breath.ts'
import {tiers} from '../src/tiers.ts'
import {recommend} from '../src/automatic.ts'
import {valid} from '../src/loop.ts'

const sr=8000
// Same quiet chord at both ends, a louder contrasting middle, then a
// sustained 6 dB/s decay. No melody from the middle has to recur.
function song({ending=220,seconds=56,level=.6,decay=6,burst=false}={}) {
  const s=Float32Array.from({length:seconds*sr},(_,i)=>{
    const t=i/sr
    const v=t<9 ? -11 : t<seconds-9 ? 0 : -(t-seconds+9)*decay
    const hz=t<9 ? 220 : t<seconds-9 ? 330 : ending
    return level*10**(v/20)*Math.sin(2*Math.PI*hz*t)
  })
  if(burst)s.fill(.6,(seconds-2)*sr,(seconds-1)*sr)
  return reduce([s],sr)
}
test('smooth return follows the final decay, stays on the original clock and tolerates changes of gain',()=>{
  for(const seconds of [56,83]) {
    const signal=song({seconds})
    const c=breath(signal)
    assert.ok(c && valid(c,{sampleRate:sr,length:sr*seconds}))
    assert.equal(c.method,'breath')
    assert.equal(c.strong,false)
    assert.equal(c.tier,undefined)
    assert.ok(c.a<9*sr && c.fade>=1.2*sr && c.fade<=3*sr)
    assert.ok(c.b-c.fade>(seconds-6)*sr && c.b<=seconds*sr)
    assert.deepEqual(breath(signal,describe(signal)),c)
    assert.deepEqual(breath(song({seconds,level:.15})),c)
  }
})
test('when a meter is reliable, the return preserves its period in source frames',()=>{
  const signal=song()
  for(const beatsPerBar of [3,4]) {
    const info=describe(signal)
    info.grid={beat:signal.rate*.5,first:0,beatsPerBar}
    const pick=breath(signal,info)
    assert.ok(pick)
    assert.equal((pick.b-pick.a)%(sr*.5*beatsPerBar),0)
    assert.equal(pick.bars,undefined)
  }
})
test('a strong entrance one second after the mix must move or veto that candidate',()=>{
  const signal=song(),info=describe(signal)
  const before=breath(signal,info)
  const i=Math.round((before.a/sr+1)*signal.rate/info.hop)
  info.features.power.fill(-1,i,i+4)
  const changed=breath(signal,info)
  assert.ok(!changed || changed.a!==before.a)
})
test('no long fade over a hard ending, a late return, silence, a clashing intro or a short recording',()=>{
  for(const options of [{decay:0},{burst:true},{level:0},{ending:311.127},{seconds:23}])
    assert.equal(breath(song(options)),undefined,JSON.stringify(options))
})
test('a smooth transition cannot win a tier or hide a genuine match even after a second ranking',()=>{
  const option=breath(song())
  const loop={...option,method:'wave',tier:'strict',strong:true,fade:200}
  const fallback={source:'full',points:{a:0,b:56*sr,fade:0}}
  assert.equal(recommend({choices:tiers([option],sr),fallback}),fallback)
  const entries=Array.from({length:13},(_,k)=>({...loop,a:(k+1)*sr,method:'spectrum',strong:false,tier:undefined}))
  const result=tiers([...tiers([loop,option],sr),...entries],sr)
  assert.equal(result.length,12)
  assert.equal(result[0],loop)
  assert.equal(result.filter(c=>c.method==='breath').length,1)
  assert.equal(result.find(c=>c.method==='breath').tier,undefined)
  assert.equal(recommend({choices:result,fallback}).points,loop)
})
