import {normalizedCrossCorrelation as ncc} from 'pleco-xa/loop'
import {melspectrogram} from 'pleco-xa/feature'
import {pulse as tempo} from './pulse.ts'
import type {Signal} from './analysis.ts'
import {region,valid,type Choice,type Format} from './loop.ts'

export type Seam = {a:number;b:number;ms:number;score:number}
type Phrase=Pick<Seam,'a'|'b'>
export type DeepRequest = {deep:true;signal:Signal;minSpan:number;reference?:Phrase}
export type StereoRequest = {seam:Seam;windows:Float32Array[];format:Format}

const establishedSpan=.66,longSpan=.75,minGain=.055

// Only revisit short repeats and whole-track fallbacks. A long, verified
// phrase is better evidence than a local likeness near the outro.
export function minSpan(choices:Choice[],format:Format) {
  const best=choices.find(c=>c.strong)
  const span=best?(best.b-best.a)/format.length:0
  const duration=format.length/format.sampleRate
  if(best?.kind==='tag'||span>=longSpan||duration<25||duration>480||format.sampleRate>96000)return
  return Math.max(.67,span+minGain)
}

// Compact mel profiles on a 20 ms grid. Re-anchor once per second so
// fractional samples per frame don't shift the comparison on long songs.
function spectrum(s:Float32Array,rate:number) {
  const bands=40
  const count=Math.floor(s.length*50/rate)
  const power=new Float32Array(count)
  const flux=new Float32Array(count),prev=new Float32Array(bands)
  const vectors=new Float32Array(count*bands)
  const hop=Math.round(rate/50),size=256
  let loudest=-Infinity
  const chunk=new Float32Array(49*hop+size)
  for(let start=0;start<count;start+=50) {
    const offset=Math.round(start*rate/50)-size/2
    chunk.fill(0)
    chunk.set(s.subarray(Math.max(0,offset),offset+chunk.length),Math.max(0,-offset))
    const spec=melspectrogram(chunk,{sr:rate,n_fft:size,hop_length:hop,center:false,
      n_mels:bands,fmin:42,fmax:Math.min(1900,rate*.49)})
    for(let j=0;j<50 && start+j<count;j++) {
      const p=start+j
      let energy=0,sum=0
      for(let k=0;k<size;k++)energy+=chunk[j*hop+k]**2
      power[p]=10*Math.log10(energy/size+1e-14)
      loudest=Math.max(loudest,power[p])
      for(let k=0;k<bands;k++){
        const x=Math.sqrt(spec[k][j])
        const log=Math.log1p(1000*x)
        flux[p]+=Math.max(0,log-prev[k])
        prev[k]=log
        vectors[p*bands+k]=x
        sum+=x*x
      }
      const norm=Math.sqrt(sum)||1
      for(let k=0;k<bands;k++)vectors[p*bands+k]/=norm
    }
  }
  const gate=Math.max(-85,loudest-36)
  function compare(i:number,j:number) {
    if(Math.min(power[i],power[j])<gate)return 0
    let dot=0
    for(let k=0;k<bands;k++)dot+=vectors[i*bands+k]*vectors[j*bands+k]
    return dot-.018*Math.min(12,Math.abs(power[i]-power[j]))
  }
  // Positive changes in log-band energy retain note attacks even when
  // continuous bass dominates the short-time loudness.
  const onset=new Float32Array(count)
  for(let i=1;i<count;i++) {
    let total=0
    for(let j=Math.max(1,i-7);j<=Math.min(count-1,i+7);j++)total+=flux[j]
    onset[i]=Math.max(0,flux[i]-total/15)
  }
  function attacks(i:number,j:number) {
    function similarity(radius:number) {
      const lo=Math.min(radius,i),hi=Math.min(radius,count-j)
      if(lo+hi<28)return 0
      return ncc(onset.subarray(i-lo,i+hi),onset.subarray(j-lo,j+hi))
    }
    return .6*similarity(40)+.4*similarity(140)
  }
  return {count,power,gate,compare,attacks,onset}
}

// Compare both sides of the join at two scales. One shared note or drum
// hit can make the crossfade easy while hiding a change of arrangement.
// Use the same mel frames and onsets for both candidates, with no extra PCM.
function continuity({a,b}:Phrase,features:ReturnType<typeof spectrum>) {
  const {power,count,compare,attacks}=features
  const i=Math.round(a*50),j=Math.round(b*50)
  if(i<0 || j>=count || i>=j)return
  const side=(direction:number)=>{
    let sum=0,weight=0
    for(let k=0;k<125;k++) {
      const x=i+direction*k,y=j+direction*k
      if(x<0 || y>=count)break
      const w=k<40?2:1
      const delta=Math.min(9,Math.abs(power[x]-power[y]))
      sum+=w*(compare(x,y)-.018*delta)
      weight+=w
    }
    return weight?sum/weight:0
  }
  const left=side(-1),right=side(1)
  const accents=attacks(i,j)
  return {accents,quality:.35*(left+right)+.30*Math.min(left,right)+.22*accents}
}

