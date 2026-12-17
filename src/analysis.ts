import { chroma_stft } from 'pleco-xa/feature'
import { normalizedCrossCorrelation as ncc } from 'pleco-xa/loop'
import { region, valid, type Choice } from './loop.ts'

export type Signal = { samples: Float32Array; rate: number; stride: number }
export type Match = { a: number; b: number; similarity: number; alignment: number; score: number }

// Only a small, downmixed copy travels to the analysis worker. Play the
// original channels. Avoid losing a track with out-of-phase left/right.
export function reduce(channels: Float32Array[], sampleRate: number): Signal {
  const l = channels[0], r = channels[1] ?? l
  let left = 0, right = 0, mix = 0
  for (let i=0; i<l.length; i+=97) {
    left += l[i]*l[i]
    right += r[i]*r[i]
    mix += (l[i]+r[i])**2
  }
  const solo = mix < (left+right)*0.15 || l === r
  const main = left >= right ? l : r
  const stride = Math.max(1,Math.round(sampleRate/4200))
  const samples = new Float32Array(Math.floor(l.length/stride))
  for (let i=0, j=0; i<samples.length; i++) {
    let sum = 0
    const stop = j+stride
    if (solo) for (; j<stop; j++) sum += main[j]
    else for (; j<stop; j++) sum += 0.5*(l[j]+r[j])
    samples[i] = sum / stride
  }
  return {samples, rate:sampleRate/stride, stride}
}

const FFT = 512
function profiles(samples: Float32Array, rate: number, hop: number) {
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
  return {compare,power,gate,count}
}

// Find long, ordered repetitions. A good B has the same continuation as
// A, even when the music before A was a unique introduction.
export function search({samples,rate,stride}: Signal): Match[] {
  const duration = samples.length/rate
  if (duration < 7 || duration > 1200) return []
  if (!samples.some(x=>Math.abs(x)>1e-5)) return []
  const hop = Math.round(rate*Math.max(0.05,duration/5600))
  const {compare,power,gate,count} = profiles(samples,rate,hop)
  const fps = rate/hop
  const context = Math.max(6, Math.round(Math.min(3.2,duration*0.105)*fps))
  const gap = Math.floor(Math.max(4,duration*0.38)*fps)
  const from = Math.ceil(Math.min(0.6,duration*0.045)*fps)
  const grouped = new Map<number,Match>()
  const skip = Math.max(1,Math.round(fps*0.12))
  const last = count-context
  for (let i=from; i<Math.min(count*0.48,last-gap); i++) {
    if (power[i]<gate) continue
    for (let j=Math.max(i+gap,Math.floor(0.52*count)); j<last; j++) {
      if (power[j]<gate || Math.abs(power[j]-power[i])>8 || compare(i,j)<0.65) continue
      // Early rejection before comparing a full sequence of pitch vectors.
      if (compare(i+2,j+2)+compare(i+4,j+4)<1.1) continue
      let match = 0, n = 0
      for (let d=0; d<context; d+=skip) {
        match += compare(i+d,j+d)
        n++
      }
      const similarity = match/n
      if (similarity < 0.69) continue
      let behind = 0
      for (let d=1; d<=4 && d<=i; d++) behind += compare(i-d,j-d)/4
      const score = similarity + 0.055*behind + 0.07*(j-i)/count - 0.03*i/count
      const bucket = Math.round(2*(j-i)/fps)
      if (score <= (grouped.get(bucket)?.score ?? 0)) continue
      grouped.set(bucket, {a:i*hop+FFT/2,b:j*hop+FFT/2,similarity,alignment:0,score})
    }
  }
  const shortlist = [...grouped.values()].sort((x,y)=>y.score-x.score).slice(0,14)
  for (const m of shortlist) {
    const length = Math.min(Math.round(rate*0.52),samples.length-m.b-hop-1)
    const ref = samples.subarray(m.a,m.a+length)
    let best = -1, delta = 0
    for (let d=-hop; d<=hop; d++) {
      const other = samples.subarray(m.b+d,m.b+d+length)
      const corr = ncc(ref,other)
      if (corr > best) { best = corr; delta = d }
    }
    m.alignment = best
    m.a *= stride
    m.b = (m.b+delta)*stride
    m.score += 0.27*best
  }
  return shortlist.sort((x,y)=>y.score-x.score)
}

// Refine the lag on the original sample grid using both channels. A match
// of just one attack is not enough to turn the loop on automatically.
export function refine(matches: Match[], channels: Float32Array[], sampleRate: number): Choice[] {
  const format = {sampleRate,length:channels[0].length}
  const chosen: Choice[] = []
  // Ignore a completely silent channel (mono material in a stereo container).
  channels = channels.filter(y=>y.some(x=>Math.abs(x)>1e-6))
  if (!channels.length) return chosen
  for (const m of matches) {
    if (m.similarity<0.72 || m.alignment<0.25) continue
    if (chosen.some(c=>Math.abs((c.b-c.a)-(m.b-m.a))<0.5*sampleRate)) continue
    const radius = Math.ceil(sampleRate*0.0012)
    const width = Math.min(Math.round(sampleRate*0.18),format.length-m.b-radius)
    if (width<=0 || m.a<radius || m.b<=m.a) continue
    const refs = channels.map(y=>y.subarray(m.a,m.a+width))
    let best = -1, b = m.b
    for (let p=m.b-radius; p<=m.b+radius; p++) {
      let corr = 0
      for (let ch=0;ch<channels.length;ch++)
        corr += ncc(refs[ch],channels[ch].subarray(p,p+width))
      corr /= channels.length
      if (corr>best) { best=corr; b=p }
    }
    // Cross-check a longer stretch with the same lag. Repeated kick drums
    // under different vocals should not count as a confident match.
    const span = Math.min(Math.round(sampleRate*1.8),format.length-b)
    let long = 0
    for (const y of channels) long += ncc(y.subarray(m.a,m.a+span),y.subarray(b,b+span))/channels.length
    const strong = m.similarity>=0.80 && best>=0.72 && long>=0.65
    if (!strong && (best<0.28 || (long<0.14 && m.similarity<0.84))) continue
    const r = region(m.a,b,format,strong ? 12 : 48)
    if (valid(r,format)) chosen.push({...r,kind:'match',strong})
    if (chosen.length>=3) break
  }
  return chosen.sort((a,b)=>Number(b.strong)-Number(a.strong))
}
