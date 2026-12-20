import {pulse} from './pulse.ts'

export type Meter={beat:number;first:number;beatsPerBar:3|4}

export function attacks(samples:Float32Array,rate:number) {
  const n=Math.floor(50*samples.length/rate)
  if(n<1250 || n>24000)return
  const onset=new Float32Array(n)
  let last=0,treble=0,low=0
  for(let t=0,i=0;t<n;t++) {
    let power=0,high=0,bass=0
    const end=Math.round((t+1)*rate/50)
    for(;i<end;i++) {
      const x=samples[i]
      low+=.23*(x-low)
      bass+=low*low
      power+=x*x
      if(i)high+=(x-samples[i-1])**2
    }
    const rms=Math.sqrt(power)+Math.sqrt(bass),edge=Math.sqrt(high)
    onset[t]=Math.max(0,rms-last)+.55*Math.max(0,edge-treble)
    last=rms;treble=edge
  }
  return onset
}

// The downbeat can only be inferred. Reject unstable phases, equal accents
// and ambiguous groupings. All times here are in reduced PCM frames.
export function meter(samples:Float32Array,rate:number,onset=attacks(samples,rate)):Meter|undefined {
  if(!onset)return
  const n=onset.length
  const tempo=pulse(onset)
  if(!tempo)return
  const step=tempo.seconds*50
  const attack=(at:number)=>{
    const i=Math.round(at)
    return (onset[i]||0)+.65*((onset[i-1]||0)+(onset[i+1]||0))+
      .21*((onset[i-2]||0)+(onset[i+2]||0))
  }
  let phase=0,max=0
  for(let d=0;d<step;d+=.5) {
    let strength=0
    for(let t=d;t<n;t+=step)strength+=attack(t)
    if(strength>max){phase=d;max=strength}
  }
  const accents:number[]=[]
  for(let t=phase;t<n-2;t+=step)accents.push(attack(t))
  const ceiling=3*max/accents.length
  const scores:{size:3|4;index:number;contrast:number}[]=[]
  for(const size of [3,4] as const) {
    const bars=Math.floor(accents.length/size)
    if(bars<12)continue
    const groups=Array.from({length:3},()=>new Float64Array(size))
    const means=new Float64Array(size)
    for(let i=0;i<bars*size;i++) {
      const weight=Math.min(ceiling,accents[i])
      means[i%size]+=weight
      groups[Math.floor(i*3/(bars*size))][i%size]+=weight
    }
    const index=means.indexOf(Math.max(...means))
    const lead=(group:Float64Array)=>{
      let next=0
      for(let i=0;i<size;i++)if(i!==index)next=Math.max(next,group[i])
      return (group[index]-next)/(group[index]+1e-10)
    }
    const contrast=lead(means)
    if(contrast>.13 && groups.every(g=>lead(g)>-.07) && groups.filter(g=>lead(g)>.08).length>=2)
      scores.push({size,index,contrast})
  }
  scores.sort((a,b)=>b.contrast-a.contrast)
  if(!scores.length || scores.length>1 && scores[0].contrast-scores[1].contrast<.08)return
  const {index,size}=scores[0]
  return {beat:tempo.seconds*rate,first:(phase+index*step)*rate/50,beatsPerBar:size}
}

// Shift both cuts by exactly the same amount. Never stretch the music or
// round the length to a beat. End just before the attack, which plays at A.
export function boundaries(grid:Meter,a:number,b:number,rate:number) {
  const {first,beat,beatsPerBar}=grid
  const span=beat*beatsPerBar
  const bars=Math.round((b-a)/span)
  if(bars<2 || Math.abs(b-a-bars*span)>Math.min(.055*beat,.027*rate))return []
  const index=Math.floor((a-first)/span)
  return [index,index+1].map(k=>{
    const start=Math.round(first+k*span-.015*rate)
    return {a:start,b:start+(b-a),beatsPerBar,bars}
  })
}
