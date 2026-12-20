import {attacks,meter,boundaries} from './bars.ts'
import {tiers} from './tiers.ts'
import {continuations,type Verdict} from './continuation.ts'
import { chroma_stft } from 'pleco-xa/feature'
import { normalizedCrossCorrelation as ncc } from 'pleco-xa/loop'
import { region, valid, type Choice, type Format } from './loop.ts'

export type Signal = { samples: Float32Array; rate: number; stride: number }
type Pair = { a:number; b:number; similarity:number; alignment:number; score:number; brief?:boolean }
export type Match = Pair & Pick<Choice,'bars'|'beatsPerBar'> & {delta:number;rhythm:number;texture:number;balanced:number;path?:Verdict[]}

// Use the same phase decision for the complete song, even when processing
// in small chunks. Keep the 97-frame sampling grid anchored to frame zero.
export class Downmix {
  private left=0
  private right=0
  private mix=0
  measure(l:Float32Array,r:Float32Array,offset=0) {
    for(let i=(97-offset%97)%97;i<l.length;i+=97) {
      this.left+=l[i]*l[i]
      this.right+=r[i]*r[i]
      this.mix+=(l[i]+r[i])**2
    }
  }
  write(l:Float32Array,r:Float32Array,stride:number,samples:Float32Array) {
    const solo=this.mix<(this.left+this.right)*.15 || l===r
    const main=this.left>=this.right?l:r
    for(let i=0,j=0;i<samples.length;i++) {
      let sum=0
      const stop=j+stride
      if(solo)for(;j<stop;j++)sum+=main[j]
      else for(;j<stop;j++)sum+=.5*(l[j]+r[j])
      samples[i]=sum/stride
    }
  }
}

export function reduce(channels: Float32Array[], sampleRate: number): Signal {
  const l=channels[0],r=channels[1]??l
  const stride=Math.max(1,Math.round(sampleRate/4200))
  const samples=new Float32Array(Math.floor(l.length/stride))
  const mix=new Downmix()
  mix.measure(l,r)
  mix.write(l,r,stride,samples)
  return {samples, rate:sampleRate/stride, stride}
}

const FFT = 512
export function profiles(samples: Float32Array, rate: number, hop: number) {
  const count = Math.floor((samples.length - FFT) / hop) + 1
  const pitch = new Float32Array(count*12)
  const power = new Float32Array(count)
  const tone = new Float32Array(count)
  let loudest = -Infinity
  // Bound peak STFT memory on phones. Frames at chunk boundaries have
  // the same overlap as frames in the middle of a chunk.
  for (let k=0; k<count; k+=96) {
    const size = Math.min(count-k,96)
    const y = samples.subarray(k*hop,(k+size-1)*hop+FFT)
    // Pleco 2.0.5's declarations omit STFT options and require some defaults.
    const options = {S:null,sr:rate,n_fft:FFT,hop_length:hop,tuning:0,center:false,norm:2,
      n_chroma:12,ctroct:5}
    const chroma = chroma_stft(y,options)
    for (let t=0; t<size; t++) {
      const idx = k+t
      let mean = 0, ss = 0, high = 0, norm = 0
      for (const c of chroma) mean += c[t]/12
      // Remove some common broadband energy. Otherwise unrelated noise
      // windows both look like a perfect, flat 12-note chord.
      for (let c=0; c<12; c++) {
        const v = chroma[c][t]-0.85*mean
        pitch[idx*12+c] = v
        norm += v*v
      }
      norm = Math.sqrt(norm) || 1
      for (let c=0; c<12; c++) pitch[idx*12+c] /= norm
      for (let i=idx*hop; i<idx*hop+FFT; i++) {
        ss += samples[i]**2
        if (i>idx*hop) high += (samples[i]-samples[i-1])**2
      }
      power[idx] = 10*Math.log10(ss/FFT+1e-15)
      tone[idx] = 10*Math.log10((high+1e-15)/(ss+1e-15))
      loudest = Math.max(loudest,power[idx])
    }
  }
  const gate = Math.max(-88, loudest-38)
  function compare(i:number,j:number) {
    if (power[i]<gate || power[j]<gate) return 0
    let likeness = 0
    for (let c=0;c<12;c++) likeness += pitch[i*12+c]*pitch[j*12+c]
    const volume = Math.abs(power[i]-power[j])
    const brightness = Math.abs(tone[i]-tone[j])
    return 0.63*Math.max(0,likeness)+0.23/(1+volume/6)+0.14/(1+brightness/4)
  }
  return {compare,power,gate,count,pitch}
}


