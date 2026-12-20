import {fft} from 'pleco-xa'

// Positive spectral onsets at 50 Hz, after removing the local baseline.
// Confidence measures phase concentration, not a probability of a good seam.
// Fractional tempos compete with integer tempos. Never quantize the audio.
export function pulse(onset:Float32Array):{seconds:number;confidence:number}|undefined {
  if(onset.length<1250||onset.length>24000)return
  const size=2**Math.ceil(Math.log2(2*onset.length))
  const input=new Float32Array(size)
  let energy=0,sum=0
  for(let k=0;k<onset.length;k++) {
    const x=Math.max(0,onset[k])
    input[k]=x
    sum+=x
    energy+=x*x
  }
  if(!(sum>0&&Number.isFinite(energy))||sum*sum<energy*15)return
  const spectrum=fft(input)
  const step=3000/size
  const power=new Float32Array(Math.ceil(720/step)+3)
  for(let k=1;k<power.length;k++) {
    const {real,imag}=spectrum[k]
    power[k]=Math.sqrt(real*real+imag*imag)/sum
  }
  // Sample the same FFT at half, single, double, triple and quadruple rate.
  // A single spectral peak can represent subdivisions instead of beats.
  function amplitude(k:number) {
    const i=Math.floor(k)
    return power[i]+(power[i+1]-power[i])*(k-i)
  }
  function score(k:number) {
    return amplitude(k)+.75*amplitude(k*2)+.35*amplitude(k*3)+
      .45*amplitude(k*4)+.08*amplitude(k/2)
  }
  let best=0,index=0
  for(let k=Math.floor(66/step)*8;k<=179/step*8;k++) {
    const q=score(k/8)
    if(q>best){best=q;index=k/8}
  }
  // If a strong pulse appears at both 84 and 168 BPM, prefer 84.
  if(index*step>=132 && score(index/2)>.92*best) {
    index/=2
    best=score(index)
  }
  // Sparse transients have an elevated noise floor.
  if(best<Math.max(.46,5*Math.sqrt(energy)/sum))return
  let bpm=index*step
  // Only snap within the uncertainty of the spectral peak.
  if(Math.abs(Math.round(bpm)-bpm)<.43*step)bpm=Math.round(bpm)
  // Guard against a regular drum break in otherwise free-time music.
  // Require coherent beat or subdivision energy across the recording.
  const coherence=(hz:number)=>{
    const phase=2*Math.PI*hz/50
    const ca=Math.cos(phase),sa=Math.sin(phase)
    let c=1,s=0,x=0,y=0,total=0
    const block=Math.floor(onset.length/3)
    const vectors:number[]=[]
    for(let i=0;i<3*block;i++){
      x+=input[i]*c
      y+=input[i]*s
      total+=input[i]
      const t=c*ca-s*sa
      s=s*ca+c*sa
      c=t
      if((i+1)%block===0){
        vectors.push(x/(total||1),y/(total||1))
        x=y=total=0
      }
    }
    const [a,b,e,f,g,h]=vectors
    return Math.min(a*e+b*f,e*g+f*h,a*g+b*h)
  }
  const stable=Math.max(coherence(bpm/60),coherence(bpm/30))
  if(stable<.008)return
  return {seconds:60/bpm,confidence:Math.min(1,best/1.5)}
}
