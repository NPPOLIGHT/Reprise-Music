import { normalizedCrossCorrelation } from 'pleco-xa/loop'

// All frame indices use the decoded sample rate. A is inclusive, B exclusive.
// An absent limit means unlimited returns. A finite 0 is a released loop.
export type Region = { a: number; b: number; fade: number; limit?:number }
export type Format = { length: number; sampleRate: number; numberOfChannels?: number }
export type Mode = 'body' | 'whole' | 'once'
export type Tier='strict'|'natural'|'long'|'wide'
export type Choice = Region & {
  kind: 'tag' | 'match' | 'manual'; strong: boolean
  continuation?:'diverges'|'short'
  method?:'bar'|'wave'|'phrase'|'rhythm'|'spectrum'|'pickup'|'breath'
  tier?:Tier; bars?:number; beatsPerBar?:3|4
}

export function minimum({length, sampleRate}: Format) {
  return Math.min(length, Math.max(1, Math.round(sampleRate * 0.25)))
}
export function valid(r: Region, f: Format) {
  return [r.a, r.b, r.fade].every(Number.isSafeInteger) && r.a >= 0 &&
    (r.limit===undefined || (Number.isSafeInteger(r.limit) && r.limit>=0 && r.limit<=999)) &&
    r.b <= f.length && r.b - r.a >= minimum(f) && r.fade >= 0 && r.fade <= maxFade(r, f)
}

export function maxFade(r: Pick<Region,'a'|'b'>, f: Format) {
  // Cap each PCM window at 6 MiB for high-rate surround material. Even
  // 192 kHz stereo or 48 kHz 7.1 can use the full three seconds. Profiles
  // have no PCM until conversion, when the channel count becomes known.
  const frames = Math.floor(6 * 1024**2 / Float32Array.BYTES_PER_ELEMENT / (f.numberOfChannels ?? 1))
  return Math.max(0, Math.min(r.a, Math.floor((r.b-r.a)/4), Math.round(f.sampleRate * 3), frames))
}

export function region(a: number, b: number, f: Format, ms = 25): Region {
  a = Math.round(a)
  b = Math.round(b)
  const fade = Math.min(Math.max(0, Math.round(ms * f.sampleRate / 1000)), maxFade({a,b}, f))
  return {a,b,fade}
}

export function convert(r: Region, from: number, f: Format) {
  if (!Number.isFinite(from) || from <= 0 || ![r.a,r.b,r.fade].every(Number.isSafeInteger) ||
      r.a < 0 || r.fade < 0 || r.fade > maxFade(r,{sampleRate:from,length:r.b}) || r.b <= r.a) return
  const scale = f.sampleRate / from
  const b = Math.round(r.b * scale)
  // Permit a single rounding frame at the file boundary when resampling.
  if (b > f.length + 1) return
  const next = region(r.a * scale, Math.min(f.length,b), f, 1000*r.fade/from)
  if (r.limit !== undefined) next.limit=r.limit
  return valid(next,f) ? next : undefined
}

export function forMode(mode: Mode, selection: Region, f: Format): Region | undefined {
  if (mode === 'once') return
  if (mode === 'body' && valid(selection, f)) return selection
  return region(0, f.length, f, 0)
}

// Use the same arithmetic for the UI cursor as for the hardware loop.
export function positionAt(start: number, elapsed: number, loop?: Region) {
  const frame = start + Math.max(0,Math.floor(elapsed))
  if (!loop || frame < loop.b) return frame
  return frame - turnsAt(frame,loop)*(loop.b-loop.a)
}

export function turnsAt(frame:number,loop?:Region) {
  if (!loop || frame<loop.b) return 0
  return Math.min(loop.limit??Infinity,1+Math.floor((frame-loop.b)/(loop.b-loop.a)))
}

export function totalFrames(offset:number,length:number,loop?:Region) {
  return length-offset+(loop?(loop.limit??Infinity)*(loop.b-loop.a):0)
}

export type PreviewTime = {before:number; after:number}
export function previewSeconds(value:number) {
  return Number.isFinite(value) && value>=.1 && value<=60 ? Math.round(value*10)/10 : 4
}
export function previewWindow(r: Region, f: Format, afterSeconds=4, beforeSeconds=4) {
  // Cross the seam once even when a loop is very short.
  const before = Math.min(r.b,Math.round(f.sampleRate * previewSeconds(beforeSeconds)))
  const after = Math.min(r.b-r.a,Math.round(f.sampleRate * previewSeconds(afterSeconds)))
  return {start:r.b-before, frames:before+after}
}

