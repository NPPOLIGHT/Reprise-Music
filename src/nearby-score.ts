import {profiles,reduce} from './analysis.ts'
import type {NearbyJob,NearbyPoint} from './nearby.ts'

// Here A or B is fixed by the listener. Unlike the automatic whole-song
// search we cannot slide both endpoints to the most convenient downbeat.
export function nearbyPoints(job:NearbyJob):NearbyPoint[] {
  const {windows,split,rate,lo,hi,nearby,frame}=job
  const {samples,stride,rate:hz}=reduce(windows,rate)
  const hop=Math.round(hz*.01)
  if(samples.length<512)return []
  const {compare,power,gate,count}=profiles(samples,hz,hop)
  const at=(p:number)=>Math.round((p/stride-256)/hop)
  const lastA=Math.floor((split/stride-512)/hop),firstB=Math.ceil(split/stride/hop)
  const offsetA=(d:number)=>job.a+(nearby==='a'?d:0)
  const offsetB=(d:number)=>job.b+(nearby==='b'?d:0)

  function context(a:number,b:number) {
    // The audible sides are the material immediately BEFORE B and AFTER A.
    // Avoid rewarding a match in inaudible padding or across the artificial
    // join between the two windows. At file boundaries only the audible
    // sides exist, so give a low-confidence level/timbre alternative.
    const ia=at(a),ib=at(b),left=Math.min(ib-7,count-1),right=Math.max(ia+7,0)
    if(right>lastA || left<firstB || Math.min(power[left],power[right])<gate)return
    let weight=0,score=0,rise=0,n=0
    for(let j=-7;j<=14;j++) {
      const x=ia+j*5,y=ib+j*5
      if(x<0||x>lastA||y<firstB||y>=count)continue
      const w=Math.abs(j)<=3?2:1
      score+=compare(x,y)*w
      weight+=w
      if(x>=5 && y>=firstB+5) {
        const dx=power[x]-power[x-5],dy=power[y]-power[y-5]
        rise+=1/(1+Math.abs(dx-dy)/3)
        n++
      }
    }
    const bridge=compare(right,left)
    const balance=1/(1+Math.abs(power[right]-power[left])/4)
    const texture=weight?score/weight:0
    const local=.42*bridge+.58*balance
    const stable=.65*texture+.17*(n?rise/n:0)+.18*local
    return {score:weight>=6?stable:local*.74,texture,local}
  }

  // Resolve the lag on a ~4 kHz clock first, then test promising offsets
  // at native-frame precision. The stride in the second pass limits work
  // on high-rate files without reducing the resolution of the cut.
  function similarity(channels:Float32Array[],a:number,b:number,divide:number,step:number) {
    const sr=rate/divide
    const from=-Math.min(a,b-Math.ceil(split/divide),Math.round(sr*.105))
    const to=Math.min(channels[0].length-b,Math.floor(split/divide)-a,Math.round(sr*.145))
    if(to-from<sr*.05)return 0
    let u=0,v=0,w=0
    for(const x of channels)for(let i=from;i<to;i+=step){
      const l=x[a+i],r=x[b+i]
      u+=l*l;v+=r*r;w+=l*r
    }
    return w/Math.sqrt(u*v+1e-24)
  }
  const coarse:{delta:number;score:number}[]=[]
  const mono=[samples]
  for(let d=lo;d<=hi;d+=stride) {
    const a=offsetA(d),b=offsetB(d),e=context(a,b)
    if(!e)continue
    const phase=similarity(mono,Math.round(a/stride),Math.round(b/stride),stride,1)
    coarse.push({delta:d,score:e.score+.28*phase-.09*Math.abs(d)/rate})
  }
  coarse.sort((a,b)=>b.score-a.score)
  const seeds:number[]=[]
  const points:(NearbyPoint & {score:number})[]=[]
  const step=Math.max(1,Math.round(rate/6000))
  for(const seed of coarse) {
    if(seeds.some(x=>Math.abs(x-seed.delta)<rate*.024))continue
    seeds.push(seed.delta)
    let best:typeof points[number]|undefined
    for(let d=Math.max(lo,seed.delta-2*stride);d<=Math.min(hi,seed.delta+2*stride);d++) {
      const a=offsetA(d),b=offsetB(d),e=context(a,b)
      if(!e || Math.abs(d)<Math.max(1,Math.round(rate*.001)))continue
      const phase=similarity(windows,a,b,1,step)
      // Without a fade, penalize a boundary step or a slope reversal that
      // stands out above the local waveform on either channel.
      let click=0
      if(job.fade<2)for(const x of windows) {
        const slopeA=x[a+1]-x[a],slopeB=x[b-1]-x[b-2],jump=x[a]-x[b-1]
        const mismatch=Math.abs(jump-slopeA)+Math.abs(jump-slopeB)
        click=Math.max(click,mismatch/(.015+Math.abs(slopeA)+Math.abs(slopeB)+mismatch))
      }
      if(phase<.25 && e.texture<.53 && e.local<.50)continue
      const score=e.score+.34*phase-.14*click-.09*Math.abs(d)/rate+ .12*Math.max(0,phase)**16
      if(!best || score>best.score)
        best={score,frame:frame+d,match:phase>.62?'wave':e.texture>.64?'spectrum':'level'}
    }
    if(best)points.push(best)
    if(seeds.length>=14)break
  }
  points.sort((a,b)=>b.score-a.score)
  const result:NearbyPoint[]=[]
  for(const {frame,match} of points) {
    if(result.every(p=>Math.abs(p.frame-frame)>=rate*.045))result.push({frame,match})
    if(result.length===3)break
  }
  return result
}