export function longSeams({samples:s,rate}:Signal,minSpan:number,reference?:Phrase):Seam[] {
  const duration=s.length/rate
  if(duration<24.9||duration>480||!s.some(x=>Math.abs(x)>1e-5))return []
  const features=spectrum(s,rate)
  const {power,gate,count,compare,attacks,onset}=features
  const grid=tempo(onset)
  type Candidate={i:number;lag:number;score:number;context:number}
  type Rated=Seam & {classic:number;quality:number;beat:number;peak:number;agreement:number;rhythm:number;rhythmic:boolean}
  const prior=reference && continuity(reference,features)
  function finish(ranked:Rated[]) {
    // Do not search the rest of the list for a weaker substitute if both
    // finalists contradict the verified phrase. Keep a genuine short reprise.
    const shortlist:Rated[]=[]
    for(const p of ranked) {
      if(shortlist.some(q=>Math.abs(q.a-p.a)<.25 && Math.abs(q.b-p.b)<.25))continue
      shortlist.push(p)
      if(shortlist.length===2)break
    }
    return shortlist.filter(p=>{
      if(p.beat<.12 && p.rhythm<.25 && p.agreement<.55)return false
      if(!prior || !reference || (p.agreement>.65 && p.peak>.84))return true
      const candidate=continuity(p,features)
      if(!candidate)return false
      // A return to the first few seconds can restart the pickup. Require
      // convincing continuity when abandoning a later verified entrance.
      if(p.a<3 && reference.a>=5 && p.agreement<.5 && p.beat<.62 &&
        candidate.quality<prior.quality)return false
      if(prior.accents>.5 && candidate.accents<prior.accents-.4 && p.agreement<.55)return false
      // Two arrangements can have different levels, yet share an entire
      // figure with tightly matched attacks. Allow a modest loss only when
      // the longer option clears both absolute and relative checks.
      const loss=prior.quality-candidate.quality
      return loss<=.105 || (loss<=.26 && candidate.quality>=.88 && p.beat>.60 && p.rhythm>.75)
    }).map(({a,b,ms,score})=>({a,b,ms,score}))
  }
  const candidates=new Map<number,Candidate>()
  const wide=new Map<number,Candidate>()
  const gap=Math.ceil(count*minSpan)
  // Keep the original timbre search. Retain a wider set separately so
  // quieter answers aren't crowded out by a loud repeated chorus.
  function comparePhrase(i:number,j:number,metered:boolean) {
    if(power[j]<gate+4||Math.abs(power[i]-power[j])>4.5)return
    const centre=compare(i,j)
    if(centre<(metered ? .48:.55))return
    const close=(centre+compare(i-5,j-5)+compare(i+5,j+5))/3
    if(close<(metered ? .47:.57))return
    let total=0
    for(let k=-40;k<=40;k+=5)total+=compare(i+k,j+k)
    const context=total/17,score=.8*context+.2*close
    const lag=j-i,bucket=Math.round(lag/12)
    if(metered)return score>=.46?{i,lag,score,context}:undefined
    if(centre>=.68&&close>=.64&&score>.60&&score>(candidates.get(bucket)?.score??0))
      candidates.set(bucket,{i,lag,score,context})
    if(score>.51&&score>(wide.get(bucket)?.score??0))wide.set(bucket,{i,lag,score,context})
  }
  const spacing=10*Math.max(1,Math.ceil((count-gap-180)/4400))
  for(let i=40;i<count-gap-140;i+=spacing) {
    if(power[i]<gate+4)continue
    for(let j=i+gap;j<count-140;j++)comparePhrase(i,j,false)
  }

  function inspect({i:anchor,lag,context,score}:Candidate,initial:boolean) {
    const delay=Math.round(lag*rate/50)
    const ms=context>=.70?55:120
    const fade=Math.round(rate*ms/1000)
    const share=lag/count
    const cycles=grid?lag/50/grid.seconds:0
    const dev=(period:number)=>Math.abs(cycles-Math.round(cycles/period)*period)
    const sync=grid?(.06*Math.max(0,1-dev(4)*8)+.035*Math.max(0,1-dev(1)*8))*grid.confidence:0
    let best:Rated|undefined
    // Compare the pre-roll that will actually be mixed. Leave room
    // for the later full-rate alignment on both channels.
    for(let step=anchor-4;step<=anchor+4;step++) {
      const a=Math.round(step*rate/50),b=a+delay
      if(a<.8*rate||b>s.length-1.9*rate)continue
      if(power[step]<gate+4||power[step+lag]<gate+4)continue
      const ref=s.subarray(a-fade,a)
      let peak=-1,shift=0
      const radius=Math.round(rate*.011)
      for(let d=-radius;d<=radius;d++) {
        const corr=ncc(ref,s.subarray(b+d-fade,b+d))
        if(corr>peak){peak=corr;shift=d}
      }
      if(peak<.38)continue
      const evidence=neighbourhood(s,rate,a,b+shift,gate)
      if(!evidence)continue
      const {delta,contrast,agreement,rhythm}=evidence
      const beat=attacks(step,step+lag)
      const quality=score+.085*peak+.042*agreement+.015*rhythm-.021*delta-.004*contrast
      const offset=.001*Math.abs(step-anchor)
      const classic=quality+.16*delay/s.length-offset
      const rhythmic=!!grid&&beat>.38&&sync>.01&&peak>.5&&agreement>.20&&rhythm>.38
      // A very different arrangement needs several independent signs of
      // a match. Coverage alone never gets it through the quality gate.
      if(!initial && quality<.67 && !(quality>.49 && rhythmic))continue
      const grade=quality+sync+(grid ? .22:.045)*beat+1.18*Math.min(.93,share)-offset-.01*Math.max(0,5-step/50)
      if(!best||(initial?classic>best.classic:grade>best.score))
        best={a:step/50,b:(step+lag)/50,ms,score:grade,classic,quality,beat,peak,agreement,rhythm,rhythmic}
    }
    return best
  }

  const primary=[...candidates.values()].sort((a,b)=>b.score-a.score).slice(0,20)
  const picks:Rated[]=[]
  for(const c of primary) {
    const best=inspect(c,true)
    if(best && best.classic>.84)picks.push(best)
  }
  picks.sort((x,y)=>y.classic-x.classic)
  const original=picks[0]
  // minSpan encodes the shortest acceptable extension of the quick pass.
  const strongQuick=minSpan>=establishedSpan+minGain
  if(!strongQuick && original && ((original.b-original.a)/duration>=longSpan ||
    (original.quality>.95 && original.beat>.7 && original.rhythm>.7)))return finish(picks)
  // Four-beat intervals supply additional hypotheses. Keep non-metered
  // candidates for tempo changes, pickups and other time signatures.
  const pool=[...wide.values()]
  if(grid) {
    const unit=grid.seconds*50
    for(let beats=4*Math.ceil(gap/(4*unit));beats*unit<count-180;beats+=4) {
      const lag=Math.round(beats*unit)
      let best:Candidate|undefined,value=0
      for(let i=40;i<count-lag-140;i+=3) {
        if(power[i]<gate+4)continue
        const c=comparePhrase(i,i+lag,true)
        if(!c)continue
        const v=c.score+.24*attacks(i,i+lag)
        if(v>value){best=c;value=v}
      }
      if(best)pool.push(best)
    }
  }
  const ranked=pool.map(c=>({c,value:c.score+.24*attacks(c.i,c.i+c.lag)+.95*Math.min(.9,c.lag/count)}))
    .sort((a,b)=>b.value-a.value)
  for(const {c} of ranked.slice(0,18)) {
    const best=inspect(c,false)
    if(best)picks.push(best)
  }
  picks.sort((x,y)=>y.score-x.score)
  let rankedPicks=picks
  if(strongQuick) {
    // Protect established first-pass loops. A sustained chord can be
    // convincing without detectable meter, but needs waveform agreement.
    const best=picks[0]
    rankedPicks=best && best.quality>.9 && best.agreement>.7 && (!grid||best.beat>.45)?[best]:[]
  } else if(original) {
    // Compare the winner to the original once. If it fails the guard,
    // don't keep trying lower-ranked alternatives until one sneaks in.
    // Leave correlation headroom above the .35 native verification
    // threshold. A marginal downmix can lose the match in stereo.
    const extension=picks.find(p=>p.a>=3 && p.peak>=.4 && p.b-p.a>=original.b-original.a+minGain*duration)
    function prefer(p:Rated,original:Rated) {
      const gain=(p.b-p.a-original.b+original.a)/duration
      // Don't trade a settled phrase for a marginal extension, a
      // restart at the intro, or weaker attacks on a similar period.
      if(gain<.08 || p.score<original.score+.01)return false
      if(gain<.15 && original.beat>.5 && p.beat<original.beat)return false
      if(original.agreement>.6 && original.rhythm>.6 && p.agreement<.3)return false
      if(p.rhythmic && gain>=.20 && p.quality>.59)return true
      if(p.quality>.79 && p.beat>.36)return true
      return p.quality>.67 && p.peak>.65 && (p.beat>.6||p.rhythm>.65)
    }
    const improved=extension && prefer(extension,original)?[extension]:[]
    rankedPicks=[...improved,original,...picks.filter(p=>p.classic>.84)]
  }
  return finish(rankedPicks)
}

