import {test} from 'node:test'
import assert from 'node:assert/strict'
import {meter,boundaries} from '../src/bars.ts'
import {search,refine,reduce,verify} from '../src/analysis.ts'
import {tiers} from '../src/tiers.ts'
import {recommend} from '../src/automatic.ts'
import {positionAt} from '../src/loop.ts'

const sr=8000
function recording(size,accent=true) {
  const y=new Float32Array(80*sr)
  let seed=8
  const rand=()=>((seed=Math.imul(seed,16807)>>>0)/2**32-.5)
  // Pickup of 230 ms, then a varying pitched note and a short percussive
  // attack on each beat. The two passages are separated by complete bars.
  const lead=.23*sr,beat=.5*sr
  for(let i=lead;i<y.length;i+=beat) {
    const hz=165*2**(Math.floor((rand()+.5)*25)/12)
    const gain=accent && ((i-lead)/beat)%size===0?.78:.17
    for(let k=0;k<beat && k+i<y.length;k++) {
      const t=k/sr
      y[i+k]=gain*(.7*Math.cos(2*Math.PI*hz*t)+rand()*.28)*Math.exp(-13*t)
    }
  }
  y.set(y.slice(12*sr,36*sr),48*sr)
  return y
}
for(const size of [3,4])test('recognize a pickup and return before a '+size+'-beat bar, without stretching',()=>{
  const y=recording(size)
  const small=reduce([y],sr)
  const grid=meter(small.samples,small.rate)
  assert.equal(grid?.beatsPerBar,size)
  assert.ok(Math.abs(grid.beat/small.rate-.5)<.001)
  const [a,b]=boundaries(grid,small.rate*14,small.rate*50,small.rate)
  assert.equal(b.a-a.a,.5*size*small.rate)
  assert.equal(a.b-a.a,36*small.rate)
  assert.deepEqual(boundaries(grid,small.rate*14,small.rate*50.25,small.rate),[])
  const choices=refine(search(small).slice(0,8),[y],sr)
  const pick=choices.find(c=>c.method==='bar')
  assert.ok(pick?.strong)
  assert.equal(pick.beatsPerBar,size)
  assert.equal(pick.bars,72/size)
  assert.equal(pick.b-pick.a,36*sr)
  const ahead=((.23-pick.a/sr)%(size*.5)+size*.5)%(size*.5)
  assert.ok(ahead<.045,ahead)
  assert.equal(positionAt(0,pick.b-1,pick),pick.b-1)
  assert.equal(positionAt(0,pick.b,pick),pick.a)
})
test('equal accents and silence cannot establish a downbeat',()=>{
  assert.equal(meter(recording(4,false),sr),undefined)
  assert.equal(meter(new Float32Array(80*sr),sr),undefined)
})
test('a matching loud continuation cannot hide a conflicting stereo pickup in strict mode',()=>{
  const y=recording(4)
  const candidate=search(reduce([y],sr)).find(m=>m.bars===18 && m.a>13*sr && m.path[10].grade==='strict')
  assert.ok(candidate)
  const {b}=candidate
  const x=y.slice()
  for(let i=b-sr/2;i<b-Math.round(sr*.1);i++)x[i]*=-1
  const pair={...candidate,similarity:1,score:1,balanced:1,rhythm:1,texture:1,alignment:1,delta:0}
  assert.equal(verify(pair,[y,y],sr).strict,true)
  assert.equal(verify(pair,[y,x],sr).strict,false)
})
test('strict beats length, same-period entrances survive, risky extensions stay opt-in',()=>{
  const make=(start,duration,method,strong,tier)=>({kind:'match',a:start*sr,b:(start+duration)*sr,fade:0,method,strong,tier})
  const strict=make(10,32,'wave',true,'strict'),other=make(18,32,'bar',true,'strict')
  const choices=tiers([strict,other,make(10.02,32,'wave',true),make(9,43,'phrase',true),
    make(8,52,'rhythm',false),make(2,67,'spectrum',false)],sr)
  assert.equal(choices.length,5)
  assert.deepEqual(choices.slice(0,4).map(c=>c.tier),['strict','natural','long','wide'])
  assert.equal(choices[4].a,other.a)
  assert.equal(recommend({choices}).points.a,strict.a)
  const fallback={source:'full',points:{a:0,b:75*sr,fade:0}}
  assert.deepEqual(recommend({choices:choices.filter(c=>!c.strong),fallback}),fallback)
})
