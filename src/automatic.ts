import type { Track } from './loader.ts'
import { region, valid, type Region } from './loop.ts'

export type Suggestion = {points:Region;source:'tag'|'match'|'edges'|'full'}

type Audio = Pick<AudioBuffer,'length'|'sampleRate'|'numberOfChannels'|'getChannelData'>
type Size = Pick<Audio,'length'|'sampleRate'>
const width=(f:Size)=>Math.max(1,Math.round(f.sampleRate*.01))

function power(channel:Float32Array,from:number,to:number) {
  let energy=0
  for(let i=from;i<to;i++)energy+=channel[i]*channel[i]
  return energy
}

// Compare 10 ms windows with the song's own loud passages. Use a sampled
// 90th percentile rather than letting one snare hit set the noise floor.
// Work in mean square, so dB ratios use 10 rather than 20.
function audible(f:Size,level:(window:number)=>number):Suggestion {
  const {length,sampleRate:rate}=f,step=width(f)
  const full:Suggestion={points:region(0,length,f,0),source:'full'}
  const count=Math.ceil(length/step)
  if(count<50)return full
  const size=Math.min(count,256)
  const sample=Array.from({length:size},(_,i)=>level(Math.floor((i+.5)*count/size)))
  sample.sort((a,b)=>a-b)
  const reference=sample[Math.floor(.9*size)] || sample[size-1]
  if(!Number.isFinite(reference) || reference<=0)return full
  // 36 dB below the music, never higher than -46 dBFS. Very quiet masters
  // retain a correspondingly low threshold. A single click is not a phrase.
  const gate=Math.min(reference*10**(-36/10),10**(-46/10))
  function boundary(start:number,direction:number) {
    let previous=-10
    for(let i=start;i>=0 && i<count;i+=direction) {
      if(level(i)<gate)continue
      if(Math.abs(i-previous)<=3)return previous
      previous=i
    }
    return -1
  }
  const first=boundary(0,1)
  if(first<0)return full
  const last=boundary(count-1,-1)
  const start=first*step,end=Math.min(length,(last+1)*step)
  if(end-start<rate*.25)return full
  // Keep the attack and decay. Inside this interval even complete silence
  // belongs to the arrangement and never produces a second cut.
  const a=start>=rate*.25 ? start-Math.round(rate*.06) : 0
  const b=length-end>=rate*.25 ? end+Math.round(rate*.08) : length
  if(!a && b===length)return full
  // A little pre-roll smooths a cut through an audible noise floor. Digital
  // silence needs no crossfade and an A at zero has no pre-roll available.
  const noisy=a>0 && (level(first-6)>1e-10 || level(Math.min(count-1,last+8))>1e-10)
  const points=region(a,b,f,noisy?12:0)
  return valid(points,f)?{points,source:'edges'}:full
}

// A memory-resident song needs only the reference windows and two edges.
export function edges(data:Audio):Suggestion {
  const channels=Array.from({length:data.numberOfChannels},(_,i)=>data.getChannelData(i))
  const step=width(data)
  return audible(data,i=>{
    const from=i*step,to=Math.min(data.length,from+step)
    let loud=0
    for(const channel of channels)loud=Math.max(loud,power(channel,from,to))
    return loud/(to-from)
  })
}

// A paged song is already traversed for phrase analysis. Accumulate only
// window energy before downmix, including partial windows across packets.
// A left/right phase cancellation must not turn audible notes into silence.
export class EdgeMeter {
  private format:Size
  private step:number
  private energy:Float64Array[]=[]
  constructor(format:Size) {
    this.format=format
    this.step=width(format)
  }
  add(offset:number,channels:Float32Array[]) {
    const {length}=this.format,step=this.step
    for(let ch=0;ch<channels.length;ch++) {
      const x=channels[ch],end=Math.min(length,offset+x.length)
      const energy=this.energy[ch]??=new Float64Array(Math.ceil(length/step))
      for(let i=Math.max(0,offset);i<end;) {
        const k=Math.floor(i/step),stop=Math.min((k+1)*step,end)
        energy[k]+=power(x,i-offset,stop-offset)
        i=stop
      }
    }
  }
  finish() {
    return audible(this.format,i=>{
      let loud=0
      for(const energy of this.energy)loud=Math.max(loud,energy[i])
      return loud/Math.min(this.step,this.format.length-i*this.step)
    })
  }
}

export function recommend(track:Track):Suggestion {
  const best=track.choices.find(c=>c.strong)
  if (best) return {points:best,source:best.kind==='tag' ? 'tag':'match'}
  if (track.fallback) return track.fallback
  if ('getChannelData' in track.data) return edges(track.data)
  return {points:region(0,track.data.length,track.data,0),source:'full'}
}

export function same(first:Region,second:Region) {
  return first.a===second.a && first.b===second.b && first.fade===second.fade
}
