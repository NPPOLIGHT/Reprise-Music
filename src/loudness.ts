// ITU-R BS.1770-5, annexes 1 and 2. Meter the rendered mono/stereo PCM.
// Channel layout and gain decisions belong to the caller. No audio is retained
// beyond the FIR history, and only one energy value per gated block is saved.
const offset=-.691
const absoluteGate=10**((-70-offset)/10)

// Bilinear K weighting (De Man parameterisation). At 48 kHz the two
// sections have the coefficients tabulated in BS.1770, including the
// unnormalised numerator of the RLB high-pass section.
function weighting(rate:number) {
  const k=Math.tan(Math.PI*1681.974450955533/rate)
  const a=k/.7071752369554193
  const g=10**(3.999843853973347/20)
  const b=a*g**.4996667741545416
  const d=1+a+k*k
  const r=Math.tan(Math.PI*38.13547087602444/rate)
  const c=r/.5003270373238773
  const e=1+c+r*r
  return {
    b0:(g+b+k*k)/d, b1:2*(k*k-g)/d, b2:(g-b+k*k)/d,
    a1:2*(k*k-1)/d, a2:(1-a+k*k)/d,
    h1:2*(r*r-1)/e, h2:(1-c+r*r)/e
  }
}

// The 4-phase, 48-tap FIR in annex 2 has two mirrored pairs. At 88.2/96
// kHz interpolate only the midpoint with the odd phase of a 25-tap
// half-band sinc (Kaiser beta 7.8, normalised at DC). Always measure the
// actual samples too. No intermediate oversampled track is allocated.
const history=11, chunkSize=128
function interpolatedPeak(x:Float32Array,n:number,factor:number,peak:number) {
  for(let i=0;i<n;i++) {
    const a=x[i], b=x[i+1], c=x[i+2], d=x[i+3], e=x[i+4], f=x[i+5]
    const g=x[i+6], h=x[i+7], j=x[i+8], k=x[i+9], l=x[i+10], m=x[i+11]
    if(factor===2) {
      const mid=-.000876156732*(a+m)+.006264281547*(b+l)-.023429951533*(c+k)
        +.065817872102*(d+j)-.168437083321*(e+h)+.620661037937*(f+g)
      peak=Math.max(peak,Math.abs(mid))
    } else {
      // Integer numerators share a denominator of 8192.
      const p0=14*a+90*b-161*c+272*d-487*e+1125*f+7964*g-838*h+390*j-218*k+122*l-68*m
      const p1=-239*a+240*b-424*c+730*d-1364*e+3810*f+6388*g-1641*h+832*j-477*k+271*l-155*m
      const p2=-239*m+240*l-424*k+730*j-1364*h+3810*g+6388*f-1641*e+832*d-477*c+271*b-155*a
      const p3=14*m+90*l-161*k+272*j-487*h+1125*g+7964*f-838*e+390*d-218*c+122*b-68*a
      peak=Math.max(peak,Math.max(Math.abs(p0),Math.abs(p1),Math.abs(p2),Math.abs(p3))/8192)
    }
  }
  return peak
}

class Channel {
  private readonly buffer=new Float32Array(chunkSize+history)
  private s1=0
  private s2=0
  private t1=0
  private t2=0
  energy=0

  add(input:Float32Array,start:number,n:number,w:ReturnType<typeof weighting>,factor:number,peak:number) {
    const x=this.buffer
    let {s1,s2,t1,t2,energy}=this
    let maximum=0
    for(let i=0;i<n;i++) {
      const value=input[start+i]
      const v=Number.isFinite(value)?value:0
      const y=w.b0*v+s1
      s1=w.b1*v-w.a1*y+s2
      s2=w.b2*v-w.a2*y
      const z=y+t1
      t1=-2*y-w.h1*z+t2
      t2=y-w.h2*z
      energy+=z*z
      x[i+history]=v
      maximum=Math.max(maximum,Math.abs(v))
    }
    this.s1=s1
    this.s2=s2
    this.t1=t1
    this.t2=t2
    this.energy=energy
    peak=Math.max(peak,maximum)
    if(factor>1) {
      // All three FIR shapes have L1 norm below 2.023. Even a worst-case
      // sum cannot change the peak in a sufficiently quiet block.
      for(let i=0;i<history;i++)maximum=Math.max(maximum,Math.abs(x[i]))
      if(maximum*2.023>peak)peak=interpolatedPeak(x,n,factor,peak)
      x.copyWithin(0,n,n+history)
    }
    return peak
  }

  flush(factor:number,peak:number) {
    if(factor===1)return peak
    this.buffer.fill(0,history)
    return interpolatedPeak(this.buffer,history,factor,peak)
  }
}

export class LoudnessMeter {
  private readonly rate:number
  private readonly factor:number
  private readonly weights:ReturnType<typeof weighting>
  private readonly states:Channel[]
  private readonly recent=[0,0,0,0]
  private readonly blocks:number[]=[]
  private steps=0
  private frames=0
  private boundary:number
  private peak=0
  private done=false

  constructor(rate:number,channels:number) {
    if(!Number.isSafeInteger(rate)||rate<8000)throw new RangeError('Invalid PCM sample rate')
    if(channels!==1 && channels!==2)throw new RangeError('Expected rendered mono or stereo PCM')
    this.rate=rate
    this.factor=rate>=192000?1:rate>=88200?2:4
    this.weights=weighting(rate)
    this.states=Array.from({length:channels},()=>new Channel())
    this.boundary=Math.round(rate/10)
  }

  push(channels:Float32Array[]):void {
    if(this.done)throw new Error('Meter already finished')
    if(channels.length!==this.states.length || channels.some(c=>c.length!==channels[0].length))
      throw new RangeError('PCM channels must match the meter and have equal lengths')
    for(let i=0;i<channels[0].length;) {
      const n=Math.min(chunkSize,channels[0].length-i,this.boundary-this.frames)
      for(let c=0;c<this.states.length;c++)
        this.peak=this.states[c].add(channels[c],i,n,this.weights,this.factor,this.peak)
      i+=n
      this.frames+=n
      if(this.frames===this.boundary)this.endHop()
    }
  }

  // 400 ms blocks, 75% overlap. Derive boundaries from total time so
  // rates not divisible by ten cannot accumulate rounding error.
  private endHop() {
    let energy=0
    for(const state of this.states) {
      energy+=state.energy
      state.energy=0
    }
    const r=this.recent
    r[this.steps%4]=energy
    this.steps++
    if(this.steps>=4) {
      const length=this.frames-Math.round((this.steps-4)*this.rate/10)
      const mean=(r[0]+r[1]+r[2]+r[3])/length
      if(mean>absoluteGate)this.blocks.push(mean)
    }
    this.boundary=Math.round((this.steps+1)*this.rate/10)
  }

  finish():{lufs:number|null;peak:number} {
    if(!this.done) {
      for(const state of this.states)this.peak=state.flush(this.factor,this.peak)
      this.done=true
    }
    // Incomplete loudness blocks are discarded, including tracks shorter
    // than 400 ms. Padding applies only to the true-peak filter above.
    let sum=0,count=0
    for(const power of this.blocks)sum+=power
    const threshold=sum/(10*Math.max(1,this.blocks.length))
    sum=0
    for(const power of this.blocks)if(power>threshold) {
      sum+=power
      count++
    }
    return {lufs:count?offset+10*Math.log10(sum/count):null,peak:this.peak}
  }
}
