import {test} from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {runInNewContext} from 'node:vm'

// Run the production worklet on its native 128-frame boundary without
// a device, speakers or codec. Both input channels include the .96 trim.
const source=readFileSync(new URL('../src/output-limiter.js',import.meta.url),'utf8')
function fixture(rate=48000){
  let Processor
  runInNewContext(source,{
    AudioWorkletProcessor:class {port={}},
    sampleRate:rate,
    registerProcessor:(_,ctor)=>{Processor=ctor},
  })
  const unit=new Processor()
  const pair=()=>[new Float32Array(128),new Float32Array(128)]
  const input=pair(),out=pair()
  let pos=0
  function run(seconds,tone,{level=200,reserve=0,attack=0,impulse=false}={}){
    let energy=0,frames=0,peak=0,err=0
    const count=Math.round(seconds*rate/128)
    const db=4-20*Math.log10(.96)+.12*(level-100)
    for(let block=0;block<count;block++){
      for(let j=0;j<128;j++,pos++){
        const t=pos/rate
        // The right channel is the louder one, including the brief click.
        const sample=impulse && (block===0 && j===127 || block===1 && j===0)
          ? .96 : tone===null ? 0 : .96*tone(t)
        input[1][j]=sample
        input[0][j]=-.23*sample
      }
      assert.ok(unit.process([tone===null?[]:input],[out],{db:[db],attack:[attack],reserve:[reserve]}))
      for(let j=0;j<128;j++){
        const v=out[1][j]
        peak=Math.max(peak,Math.abs(v))
        err=Math.max(err,Math.abs(out[0][j]+.23*v))
        if(block>count*.45){energy+=v*v;frames++}
      }
    }
    assert.ok(peak<=.96001 && err<1e-6,[peak,err].join(','))
    return {db:10*Math.log10(energy/frames),peak}
  }
  return {run,change:()=>unit.port.onmessage({data:'track'})}
}

const quiet=t=>.08*Math.sin(2*Math.PI*440*t)
const song=t=>.1*Math.sin(2*Math.PI*110*t)+.12*Math.sin(2*Math.PI*220*t)+
  .09*Math.sin(2*Math.PI*330*t)+.18*Math.sin(2*Math.PI*2030*t)*Math.exp(-30*(t%.25))
const strong=t=>song(t)*10**(2.16/20)

test('extended volume preserves a 2.16 dB change without raising quiet passages after pauses',()=>{
  for(const rate of [44100,48000,96000]){
    const {run}=fixture(rate)
    const first=run(2,song)
    const second=run(2,strong)
    const contrast=second.db-first.db
    assert.ok(contrast>1.7 && contrast<2.4,String(contrast))
    const tail=run(1.5,quiet)
    run(.75,null)
    const resume=run(.6,quiet)
    assert.ok(resume.peak<.19)
    assert.ok(Math.abs(tail.db-resume.db)<.03)
    const unity=run(1,quiet,{level:100})
    assert.ok(Math.abs(tail.db-unity.db-2)<.02)
    const withEq=run(1,quiet,{reserve:2})
    assert.ok(Math.abs(withEq.db-tail.db-2)<.02)
  }
})

test('a cross-block impulse leaves quiet masters alone and a new track gets fresh headroom',()=>{
  for(const rate of [44100,48000,96000]){
    const {run,change}=fixture(rate)
    const clean=run(1,quiet)
    assert.ok(Math.abs(clean.peak-.08*10**.8)<1e-3)
    run(.25,quiet,{impulse:true})
    const alone=run(2,quiet)
    assert.ok(Math.abs(clean.db-alone.db)<.02)
    run(1,strong)
    const guarded=run(1,quiet)
    assert.ok(clean.db-guarded.db>9)
    change()
    const fresh=run(1,quiet)
    assert.ok(Math.abs(fresh.db-clean.db)<.02)
  }
})

test('extra gain stays monotone for sustained material, including fine steps around the knee',()=>{
  const {run}=fixture()
  run(1,strong)
  let prior=-Infinity
  for(const level of [100,105,110,112,113,115,125,150,175,200]){
    const current=run(1,quiet,{level}).db
    assert.ok(current>prior,[level,prior,current].join(','))
    prior=current
  }
})