// Compare short windows on both sides of a prospective splice. A repeated
// phrase can have a different mix or reverb even when its timing is intact.
// Look at attack timing, local level and waveform agreement separately.
function landing(s:Float32Array,rate:number,a:number,b:number,gate:number,brief=false,anchored=false) {
  const step=Math.max(1,Math.round(rate*.04))
  const n=Math.min(brief ? 40 : 84,Math.floor((s.length-b)/step))
  const level:number[]=[],quality:number[]=[],riseA:number[]=[],riseB:number[]=[]
  let lastA=-120,lastB=-120,balanced=0,total=0
  for(let t=0;t<n;t++) {
    let p=0,q=0,pq=0,r=0,u=0
    for(let i=t*step;i<(t+1)*step;i++) {
      const x=s[a+i],y=s[b+i]
      p+=x*x;q+=y*y;pq+=x*y
      if(i){r+=(x-s[a+i-1])**2;u+=(y-s[b+i-1])**2}
    }
    const va=10*Math.log10(p/step+1e-14),vb=10*Math.log10(q/step+1e-14)
    const delta=Math.abs(va-vb),correlation=pq/Math.sqrt(p*q+1e-23)
    const brightness=Math.abs(10*Math.log10((r+1e-14)/(u+1e-14)))
    const live=Math.min(va,vb)>gate
    if(t) {
      riseA.push(Math.max(0,Math.min(14,va-lastA)))
      riseB.push(Math.max(0,Math.min(14,vb-lastB)))
    }
    lastA=va;lastB=vb
    const similar=live?1/(1+delta/4+brightness/7):0
    total+=similar
    if(live && delta<3.5 && brightness<5)balanced++
    level.push(delta)
    quality.push(live ? .64*Math.max(0,correlation)+.36*similar : 0)
  }
  let score=-Infinity,shift=0,delta=99
  for(let i=4;i<n-7 && (!anchored||i===4);i++) {
    // The actual crossfade uses pre-roll. Keep the cut inside the repetition,
    // away from the start of a different verse, pickup or final decay.
    const diff=(level[i-2]+level[i-1]+level[i]+level[i+1])/4
    const at=(quality[i-2]+2*quality[i-1]+2*quality[i]+quality[i+1])/6
    const side=Math.min(quality[i-3],quality[i+2])
    const weight=at+.16*side-.036*diff-.001*i
    if(weight>score){score=weight;shift=i*step;delta=diff}
  }
  const rhythm=ncc(Float32Array.from(riseA),Float32Array.from(riseB))
  return {shift,delta,rhythm:Number.isFinite(rhythm)?rhythm:0,texture:total/n,balanced:balanced/n}
}

// Both search modes share one set of features in the worker.
export function describe({samples,rate}:Signal) {
  const duration=samples.length/rate
  if(duration<7 || duration>1200 || !samples.some(x=>Math.abs(x)>1e-5))return
  const hop=Math.round(rate*Math.max(.05,duration/5600))
  const onset=attacks(samples,rate)
  const grid=onset?meter(samples,rate,onset):undefined
  return {hop,center:FFT/2,features:profiles(samples,rate,hop),onset,grid}
}

