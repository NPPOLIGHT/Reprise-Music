import {bands,configureFilter,detailedCurve} from './equalizer.ts'

// W3C Audio EQ Cookbook, peaking and S=1 shelves. Read the exact same
// frequency clamp, filter shapes and Q as the Web Audio graph, offline.
type Section={b0:number;b1:number;b2:number;a1:number;a2:number;
  l1:number;l2:number;r1:number;r2:number}

function section(rate:number,i:number,db:number):Section {
  const node={frequency:{value:0},Q:{value:0}} as BiquadFilterNode
  configureFilter(node,i,rate)
  const w=2*Math.PI*node.frequency.value/rate
  const c=Math.cos(w),s=Math.sin(w),a=10**(db/40)
  let b0,b1,b2,a0,a1,a2
  if(node.type==='peaking') {
    const alpha=s/(2*node.Q.value)
    b0=1+alpha*a; b1=-2*c; b2=1-alpha*a
    a0=1+alpha/a; a1=b1; a2=1-alpha/a
  } else {
    const sign=node.type==='lowshelf'?1:-1
    const p=a+1,m=a-1,t=Math.sqrt(2*a)*s
    b0=a*(p-sign*m*c+t); b1=2*a*(sign*m-p*c); b2=a*(p-sign*m*c-t)
    a0=p+sign*m*c+t; a1=-2*(sign*m+p*c); a2=p+sign*m*c-t
  }
  return {b0:b0/a0,b1:b1/a0,b2:b2/a0,a1:a1/a0,a2:a2/a0,l1:0,l2:0,r1:0,r2:0}
}

function filters(rate:number,curve:number[]) {
  const result:Section[]=[]
  const gains=detailedCurve(curve)
  for(let i=0;i<bands.length;i++) {
    const db=gains[i]
    if(Number.isFinite(db)&&db!==0)result.push(section(rate,i,Math.max(-12,Math.min(12,db))))
  }
  return result
}

// Estimate the maximum steady-state gain of overlapping boosts. Ignore cuts
// as in curveReserve, so releasing one can't consume the adjacent headroom.
// This is fixed for the entire curve, never dependent on the audio samples.
export function eqTrim(rate:number,curve:number[]):number {
  const boosts=curve.map(x=>Number.isFinite(x)?Math.min(12,Math.max(0,x)):0)
  const sum=boosts.reduce((a,b)=>a+b,0)
  if(!sum)return 1
  const chain=filters(rate,boosts)
  if(chain.length===1)return 10**(-sum/20)
  let peak=1
  function probe(w:number) {
    const c=Math.cos(w),s2=1-c*c
    let gain=1
    for(const {b0,b1,b2,a1,a2} of chain) {
      // Rotate numerator and denominator by exp(jw) before taking |H|².
      const nr=(b0+b2)*c+b1,dr=(1+a2)*c+a1
      gain*=(nr*nr+(b0-b2)**2*s2)/(dr*dr+(1-a2)**2*s2)
    }
    peak=Math.max(peak,gain)
  }
  probe(0)
  for(const f of bands)probe(2*Math.PI*Math.min(f/rate,.46))
  for(let i=0;i<=320;i++)probe(Math.PI*(i/320)**2)
  return 10**(-Math.min(sum,10*Math.log10(peak)+.15)/20)
}

function bank(rate:number,curve:number[]) {
  return {chain:filters(rate,curve),gain:eqTrim(rate,curve)}
}
type Bank=ReturnType<typeof bank>

function render({chain,gain}:Bank,x:Float32Array,start:number,end:number) {
  if(gain!==1)for(let i=start;i<end;i++)x[i]*=gain
  for(const f of chain) {
    // Transposed direct form II. Keep the feedback states in double precision
    // and separate for L/R, including across packet and musical boundaries.
    const {b0,b1,b2,a1,a2}=f
    let {l1,l2,r1,r2}=f
    for(let i=start;i<end;i+=2) {
      const l=x[i],r=x[i+1],yl=b0*l+l1,yr=b0*r+r1
      l1=b1*l-a1*yl+l2; l2=b2*l-a2*yl
      r1=b1*r-a1*yr+r2; r2=b2*r-a2*yr
      x[i]=yl; x[i+1]=yr
    }
    f.l1=l1; f.l2=l2; f.r1=r1; f.r2=r2
  }
}

export class DirectEQ {
  private readonly rate:number
  private readonly ramp:number
  private scratch?:Float32Array
  private curve:number[]=[]
  private current:Bank={chain:[],gain:1}
  private pending?:Bank
  private fading?:Bank
  private at=0
  private played=false

  constructor(rate:number) {
    this.rate=rate
    this.ramp=Math.round(rate*.04)
  }

  set(curve:number[]):void {
    if(this.curve.length===curve.length&&curve.every((v,i)=>this.curve[i]===v))return
    this.curve=curve.slice()
    const next=bank(this.rate,this.curve)
    if(this.played)this.pending=next
    else this.current=next
  }

  process(pcm:Float32Array):void {
    if(!pcm.length)return
    this.played=true
    let pos=0
    while(pos<pcm.length) {
      // Finish an in-flight fade before applying the latest slider update.
      // A preset change never resets the currently audible filter states.
      if(!this.fading&&this.pending) {
        this.fading=this.current
        this.current=this.pending
        this.pending=undefined
        this.at=0
      }
      if(!this.fading) {
        if(this.current.chain.length)render(this.current,pcm,pos,pcm.length)
        return
      }
      const old=this.scratch??=new Float32Array(this.ramp*2)
      const n=Math.min(pcm.length-pos,(this.ramp-this.at)*2)
      old.set(pcm.subarray(pos,pos+n))
      render(this.fading,old,0,n)
      render(this.current,pcm,pos,pos+n)
      for(let i=0;i<n;i+=2) {
        const t=++this.at/this.ramp,w=t*t*(3-2*t)
        pcm[pos+i]=old[i]*(1-w)+pcm[pos+i]*w
        pcm[pos+i+1]=old[i+1]*(1-w)+pcm[pos+i+1]*w
      }
      pos+=n
      if(this.at===this.ramp)this.fading=undefined
    }
  }
}