function neighbourhood(s:Float32Array,rate:number,a:number,b:number,gate:number) {
  const step=Math.round(rate*.04)
  const riseA=new Float32Array(29),riseB=new Float32Array(29)
  let delta=0,contrast=0,agreement=0,live=0,lastA=0,lastB=0
  for(let j=-12;j<18;j++) {
    let x=0,y=0,xy=0
    for(let i=j*step;i<(j+1)*step;i++) {
      const p=s[a+i],q=s[b+i]
      x+=p*p;y+=q*q;xy+=p*q
    }
    const va=10*Math.log10(x/step+1e-15),vb=10*Math.log10(y/step+1e-15)
    const level=Math.abs(va-vb)
    if(Math.min(va,vb)>gate)live++
    if(j>=-4&&j<4)delta+=level/8
    contrast+=Math.min(12,level)/30
    agreement+=xy/Math.sqrt(x*y+1e-20)/30
    if(j>-12) {
      riseA[j+11]=Math.min(15,Math.max(0,va-lastA))
      riseB[j+11]=Math.min(15,Math.max(0,vb-lastB))
    }
    lastA=va;lastB=vb
  }
  const rhythm=ncc(riseA,riseB)
  if(live<24||delta>2.8||contrast>4.5)return
  return {delta,contrast,agreement,rhythm}
}