// Find long, ordered repetitions. A good B has the same continuation as
// A, even when the music before A was a unique introduction.
export function search(signal:Signal,info=describe(signal)):Match[] {
  if(!info)return []
  const {samples,rate,stride}=signal
  const duration=samples.length/rate
  const {features,hop,grid}=info
  const {compare,power,gate,count} = features
  const fps = rate/hop
  const context = Math.max(6, Math.round(Math.min(3.2,duration*0.105)*fps))
  const gap = Math.floor(Math.max(4,duration*0.32)*fps)
  const from = Math.ceil(Math.min(0.6,duration*0.045)*fps)
  const grouped = new Map<number,Pair>()
  const skip = Math.max(1,Math.round(fps*0.12))
  // Recordings often finish the second refrain just before the fade. Keep
  // large spans with a shorter matching continuation in a separate pool so
  // repeated single beats cannot evict a longer, more distinctive phrase.
  const brief = new Map<number,Pair>()
  const nearEnd = Math.min(context,Math.round(1.6*fps))
  const last = count-nearEnd
  for (let i=from; i<Math.min(count*0.48,last-gap); i++) {
    if (power[i]<gate) continue
    for (let j=Math.max(i+gap,Math.floor(0.52*count)); j<last; j++) {
      if (power[j]<gate || Math.abs(power[j]-power[i])>8 || compare(i,j)<0.65) continue
      // Early rejection before comparing a full sequence of pitch vectors.
      if (compare(i+2,j+2)+compare(i+4,j+4)<1.1) continue
      const full = j+context<count
      const wide = (j-i)>.64*count && nearEnd<context
      if (!full && !wide) continue
      let match = 0, n = 0, d = 0
      for (; d<nearEnd; d+=skip) {
        match += compare(i+d,j+d)
        n++
      }
      const early = match/n
      if (full) for (; d<context; d+=skip) {
        match += compare(i+d,j+d)
        n++
      }
      const similarity = full ? match/n : 0
      const short = wide && early>.82 && early>similarity+.025
      if (similarity < 0.67 && !short) continue
      let behind = 0
      for (let d=1; d<=4 && d<=i; d++) behind += compare(i-d,j-d)/4
      const nearIntro=Math.max(0,1-i/(fps*Math.min(6,duration*.08)))
      const weight=.075*behind+.075*(j-i)/count-.085*nearIntro
      const bucket = Math.round(2*(j-i)/fps)
      const a=i*hop+FFT/2,b=j*hop+FFT/2
      const score=similarity+weight
      if (similarity>=.67 && score>(grouped.get(bucket)?.score??0))
        grouped.set(bucket, {a,b,similarity,alignment:0,score})
      if (short && early+weight>(brief.get(bucket)?.score??0))
        brief.set(bucket,{a,b,similarity:early,alignment:0,score:early+weight,brief:true})
    }
  }
  // Leave five of the existing fourteen alignment slots open for longer
  // periods. Keep the original dense search and native PCM checks bounded.
  const sorted = [...grouped.values()].sort((x,y)=>y.score-x.score)
  const shortlist = sorted.slice(0,9)
  const wide=(m:Pair)=>m.score+.38*(m.b-m.a)/samples.length-(m.brief ? .035 : 0)
  for(const m of sorted.concat([...brief.values()]).sort((x,y)=>wide(y)-wide(x))) {
    if(shortlist.length >= 14)break
    if(!shortlist.includes(m))shortlist.push(m)
  }
  const results:Match[]=[]
  for (const m of shortlist) {
    const length = Math.min(Math.round(rate*0.52),samples.length-m.b-hop-1)
    const ref = samples.subarray(m.a,m.a+length)
    let best = -1, delta = 0
    for (let d=-hop; d<=hop; d++) {
      const other = samples.subarray(m.b+d,m.b+d+length)
      const corr = ncc(ref,other)
      if (corr > best) { best = corr; delta = d }
    }
    const {shift,...evidence}=landing(samples,rate,m.a,m.b+delta,gate,m.brief)
    const score=m.score+.19*best+.15*evidence.rhythm+.15*evidence.texture-.016*evidence.delta
    results.push({...m,...evidence,alignment:best,a:(m.a+shift)*stride,b:(m.b+delta+shift)*stride,score})
    // Keep the unquantized cut as an independent option. A repeating
    // period alone does not imply that the actual downbeat is a good cut.
    if(!m.brief && best>.28) {
      const lead=4*Math.round(rate*.04)
      const lag=m.b+delta-m.a
      const cuts:({a:number;b:number}&Pick<Choice,'bars'|'beatsPerBar'>)[]=
        grid?boundaries(grid,m.a+shift,m.b+delta+shift,rate):[]
      // The loudest local match often sits near the END of a repetition.
      // Trace its fixed lag backwards until the common passage starts.
      // Re-test the earlier entrance so we can actually hear its response.
      if(best>.46) {
        const step=Math.round(rate*.25)
        let from=m.a,gaps=0
        for(let i=m.a-step;i>Math.max(rate*.5,m.a-rate*18);i-=step) {
          const q=ncc(samples.subarray(i,i+step),samples.subarray(i+lag,i+lag+step))
          if(q>.38) {from=i;gaps=0}
          else if(++gaps>1)break
        }
        const a=from+Math.round(.65*rate),b=a+lag
        if(a<m.a+shift-rate*1.25) {
          cuts.push({a,b})
          if(grid)cuts.push(...boundaries(grid,a,b,rate))
        }
      }
      for(const {a,b,bars,beatsPerBar} of cuts) {
        if(a<rate*.7 || b+rate*3.25>samples.length)continue
        const {shift:at,...proof}=landing(samples,rate,a-lead,b-lead,gate,false,true)
        if(at!==lead || proof.delta>2.7 || proof.balanced<.55)continue
        const i=Math.round((a-FFT/2)/hop),j=Math.round((b-FFT/2)/hop)
        let similarity=0,n=0
        for(let k=0;k<context && j+k<count;k+=skip){similarity+=compare(i+k,j+k);n++}
        if(!n || (similarity/=n)<.76)continue
        const width=Math.round(.52*rate)
        const align=ncc(samples.subarray(a,a+width),samples.subarray(b,b+width))
        if(align<.28 && proof.rhythm<.56)continue
        const merit=m.score-m.similarity+similarity+.19*align+.15*proof.rhythm+
          .15*proof.texture-.016*proof.delta+(bars ? .048 : 0)
        results.push({...proof,similarity,score:merit,alignment:align,a:a*stride,b:b*stride,bars,beatsPerBar})
      }
    }
    // Try a second entrance to a recurring phrase, e.g. after a vocal
    // pickup. Recheck its own chroma, rather than inheriting the first cut.
    if(best>.48 && !m.brief) {
      let alternate:Match|undefined
      for(const offset of [-6,-4.5,-3,-1.5,1.5,3,4.5]) {
        const start=m.a+Math.round(offset*rate),end=m.b+delta+Math.round(offset*rate)
        if(start<rate*.65 || end+rate*3.5>samples.length)continue
        const {shift:move,...extra}=landing(samples,rate,start,end,gate)
        if(extra.balanced<.65 || extra.delta>1.8 || extra.texture<.5)continue
        const at=start+move,bt=end+move,span=Math.round(.52*rate)
        const align=ncc(samples.subarray(at,at+span),samples.subarray(bt,bt+span))
        if(align<.39 || Math.abs(at-(m.a+shift))<1.35*rate)continue
        const i=Math.round((start-FFT/2)/hop),j=Math.round((end-FFT/2)/hop)
        let similarity=0,n=0
        for(let k=0;k<context && k+j<count;k+=skip){similarity+=compare(i+k,j+k);n++}
        if(!n || (similarity/=n)<.77)continue
        const nextScore=m.score-m.similarity+similarity+.19*align+.15*extra.rhythm+.15*extra.texture-.016*extra.delta
        if(!alternate || nextScore>alternate.score)
          alternate={...extra,similarity,a:at*stride,b:bt*stride,score:nextScore,alignment:align}
      }
      if(alternate)results.push(alternate)
    }
  }
  // Follow each candidate *after* placement. Comparing only the seed
  // misses shifts introduced by landing(), downbeat placement and pickups.
  const follow=continuations(samples,rate,hop,FFT,features,grid?grid.beat*grid.beatsPerBar/rate:undefined)
  for(const m of results) {
    m.path=follow(m.a/stride,m.b/stride)
    const {grade,quality}=m.path[10]
    m.score+=.24*quality+(grade==='strict' ? .22 : grade==='natural' ? .09 : grade==='short' ? -.08 : -.22)
  }
  // Paged playback verifies only its first few candidates. Preserve the
  // strong phrases as well as wide options when choosing that subset.
  const quality=(m:Match)=>m.score-(m.brief ? .065 : 0)-Math.max(0,.56-m.balanced)
  const priority=(m:Match)=>quality(m)+.65*(m.b-m.a)/(stride*samples.length)
  const qualityOrder=results.sort((x,y)=>quality(y)-quality(x))
  const wideOrder=[...results].sort((x,y)=>priority(y)-priority(x))
  const order:Match[]=[]
  // Interleave high-quality and wider periods before spending the remaining
  // stereo reads on alternative entrances for the same period.
  for(let i=0;i<6;i++) {
    const m=(i===1||i===4?wideOrder:qualityOrder).find(p=>
      !order.some(q=>Math.abs(q.b-q.a-(p.b-p.a))<rate*stride*.45))
    if(m)order.push(m)
  }
  const other=qualityOrder.filter(c=>!order.includes(c))
  for(const candidate of other.filter(c=>c.bars||order.some(p=>p.bars && Math.abs(p.b-p.a-(c.b-c.a))<rate*stride*.45)).slice(0,2))
    order.splice(Math.min(4,order.length),0,candidate)
  return [...order,...other.filter(c=>!order.includes(c))].slice(0,14)
}

