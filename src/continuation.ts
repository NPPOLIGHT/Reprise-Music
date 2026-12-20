// Musical evidence along one fixed lag of the recurrence matrix. A matching
// attack is not enough: the next notes have to occur in the same order.
export type Verdict={grade:'strict'|'natural'|'diverges'|'short';quality:number}
type Profiles={
  power:Float32Array;pitch:Float32Array;gate:number;count:number
  compare:(i:number,j:number)=>number
}
type Frame={score:number;pitch:number;wave:number;motion:number;live:number;drop:number}
const clamp=(x:number)=>Math.max(0,Math.min(1,x))

// Allow one *reduced* sample of rounding on each side of the same lag.
// Never slide individual notes or beats to make a different phrase fit.
function coherent(s:Float32Array,a:number,b:number,n:number) {
  let x=0,y=0,xy=0,early=0,late=0
  for(let k=0;k<n;k++) {
    const p=s[a+k],q=s[b+k]
    x+=p*p;y+=q*q;xy+=p*q
    early+=p*s[b+k-1];late+=p*s[b+k+1]
  }
  return clamp(Math.max(xy,early,late)/Math.sqrt(x*y+1e-20))
}

export function continuations(s:Float32Array,rate:number,hop:number,fft:number,features:Profiles,measure?:number) {
  const {pitch,power,compare,gate,count}=features
  const fps=rate/hop
  const bar=measure??2
  // Cover the long audition even when the meter is unknown or fast.
  const seconds=Math.min(24,Math.max(16,bar*8))
  const natural=Math.max(4,2*bar),strict=Math.max(8,4*bar)
  const unit=Math.max(3,Math.round(.5*bar*fps))
  const past=Math.max(1,Math.round(.2*fps))
  // A recurring section can resolve into a decaying outro. Only stop
  // comparing there when the entire remaining envelope stays down.
  // Work backwards in one-second blocks once per recording.
  const levels:number[]=[]
  for(let n=0;n<Math.min(10,Math.floor(count/fps));n++) {
    const from=count-Math.round((n+1)*fps),to=count-Math.round(n*fps)
    let energy=0
    for(let i=from;i<to;i++)energy+=10**(power[i]/10)
    levels.push(10*Math.log10(energy/(to-from)+1e-15))
  }
  let decay=0
  for(let n=1;n+1<levels.length;n++) {
    const base=(levels[n]+levels[n+1])/2
    if(base>gate && levels[0]<base-15 &&
        levels.slice(0,n).every((v,i)=>v<base-4 && (i===0 || levels[i-1]<v+4)))
      decay=n
  }
  const dot=(i:number,j:number)=>{
    let v=0
    for(let k=0;k<12;k++)v+=pitch[i*12+k]*pitch[j*12+k]
    return clamp(v)
  }
  function frame(i:number,j:number,lag:number):Frame {
    const x=power[i],y=power[j]
    const live=Number(x>=gate)+Number(y>=gate)
    const drop=x-y
    // Shared rests carry no evidence. Silence on just one side is evidence
    // against this transition unless the recording itself is fading out.
    if(live<2)return {score:0,pitch:0,wave:0,motion:0,live,drop}
    const tone=dot(i,j)
    const a=i*hop,b=a+lag
    const n=Math.min(fft,s.length-b-1)
    const wave=n>1?coherent(s,a,b,n):0
    // Compare the direction of local level and harmonic changes too. A
    // recurring accompaniment can otherwise hide a different lead line.
    let motion=1
    if(i>=past) {
      const attack=Math.abs((x-power[i-past])-(y-power[j-past]))
      const turn=Math.abs(dot(i,i-past)-dot(j,j-past))
      motion=1/(1+attack/6+turn*2)
    }
    const score=.48*tone+.20*compare(i,j)+.18*wave+.14*motion
    return {score,pitch:tone,wave,motion,live,drop}
  }

  // A stereo fine-tune can still move both cuts by up to 400 ms. Reuse
  // the same feature rows to rate every possible final position.
  return function follow(a:number,b:number):Verdict[] {
    const lag=b-a,delta=Math.round(lag/hop)
    const origin=Math.max(0,Math.floor((a-.45*rate-fft/2)/hop))
    const horizon=Math.min(seconds,lag/rate)
    const end=Math.min(count-delta,Math.floor((a+(horizon+.45)*rate-fft/2)/hop))
    const rows:Frame[]=[]
    for(let i=origin;i<end;i++)rows.push(frame(i,i+delta,lag))
    const rated=new Map<number,Verdict>()
    function rateAt(first:number):Verdict {
      const last=Math.min(rows.length,first+Math.floor(horizon*fps))
      let worst=1,weighted=0,active=0,tail=0,tailN=0,covered=0
      let opening=0,openingN=0,similar=0,ending=false
      // Overlap half-bar windows so a branch straddling a boundary
      // cannot disappear inside two otherwise convincing averages.
      const advance=Math.max(1,Math.round(unit/2))
      for(let k=first;k<last;k+=advance) {
        const stop=Math.min(k+unit,last)
        if(stop-k<.65*unit)break
        let score=0,tone=0,wave=0,motion=0,joint=0,n=0,drop=0
        for(let t=k;t<stop;t++) {
          const v=rows[t]
          if(!v.live)continue
          n++
          if(v.live===2)joint++
          score+=v.score;tone+=v.pitch;wave+=v.wave;motion+=v.motion
          if(v.drop>8)drop++
        }
        if(n<.36*unit)continue
        const time=(k-first)/fps
        score/=n;tone/=n;wave/=n;motion/=n
        // A fade or a truncated tail is inconclusive, not proof of an
        // alternate melodic ending. Do not borrow the rest of the song.
        const remaining=(count-origin-k-delta)/fps
        if(decay && remaining<=decay+unit/fps+.75 &&
           (drop>.72*n || (time>=natural && weighted/active>.8 && worst>.68 && score<.7))) {
          ending=true;break
        }
        const initial=opening/(openingN||1)
        const split=joint<.58*n || tone<.48 || score<.52 ||
          (openingN>=2 && initial-score>.28 && (wave<.34 || motion<.56)) ||
          (openingN>=2 && initial>.85 && wave<.18 && score<.72)
        if(split)return {grade:'diverges',quality:Math.min(worst,score)}
        if(time<Math.min(2,bar)){opening+=score;openingN++}
        worst=Math.min(worst,score)
        weighted+=score*n;active+=n
        if(score>.74)similar+=n
        if(time>=natural*.65){tail+=score*n;tailN+=n}
        covered=(stop-first)/fps
      }
      const mean=weighted/(active||1),later=tail/(tailN||1)
      const quality=.35*mean+.4*later+.25*worst
      const evidence=active*advance/unit/fps
      if(covered+.1<natural || evidence<natural*.45 || !tailN)
        return {grade:'short',quality}
      if(mean<.65 || later<.63 || worst<.55)return {grade:'diverges',quality}
      if(!ending && covered+.1>=strict && evidence>=strict*.6 && worst>=.68 &&
          later>=.76 && mean>=.78 && similar>=.74*active)
        return {grade:'strict',quality}
      return {grade:'natural',quality}
    }
    return Array.from({length:21},(_,i)=>{
      const first=Math.max(0,Math.round((a+(i-10)*.04*rate-fft/2)/hop)-origin)
      if(!rated.has(first))rated.set(first,rateAt(first))
      return rated.get(first)!
    })
  }
}
