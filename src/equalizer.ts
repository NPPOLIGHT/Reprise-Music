// Preserve the original five filters at odd indices, including their shelf
// shapes. The five new filters are at unity when a v2 preference is opened.
export const bands=[31,80,160,300,550,1000,1900,3500,6200,10500] as const

export function validCurve(values:unknown):values is number[] {
  if(!Array.isArray(values)||(values.length!==5&&values.length!==bands.length))return false
  const steps=values.length===5?1:2
  return values.every(x=>typeof x==='number' && Number.isInteger(x*steps) && Math.abs(x)<=12)
}

export function detailedCurve(values:number[]) {
  return values.length===5?values.flatMap(v=>[0,v]):values
}

// Optional listening preference, applied after the user's curve is read.
// Reuse the existing nodes, preserve a deliberate full cut or boost, and
// leave the original five/ten values untouched for comparison and export.
const clarity=[1,1.5,0,-1,0,0,0,.5,2,1.5] as const
// The native stereo master already has a centre image. The separated
// multichannel render needs more presence but no extra sub-bass shelf.
const stereo=[.2,.45,.1,-.15,.15,.15,.1,.1,.35,.25] as const
// Raise the upper octave gently through the existing EQ and its measured
// headroom. No device identifiers or track-specific offsets are involved.
// Give bass notes some weight above the low shelf. Leave a small
// dip at 300 Hz between kick resonance and the body of a chord.
const spatial=[.5,.95,.75,-1,.45,.95,1.65,1.4,4.45,3.65] as const
export function headphoneCurve(eq:number[],mix:'legacy'|'stereo'|'spatial'='legacy') {
  const correction=mix==='legacy'?clarity:mix==='spatial'?spatial:stereo
  return eq.map((v,i)=>v+correction[i]*(1-Math.abs(v)/12))
}

// Only the mono send is filtered. Together with the untouched direct path
// the mid transfer is 1 + send * H(f), while the side transfer stays 1.
// The broad presence bell and shelf work on correlated content only.
// A 10 dB bell in this branch adds about 2.25 dB over the old headphone
// mix at 1.25 kHz, without applying a 10 dB EQ to the stereo master.
// Put the mute gain AFTER the filter so its tail cannot bleed into stereo.
export function spatialCentre(ctx:BaseAudioContext,source:AudioNode,target:AudioNode) {
  const voice=ctx.createBiquadFilter()
  voice.channelCountMode='explicit'
  voice.channelCount=1
  voice.channelInterpretation='speakers'
  voice.type='peaking'
  voice.frequency.value=1250
  voice.Q.value=.43
  voice.gain.value=10
  const air=ctx.createBiquadFilter()
  air.type='highshelf'
  air.frequency.value=Math.min(5100,ctx.sampleRate*.4)
  air.gain.value=5.5
  const send=ctx.createGain()
  send.gain.value=0
  source.connect(voice).connect(air).connect(send).connect(target)
  return send
}

export function fiveBand(values:number[]) {
  return values.length===5?values:values.filter((_,i)=>i%2).map(v=>Math.round(v))
}

// A first half-dB edit must not release a previously large five-band
// safety cut all at once. Only retain the part of each old boost still in
// use. New boosts follow the measured response, and Flat clears the floor.
export function legacyReserve(original:number[]|undefined,eq:number[]) {
  if(!original || eq.length!==10)return 0
  return original.reduce((sum,v,i)=>sum+Math.max(0,Math.min(v,eq[2*i+1])),0)
}

export function configureFilter(filter:BiquadFilterNode,i:number,rate:number) {
  filter.type=i===1?'lowshelf':i===9?'highshelf':'peaking'
  filter.frequency.value=Math.min(bands[i],rate*.46)
  filter.Q.value=i%2?1:1.4
}

// Measure the overlap of boosts, not the sum of ten unrelated maxima.
// Ignore cuts to keep headroom when an adjacent cut is released. The probe
// is disconnected. Cache its response until that band's half-dB step changes.
export function curveReserve(ctx:BaseAudioContext) {
  const n=224, nyquist=ctx.sampleRate/2
  const points=Float32Array.from([0,...Array.from({length:n},(_,i)=>10*(nyquist/10)**(i/n)),
    ...bands.map(hz=>Math.min(hz,ctx.sampleRate*.46)),nyquist])
  const magnitudes=new Float32Array(points.length)
  const phase=new Float32Array(points.length)
  const total=new Float64Array(points.length)
  const probe=ctx.createBiquadFilter()
  const last=bands.map(()=>0)
  const profiles=bands.map(()=>new Float32Array(points.length))
  let result=0
  return (eq:number[])=>{
    // Preserve the original master gain until the user actually edits a
    // five-band curve. Opening the pane or moving volume must not change it.
    if(eq.length===5)return eq.reduce((sum,v)=>sum+Math.max(0,v),0)
    let dirty=false
    for(let i=0;i<eq.length;i++) {
      const boost=Math.max(0,eq[i])
      if(last[i]===boost)continue
      dirty=true
      const row=profiles[i]
      if(!boost)row.fill(0)
      else {
        configureFilter(probe,i,ctx.sampleRate)
        probe.gain.value=boost
        try {probe.getFrequencyResponse(points,magnitudes,phase)}
        catch {magnitudes.fill(NaN)}
        for(let k=0;k<points.length;k++) {
          const db=20*Math.log10(magnitudes[k])
          row[k]=Number.isFinite(db)?Math.max(0,db):boost
        }
      }
      last[i]=boost
    }
    if(dirty) {
      total.fill(0)
      for(let i=0;i<eq.length;i++)if(last[i]>0)
        for(let k=0;k<points.length;k++)total[k]+=profiles[i][k]
      const sum=last.reduce((s,v)=>s+v,0)
      const maximum=Math.max(...total,...last)
      // Include a small guard between probe points for overlapping curves.
      result=Math.min(sum,maximum+.15)
    }
    return result
  }
}