// At a given musical lag, prefer a cut with comparable levels on each side.
// Compare A-before to B-before (and likewise after). A deliberate crescendo
// or a rest shared by both occurrences is not a discontinuity.
function balance(channels:Float32Array[],a:number,b:number,rate:number,anchored=false) {
  const step=Math.max(1,Math.round(.04*rate))
  let best=Infinity,move=0,loss=Infinity
  const blocks:{x:number;y:number;xy:number}[]=[]
  const count=24
  for(let j=-count;j<count;j++) {
    let x=0,y=0,xy=0
    const pos=j*step
    if(a+pos>=0 && b+pos+step<=channels[0].length) {
      for(const s of channels)for(let i=pos;i<pos+step;i+=4) {
        const p=s[a+i],q=s[b+i]
        x+=p*p;y+=q*q;xy+=p*q
      }
    }
    blocks.push({x,y,xy})
  }
  function test(start:number,n:number) {
    let x=0,y=0,xy=0
    for(let i=start;i<start+n;i++) {
      const z=blocks[count+i];x+=z.x;y+=z.y;xy+=z.xy
    }
    return {level:Math.abs(10*Math.log10((x+1e-10)/(y+1e-10))),corr:xy/Math.sqrt(x*y+1e-20)}
  }
  for(let d=anchored?0:-10;d<=(anchored?0:10);d++) {
    if(a+d*step<rate*.25 || b+(d+5)*step>=channels[0].length)continue
    const near=test(d-2,5)
    const delta=(test(d-4,4).level+test(d,4).level)*.36+
      (test(d-14,14).level+test(d,14).level)*.14
    const score=delta-.98*near.corr+.045*Math.abs(d)
    if(score<best) {move=d*step;best=score;loss=delta}
  }
  return {move,loss,entryLevel:test(0,4).level}
}

