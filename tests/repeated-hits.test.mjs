import {test} from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {runInNewContext} from 'node:vm'

// The production worklet receives the master's .96 trim before the 200% preamp.
// Allow an explicit baseline to be checked without swapping the current file.
const code=readFileSync(process.env.REPRISE_LIMITER_TEST_SOURCE ??
  new URL('../src/output-limiter.js',import.meta.url),'utf8')
const rates=[44100,48000]
const block=128

function render(rate,pcm){
  let Processor
  runInNewContext(code,{
    sampleRate:rate,
    AudioWorkletProcessor:class {port={}},
    registerProcessor:(_,ctor)=>{Processor=ctor}
  })
  const limiter=new Processor()
  const params={db:[16-20*Math.log10(.96)],attack:[2],reserve:[2]}
  const delay=Math.ceil(rate*.004)
  const input=new Float32Array(block)
  const pair=[new Float32Array(block),new Float32Array(block)]
  const result=new Float32Array(Math.ceil((pcm.length+delay)/block)*block)
  let peak=0
  for(let i=0;i<result.length;i+=block){
    for(let j=0;j<block;j++)input[j]=.96*(pcm[i+j]??0)
    assert.ok(limiter.process([[input,input]],[pair],params))
    result.set(pair[0],i)
    for(let j=0;j<block;j++)peak=Math.max(peak,Math.abs(pair[0][j]),Math.abs(pair[1][j]))
  }
  assert.ok(peak>0 && peak<=.96001,'invalid peak '+peak)
  return result.subarray(delay,delay+pcm.length)
}

function level(pcm,start,frames){
  let sum=0
  for(let i=start;i<start+frames;i++)sum+=pcm[i]**2
  assert.ok(sum>0 && Number.isFinite(sum))
  return 10*Math.log10(sum/frames)
}

function hits(rate,amplitudes){
  // Copy one identical pitch sweep and tap. A two-second spacing lets
  // the short release finish while keeping the same track and gain history.
  const drum=new Float32Array(rate/2)
  let peak=0
  for(let i=0;i<drum.length;i++){
    const t=i/rate
    const phase=60*t+1.5*(1-Math.exp(-45*t))
    drum[i]=Math.sin(2*Math.PI*phase)*Math.exp(-14*t)+
      .075*Math.sin(2*Math.PI*1700*t)*Math.exp(-210*t)
    peak=Math.max(peak,Math.abs(drum[i]))
  }
  const starts=amplitudes.map((_,i)=>Math.round((.768+2*i)*rate))
  const pcm=new Float32Array(starts.at(-1)+drum.length)
  for(const [i,start] of starts.entries())
    pcm.set(drum.map(x=>x*amplitudes[i]/peak),start)
  const output=render(rate,pcm)
  // A peak alone misses changes in the first cycles of the kick.
  return starts.map(start=>level(output,start,rate/10))
}

test('the first three equal kicks stay within 1 dB at extended volume',t=>{
  for(const rate of rates){
    const levels=hits(rate,[.5,.5,.5])
    t.diagnostic(rate+' Hz, first 100 ms RMS '+levels.map(v=>v.toFixed(3)).join(', '))
    assert.ok(Math.max(...levels)-Math.min(...levels)<1,String(levels))
  }
})

test('alternating strong and weak kicks retain contrast after repeated limiting',t=>{
  for(const rate of rates){
    const levels=hits(rate,[.8,.4,.8,.4])
    const gaps=levels.slice(1).map((d,i)=>i%2?d-levels[i]:levels[i]-d)
    t.diagnostic(rate+' Hz, adjacent differences '+gaps.map(v=>v.toFixed(3)).join(', '))
    assert.ok(gaps[0]>1 && gaps.slice(1).every(d=>d>2),String(levels))
  }
})

test('one full-scale sample does not change later gain on a quiet track',()=>{
  for(const rate of rates){
    const pcm=Float32Array.from({length:3*rate},(_,i)=>.05*Math.sin(2*Math.PI*80*i/rate))
    const quiet=level(pcm,2*rate,rate)
    const clean=render(rate,pcm)
    pcm[Math.floor(.5*rate/block)*block-1]=1
    const spiked=render(rate,pcm)
    const after=x=>level(x,2*rate,rate)
    assert.ok(Math.abs(after(spiked)-after(clean))<.02)
    assert.ok(Math.abs(after(clean)-quiet-16)<.02)
  }
})