// Blend the tail into *pre-roll* immediately before A. B still leads to the
// first sample of A, not A + fade. No gradual tempo/phase drift per lap.
export function blend(tails: Float32Array[], incoming: Float32Array[]) {
  const count = tails[0].length
  if (count < 2) return tails.map(t => t.slice())
  let rho = 0
  for (let ch=0;ch<tails.length;ch++)
    rho += normalizedCrossCorrelation(tails[ch],incoming[ch])
  // Don't amplify anti-correlated material to compensate for cancellation.
  rho = Math.min(1,Math.max(0,rho / tails.length))
  const out = tails.map(t => t.slice())
  for (let i=1; i<count-1; i++) {
    const angle = Math.PI * 0.5 * i / (count-1)
    const x = Math.cos(angle), y = Math.sin(angle)
    let divisor = Math.sqrt(1 + 2*rho*x*y)
    for (let ch=0; ch<out.length; ch++) {
      const v = tails[ch][i]*x + incoming[ch][i]*y
      divisor = Math.max(divisor, Math.abs(v))
    }
    for (let ch=0; ch<out.length; ch++)
      out[ch][i] = (tails[ch][i]*x + incoming[ch][i]*y)/divisor
  }
  for (let ch=0; ch<out.length; ch++) out[ch][count-1] = incoming[ch][count-1]
  return out
}

export function seamSamples(tails:Float32Array[],incoming:Float32Array[],heads:Float32Array[],sampleRate:number) {
  const fade=tails[0].length
  const mixed=blend(tails,incoming)
  // Pre-roll can itself end on a discontinuous edit in the source. If
  // the step is a clear outlier against BOTH neighbouring slopes, ease
  // just the last 2 ms into the extrapolated value one frame before A.
  const count=Math.min(fade-1,Math.round(.002*sampleRate))
  for(let ch=0;ch<mixed.length && count>=3;ch++) {
    const head=heads[ch]
    const x=mixed[ch], jump=head[0]-x[fade-1], slope=head[1]-head[0]
    const normal=Math.max(.015,Math.abs(slope),Math.abs(x[fade-1]-x[fade-2]))
    if (Math.abs(jump)<normal*3) continue
    const correction=jump-slope
    for(let k=1;k<=count;k++) {
      const j=fade-count+k-1
      const v=x[j]+correction*.5*(1-Math.cos(Math.PI*k/count))
      x[j]=Math.min(1,Math.max(-1,v))
    }
  }
  return mixed
}

// Deferred analysis can start during playback or a preview. The live
// voice must retain its fade. Only a buffer with an active patch needs a
// private copy for analysis. No original PCM is retained beyond restore.
const patches=new WeakMap<AudioBuffer,{start:number;channels:Float32Array[]}>()
// Read just the requested dry frames without copying a playing song.
export function dryChannel(data:AudioBuffer,ch:number,start:number,length:number,part=new Float32Array(length)) {
  if(part.length!==length)throw new RangeError("音频读取长度不匹配")
  data.copyFromChannel(part,ch,start)
  const patch=patches.get(data)
  if(patch) {
    const original=patch.channels[ch]
    const from=Math.max(start,patch.start),to=Math.min(start+length,patch.start+original.length)
    if(to>from)part.set(original.subarray(from-patch.start,to-patch.start),from-start)
  }
  return part
}

export function analysisBuffer(data:AudioBuffer) {
  const patch=patches.get(data)
  if(!patch)return data
  const {length,sampleRate,numberOfChannels}=data
  const clean=new AudioBuffer({length,sampleRate,numberOfChannels})
  patch.channels.forEach((tail,ch)=>{
    const y=clean.getChannelData(ch)
    data.copyFromChannel(y,ch)
    y.set(tail,patch.start)
  })
  return clean
}

// Patch only the decoded in-memory buffer. Keep the original frames so that
// switching presets and playing the outro never stack successive edits.
export class TailPatch {
  private undo?: () => void
  private key = ''
  apply(data: AudioBuffer, loop?: Region) {
    const key = loop?.fade ? [loop.a,loop.b,loop.fade].join('/') : ''
    if (this.key === key) return
    this.restore()
    if (!loop || loop.fade < 2 || !valid(loop,data)) return
    const {a,b,fade} = loop
    const read = (end: number) => Array.from({length:data.numberOfChannels},(_,ch)=>{
      const part = new Float32Array(fade)
      data.copyFromChannel(part,ch,end-fade)
      return part
    })
    const orig = read(b)
    const write = (parts: Float32Array[]) =>
      parts.forEach((part,ch)=> data.copyToChannel(part as Float32Array<ArrayBuffer>,ch,b-fade))
    const heads=Array.from({length:data.numberOfChannels},(_,ch)=>{
      const head=new Float32Array(2)
      data.copyFromChannel(head,ch,a)
      return head
    })
    const mixed=seamSamples(orig,read(a),heads,data.sampleRate)
    write(mixed)
    patches.set(data,{start:b-fade,channels:orig})
    this.undo = () => {write(orig);patches.delete(data)}
    this.key = key
  }
  restore() {
    this.undo?.()
    this.undo = undefined
    this.key = ''
  }
}