// The same verifier runs on original stereo samples, whether they come from
// a full buffer or a pair of small windows in a paged track.
export const reviewSeconds={before:1.05,after:1.95}
export function verify(m:Match,channels:Float32Array[],sampleRate:number) {
  const length=channels[0].length
  const radius=Math.ceil(sampleRate*.00125)
  const start=Math.round(sampleRate*.085),width=Math.round(sampleRate*.19)
  if(m.a<start || m.b+width+radius>length || m.b<=m.a)return
  const refs=channels.map(y=>y.subarray(m.a-start,m.a-start+width))
  let best=-1,b=m.b
  for(let p=m.b-radius;p<=m.b+radius;p++) {
    let corr=0
    for(let ch=0;ch<channels.length;ch++)
      corr+=ncc(refs[ch],channels[ch].subarray(p-start,p-start+width))
    corr/=channels.length
    if(corr>best){best=corr;b=p}
  }
  const lo=Math.min(m.a,Math.round(sampleRate)),hi=Math.min(length-b,Math.round(sampleRate*1.9))
  let long=0
  for(const y of channels)long+=ncc(y.subarray(m.a-lo,m.a+hi),y.subarray(b-lo,b+hi))/channels.length
  const exact=best>=.75 && long>=.62 && m.similarity>=.78
  const musical=m.similarity>=.78 && best>=.39 && long>=.21 && m.delta<2.6 &&
    m.balanced>=.61 && m.rhythm>=.36 && m.texture>.51
  const repeated=m.similarity>=.75 && best>=.52 && long>=.42 && m.delta<2.8 && m.balanced>=.56
  // Two takes can share harmony and accents with little sample correlation.
  // Accept them only if most of the 3 s sequence agrees in timbre and level.
  const alternate=m.similarity>=.765 && m.balanced>=.81 && m.rhythm>=.48 &&
    m.texture>.61 && m.delta<2 && best>.16
  const {move,loss,entryLevel}=balance(channels,m.a,b,sampleRate,!!m.bars)
  // Require extra stereo evidence for the short continuation near a fade.
  const supported=!m.brief || (entryLevel<4.5 && long>=.21 && (m.rhythm>=.35 || best>.73))
  // Short peaks can coincide inside unrelated phrases. Only extended
  // agreement can earn the strict slot. Short pickups remain auditionable.
  const sidesMatch=()=>{
    const a=m.a+move,at=b+move
    const pre=Math.round(.5*sampleRate),post=Math.round(1.35*sampleRate)
    return a>=pre && at+post<=length && channels.every(y=>
      ncc(y.subarray(a-pre,a),y.subarray(at-pre,at))>=.48 &&
      ncc(y.subarray(a,a+post),y.subarray(at,at+post))>=.56)
  }
  // Paged windows hold only the stereo seam. Use the full track's path
  // computed by the worker, evaluated at the final common shift.
  const path=m.path?.[10+Math.round(move/Math.max(1,Math.round(sampleRate*.04)))]
  const continuation:Choice['continuation']=!path || path.grade==='short'?'short':
    path.grade==='diverges'?'diverges':undefined
  const strict=path?.grade==='strict' && exact && !m.brief && loss<1.55 && m.delta<1.9 &&
    m.balanced>=.72 && (m.rhythm>.5 || long>.83) && sidesMatch()
  const local=strict || ((exact || musical || repeated || (alternate && long>.16)) &&
    loss<2.5 && supported && (long>.42 || m.rhythm>.39))
  const strong=local && !continuation
  if(!local && (best<.22 || m.delta>4.5 || (long<.095 && m.similarity<.79)))return
  const plausible=local || (supported && loss<3.25 && m.delta<3.4 && m.balanced>.44 &&
    (long>=.16 || (m.rhythm>.32 && m.texture>.51 && m.similarity>=.755)))
  return {move,shift:b-m.b,strong,strict,continuation,plausible,ms:exact?15:best>.65?36:best>.38?64:105,
    method:(m.bars?'bar':m.brief?'pickup':exact?'wave':musical||repeated||m.rhythm<.32?'phrase':'rhythm') as Choice['method'],
    score:m.score+.45*long+.18*best-.070*loss+.2*(path?.quality??0)}
}

