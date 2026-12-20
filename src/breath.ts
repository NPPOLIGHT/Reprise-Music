import {describe,type Signal} from './analysis.ts'
import {pulse} from './pulse.ts'
import {region,type Choice} from './loop.ts'

// A sustained ending can lead into a different phrase. Unlike recurrence
// analysis this asks how the mixed transition sounds, not whether A and B
// are interchangeable. It can never establish a strict or automatic loop.
export function breath(signal:Signal,info=describe(signal)):Choice|undefined {
  if(!info?.onset)return
  const {samples,rate,stride}=signal
  const {hop,onset,center,grid,features:{power,pitch,count}}=info
  const dt=hop/rate,duration=samples.length/rate
  if(duration<30 || duration>480 || rate*stride>96000)return
  const frame=(s:number)=>Math.round(s/dt)
  const ref=power.slice().sort()[Math.floor(.75*count)]
  if(!(ref>-70))return
  // Find a quiet, sustained release, following the last audible phrase.
  // The relative threshold adapts to mastering level. Allow digital padding
  // at the end but never use it as the overlap.
  let last=count-1
  while(last>0 && power[last]<ref-38)last--
  const width=Math.max(1,frame(.12))
  function level(i:number) {
    let sum=0
    for(let j=i-width;j<=i+width;j++)sum+=power[j]
    return sum/(2*width+1)
  }
  let release=last-width
  const left=Math.max(frame(duration*.7),last-frame(12))
  while(release>left && level(release)<ref-23)release--
  if(release<=left || (last-release)*dt<1.05 || (last-release)*dt>8)return
  const start=release*dt+center/rate
  // Do not enter on a rest followed by one more attack. Require a
  // gradually decaying bed, with little change of the sustained chord.
  const dot=(i:number,j:number)=>{
    let v=0
    for(let k=0;k<12;k++)v+=pitch[12*i+k]*pitch[12*j+k]
    return Math.max(0,v)
  }
  const reference=level(release)
  if(reference>ref-19)return // a hard cutoff can also cross the threshold
  let follow=0,low=reference
  const step=frame(.25)
  for(let i=release;i<=last;i++){
    const v=power[i]
    if(v>ref-16 || v>low+8)return
    if(i+width<count)low=Math.min(low,level(i))
    if(i>release)follow+=dot(i,i-step)
  }
  if(follow/(last-release)<.7 || reference-low<6 || level(release-frame(1.2))<reference+2)return

  // An unmetered intro or outro may suppress the full-song pulse. Reuse the
  // middle onsets in that case. No tempo means no claim of bar alignment.
  const margin=Math.floor(onset.length*.1)
  const beat=grid?grid.beat/rate:pulse(onset.subarray(margin,onset.length-margin))?.seconds
  const unit=beat??.5
  const bars=grid?.beatsPerBar??4
  const lengths=beat?[2,2.5,3,3.5,4,4.5,5,6]:[3,4,5]
  const fades=new Set(lengths.map(k=>Math.min(3,Math.max(1.2,k*unit))))
  let first=0
  while(first<release && power[first]<ref-28)first++
  const earliest=first*dt+.35
  const latest=Math.min(duration*.18,first*dt+14)
  if(earliest>=latest)return
  const divisor=beat?unit*bars:.25
  const floor=Math.ceil(Math.max(duration*.72,start-latest)/divisor)
  const ceiling=Math.floor((start+unit-earliest)/divisor)
  // Only the two short edge windows need smoothed power. Compute the
  // ramps once. The slider, markers and player all use original frames.
  const envelope=new Float32Array(count),energy=new Float32Array(count)
  function prepare(from:number,to:number) {
    for(let i=Math.max(width,from);i<=Math.min(count-1-width,to);i++) {
      envelope[i]=level(i)
      energy[i]=10**(envelope[i]/10)
    }
  }
  prepare(0,frame(latest+2)+1)
  prepare(release-frame(unit)-1,count)
  const ramps=Array.from(fades,fade=>{
    const length=frame(fade)
    const gains=Float32Array.from({length},(_,k)=>Math.sin((k+.5)/length*Math.PI/2)**2)
    return {fade,gains}
  })
  // Reject a sharp re-entry just after the fade too. Both piano attacks
  // and a drum pickup can be loud even if the preceding notes are soft.
  const abrupt=new Uint8Array(frame(latest)+2)
  for(let i=step+width;i<abrupt.length;i++) {
    for(let j=i;j<i+frame(1.5);j++) {
      if(envelope[j]-envelope[j-step]>9 || power[j]-power[j-step]>13) {abrupt[i]=1;break}
    }
  }
  const history=new Float32Array(frame(3))
  const half=frame(.5),long=frame(.8)
  let best=-Infinity,chosen:Choice|undefined
  const sampleRate=Math.round(rate*stride)
  const format={sampleRate,length:samples.length*stride}
  // Match two quiet musical textures. Score the power of the actual
  // equal-power ramp, penalising bumps, sudden attacks and harmonic clashes.
  for(let m=floor;m<=ceiling;m++) {
    const period=divisor*m
    for(let d=-.5;d<=1;d+=beat ? .25 : .5) {
      const tail=start+d*unit,head=tail-period
      if(head<earliest || head>latest)continue
      const ia=frame(head-center/rate),ib=frame(tail-center/rate)
      if(ia<Math.max(step,width) || ib>last-step || envelope[ib]>ref-17 || envelope[ib]<ref-32)continue
      candidate: for(const {fade,gains} of ramps) {
        const frames=gains.length
        if(tail+fade>duration-.08 || head+fade>latest ||
           ib+frames+width>=count || period<4*fade || abrupt[ia+frames])continue
        let harmony=0,weight=0,stability=0,jump=0,mean=0,surge=0
        let previous=envelope[ib],quiet=0
        for(let k=0;k<frames;k++) {
          const i=ia+k,j=ib+k,p=envelope[i],wet=gains[k]
          if(power[i]>ref-1)continue candidate
          const mixed=10*Math.log10(energy[j]*(1-wet)+energy[i]*wet)
          // A series of small steps can still sound like a rushed entrance.
          history[k]=mixed
          if(k>=step && mixed-history[k-step]>9)continue candidate
          surge=Math.max(surge,mixed-history[Math.max(0,k-half)]-8,
            mixed-history[Math.max(0,k-long)]-10)
          const w=wet*(1-wet)
          weight+=w
          harmony+=dot(i,j)*w
          stability+=dot(i,i-step)
          jump=Math.max(jump,Math.abs(mixed-previous))
          previous=mixed
          mean+=p
          if(p<ref-25)quiet++
        }
        harmony/=weight
        stability/=frames
        const gain=mean/frames-reference
        if(surge>5 || quiet>frames*.2 || harmony<.28 || stability<.46 ||
           gain<5 || gain>20 || jump>Math.max(4,55*dt))continue
        const score=harmony+.3*stability-.065*jump-.05*surge-.025*Math.abs(gain-12)
          -.13*Math.abs(fade/unit-bars)-.06*Math.abs(d-.75)-.12*head/latest
        if(score>best) {
          best=score
          const a=Math.round((head+fade)*sampleRate)
          const points=region(a,a+Math.round(period*sampleRate),format,1000*fade)
          chosen={...points,kind:'match',method:'breath',strong:false}
        }
      }
    }
  }
  return best>.12?chosen:undefined
}
