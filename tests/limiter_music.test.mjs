import {test} from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {runInNewContext} from 'node:vm'

// Deterministic stereo material, generated and measured entirely in memory.
// REPRISE_LIMITER_TEST_SOURCE points to an optional earlier source for A/B testing.
const code=readFileSync(process.env.REPRISE_LIMITER_TEST_SOURCE ??
  new URL('../src/output-limiter.js',import.meta.url),'utf8')
const rates=[44100,48000,96000]
const pair=n=>[new Float32Array(n),new Float32Array(n)]
const sin=(hz,t)=>Math.sin(2*Math.PI*hz*t)

function render(rate,pcm,volume) {
  let Processor
  runInNewContext(code,{
    AudioWorkletProcessor:class {port={}},
    sampleRate:rate,
    registerProcessor:(_,ctor)=>{Processor=ctor},
  })
  const fx=new Processor(),input=pair(128),out=pair(128)
  const n=pcm[0].length
  const [left,right]=pair(Math.ceil(n/128)*128+Math.ceil(.05*rate/128)*128)
  const params={db:[0],reserve:[2],attack:[2]}
  let peak=0
  for(let i=0;i<left.length;i+=128){
    params.db[0]=4-20*Math.log10(.96)+.12*(volume(i/rate)-100)
    for(let c=0;c<2;c++){
      input[c].fill(0)
      input[c].set(pcm[c].subarray(i,i+128))
      out[c].fill(NaN)
    }
    assert.ok(fx.process([input],[out],params))
    left.set(out[0],i)
    right.set(out[1],i)
    for(let j=0;j<128;j++)peak=Math.max(peak,Math.abs(out[0][j]),Math.abs(out[1][j]))
  }
  assert.ok(peak>0 && peak<=.96001,'invalid peak '+peak)
  // Estimate latency from the first audible sample. The image should remain
  // linked even as the instantaneous ratios change during each strummed chord.
  const first=([a,b])=>a.findIndex((v,i)=>v!==0||b[i]!==0)
  const delay=first([left,right])-first(pcm)
  assert.ok(delay>=0 && delay+n<=left.length,'unexpected delay '+delay)
  let error=0,polarity=0
  for(let i=0;i<n;i++){
    const l=pcm[0][i],r=pcm[1][i],a=left[i+delay],b=right[i+delay]
    error=Math.max(error,Math.abs(l*b-r*a))
    polarity=Math.min(polarity,l*a+r*b)
  }
  assert.ok(error<1e-6 && polarity>=0,'stereo mismatch '+[error,polarity])
  return {peak,error,pcm:[left.subarray(delay,n+delay),right.subarray(delay,n+delay)]}
}

const beat=.4
const velocities=[.28,.51,.84,.51,.28,.84,.28,.51,.84]
// The bass frequencies complete integer cycles per beat. Generate one
// repeatable bed, then vary only kick strength through the same chord.
function arrange(rate) {
  const n=Math.round(rate*beat)
  const pcm=pair(n*velocities.length)
  function string(hz,t) {
    if(t<0)return 0
    return Math.exp(-8*t)*(.031*sin(hz,t)+.016*sin(7*hz,t)*Math.exp(-45*t))
  }
  for(let i=0;i<n;i++){
    const u=i/rate
    const kick=Math.exp(-24*u)*sin(1,66*u+2*(1-Math.exp(-36*u)))
    let l=.074*sin(75,u)+.031*sin(150,u),r=l
    // Pick at 180 ms, staggered strings, preceding chord's decay and
    // different early reflections. The bass and kick are centred.
    for(const age of [u-.18,u-.18+beat]){
      for(const [j,hz] of [196,247,294,392].entries()){
        const at=age-j*.006,dry=string(hz,at)
        l+=(1-j*.19)*dry+.32*string(hz,at-.023)
        r+=(.43+j*.19)*dry+.26*string(hz,at-.037)
      }
    }
    for(const [b,v] of velocities.entries()){
      pcm[0][b*n+i]=.96*(l+v*kick)
      pcm[1][b*n+i]=.96*(r+v*kick)
    }
  }
  return pcm
}

function levelAt(rate,pcm,start,duration){
  const a=Math.round(start*rate),n=Math.round(duration*rate)
  let sum=0
  for(let i=a;i<a+n;i++)sum+=pcm[0][i]**2+pcm[1][i]**2
  return 10*Math.log10(sum/(2*n))
}
const mean=a=>a.reduce((s,v)=>s+v,0)/a.length
function metrics(rate,pcm){
  const at=(b,offset)=>levelAt(rate,pcm,beat*b+offset,.04)
  // Compare identical windows only after the first complete velocity cycle.
  const kicks=velocities.map((_,i)=>at(i,0))
  const group=v=>mean(kicks.filter((_,i)=>i>=3 && velocities[i]===v))
  const contrast=velocities.map((_,i)=>at(i,0)-at(i,.125)).slice(3)
  const strum=velocities.map((_,i)=>at(i,.18)-at(i,.125)).slice(3)
  return {weak:group(.28),medium:group(.51),strong:group(.84),span:group(.84)-group(.28),
          hit:mean(contrast),pick:mean(strum),bed:mean(velocities.map((_,i)=>at(i,.125)).slice(3))}
}
test('mixed bass, kicks and strummed chords retain a linked stereo image at 200%',t=>{
  for(const rate of rates){
    const band=arrange(rate)
    for(const level of [.25,.55,1]){
      const input=band.map(side=>side.map(v=>level*v))
      const result=render(rate,input,()=>200)
      const before=metrics(rate,input),after=metrics(rate,result.pcm)
      const row=JSON.stringify({rate,level,peak:result.peak,error:result.error,before,after},
        (_,v)=>typeof v==='number'?Number(v.toPrecision(6)):v)
      t.diagnostic(row)
      // Retain velocity order and positive note-to-bed contrasts.
      assert.ok(after.weak<after.medium && after.medium<after.strong,row)
      assert.ok(Object.values(after).every(Number.isFinite) && after.pick>0 && after.hit>0,row)
    }
  }
})

test('changing gain amid cross-block impulses leaves the stereo pair linked',()=>{
  for(const rate of rates){
    const pcm=pair(rate*2)
    // A low sustained stereo pair lets us check settled volume changes.
    // Halfway through, exchange the louder channel and invert the quieter one.
    for(let i=0;i<pcm[0].length;i++){
      const t=i/rate
      const v=.0144*sin(100,t)
      pcm[0][i]=t<1?v:-.31*v
      pcm[1][i]=t<1 ? .31*v : v
    }
    // Opposite full-scale impulses immediately around render boundaries.
    for(const t of [.06,.52,1,1.51]){
      const at=Math.floor(t*rate/128)*128
      pcm[0][at-1]=.96
      pcm[1][at]=-.96
    }
    const result=render(rate,pcm,t=>t<.5 || (t>=1 && t<1.5) ? 100 : 200)
    for(const t of [.35,1.35]){
      const low=levelAt(rate,result.pcm,t,.12)
      const high=levelAt(rate,result.pcm,t+.5,.12)
      assert.ok(Number.isFinite(low) && high>low,[rate,t,low,high].join(','))
    }
  }
})