// Each channel below contains two 640 ms windows, centred on A and B.
// Keep native-rate loops and correlation work entirely in the worker.
export function checkSeam({seam,windows,format}:StereoRequest):Choice|undefined {
  const sr=format.sampleRate
  const half=Math.round(sr*.32)
  const radius=Math.round(sr*.011)
  const fade=Math.round(sr*seam.ms/1000)
  const channels=windows.filter(x=>x.length===half*4 && x.some(y=>Math.abs(y)>1e-6))
  if(!channels.length || fade<2 || fade+radius>=half)return
  const left=channels[0],right=channels[1]??left
  let l=0,r=0,sum=0
  const mono=new Float32Array(left.length)
  for(let i=0;i<left.length;i++) {
    mono[i]=(left[i]+right[i])*.5
    l+=left[i]**2;r+=right[i]**2;sum+=mono[i]**2
  }
  const y=sum<(l+r)*.04 ? (l>r?left:right) : mono
  const ref=y.subarray(half-fade,half)
  let best=-1,offset=0
  for(let d=-radius;d<=radius;d++) {
    const b=3*half+d
    const corr=ncc(ref,y.subarray(b-fade,b))
    if(corr>best){best=corr;offset=d}
  }
  if(best<.35)return
  // Catch stereo-only dropouts, phase cancellation and entrances from
  // a dying tail. A downmix can hide all three.
  let agreement=0
  const b=3*half+offset
  const levels=[[0,0],[0,0]]
  const mismatch=(x:number,y:number)=>Math.abs(10*Math.log10((x+1e-8)/(y+1e-8)))
  for(const ch of channels) {
    const pre=ch.subarray(half-fade,half),post=ch.subarray(b-fade,b)
    agreement+=ncc(pre,post)/channels.length
    for(const side of [-1,0]) {
      let x=0,y=0
      const width=Math.round(.14*sr)
      for(let k=side*width;k<(side+1)*width;k++) {
        x+=ch[half+k]**2
        y+=ch[b+k]**2
      }
      if(mismatch(x,y)>7)return
      levels[side+1][0]+=x
      levels[side+1][1]+=y
    }
  }
  if(agreement<.20 || levels.some(([x,y])=>mismatch(x,y)>4.5))return
  const points=region(seam.a*sr,seam.b*sr+offset,format,seam.ms)
  if(valid(points,format))return {...points,kind:'match',strong:true}
}