export type Assessed={choice:Choice;score:number}
export function assess(m:Match,result:ReturnType<typeof verify>,format:Format):Assessed|undefined {
  if(!result?.plausible)return
  const r=region(m.a+result.move,m.b+result.move+result.shift,format,result.ms)
  if(!valid(r,format))return
  const choice:Choice={...r,kind:'match',strong:result.strong,method:result.method}
  if(result.strict)choice.tier='strict'
  if(result.continuation)choice.continuation=result.continuation
  if(m.bars){choice.bars=m.bars;choice.beatsPerBar=m.beatsPerBar}
  return {choice,score:result.score-.075*(r.b-r.a)/format.length}
}
export function rank(chosen:Assessed[],sampleRate:number) {
  chosen.sort((x,y)=>Number(y.choice.tier==='strict')-Number(x.choice.tier==='strict') ||
    Number(y.choice.strong)-Number(x.choice.strong)||y.score-x.score)
  return tiers(chosen.map(item=>item.choice),sampleRate)
}
export function refine(matches:Match[],channels:Float32Array[],sampleRate:number):Choice[] {
  const format={sampleRate,length:channels[0].length}
  const chosen:Assessed[]=[]
  channels=channels.filter(y=>y.some(x=>Math.abs(x)>1e-6))
  if(!channels.length)return []
  for(const m of matches) {
    const rated=assess(m,verify(m,channels,sampleRate),format)
    if(rated)chosen.push(rated)
  }
  return rank(chosen,sampleRate)
}
