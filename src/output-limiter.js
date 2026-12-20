// Locally bundled AudioWorklet. One envelope for both channels, after the
// player's volume control. The linked peak detector preserves the stereo image.
class RepriseLimiter extends AudioWorkletProcessor {
  static get parameterDescriptors() {
    // Includes the master trim of 20 log10(0.96). The actual peak
    // ceiling and the linked lookahead are unchanged at every setting.
    return [{name:'db', defaultValue:0, minValue:0, maxValue:17, automationRate:'k-rate'},
            {name:'reserve', defaultValue:0, minValue:0, maxValue:2, automationRate:'k-rate'},
            {name:'attack', defaultValue:0, minValue:0, maxValue:2, automationRate:'k-rate'}]
  }
  constructor() {
    super()
    this.finished=false
    this.referenceDb=4-20*Math.log10(.96)
    this.confirmed=this.observed=this.high=this.previous=this.windowPeak=this.frames=0
    this.ignore=0
    this.scale=1
    this.port.onmessage=({data})=>{
      if(data==='stop')this.finished=true
      if(data==='track'){
        this.confirmed=this.observed=this.high=this.previous=this.windowPeak=this.frames=0
        // The outgoing voice fades within 6 ms. Ignore it for metering.
        this.ignore=Math.ceil(sampleRate*.007)
      }
    }
    this.look = Math.ceil(sampleRate*.004)
    this.release = 1-Math.exp(-1/(sampleRate*.100))
    this.delay = [new Float32Array(this.look),new Float32Array(this.look)]
    this.ring = 0
    this.windowFrames=Math.ceil(sampleRate*.032)
    this.trim=1
    this.corrections=new Float32Array(this.look).fill(1)
    this.time = 0
    this.gain = 1
    this.level = 1
    this.hold = Math.ceil(sampleRate*.012)
    this.peaks = new Float32Array(this.look+this.hold+2)
    this.times = new Float64Array(this.peaks.length)
    const smooth=ms=>1-Math.exp(-1000/(sampleRate*ms))
    this.strength=0
    this.room=0
    this.split=1-Math.exp(-2*Math.PI*1350/sampleRate)
    this.cut=1-Math.exp(-2*Math.PI*6400/sampleRate)
    this.lowL=this.lowR=this.edgeL=this.edgeR=0
    this.fast=this.base=this.pick=this.bed=0
    this.onset=this.body=0
    this.rise=smooth(.6)
    this.fall=smooth(14)
    this.follow=smooth(19)
    this.decay=smooth(75)
    this.open=smooth(1)
    this.close=smooth(9)
    // Keep the leading cycles of a kick before attenuating its tail.
    this.fill=smooth(14)
    this.drain=smooth(95)
    this.head = this.tail = 0
  }
  // Two side chains, one common gain. The presence detector can hear a
  // pick over a sustained bass note. No filters are put in the audio path.
  contrast(left,right) {
    this.lowL+=(left-this.lowL)*this.split
    this.lowR+=(right-this.lowR)*this.split
    this.edgeL+=(left-this.lowL-this.edgeL)*this.cut
    this.edgeR+=(right-this.lowR-this.edgeR)*this.cut
    const full=Math.max(Math.abs(left),Math.abs(right))
    const edge=Math.max(Math.abs(this.edgeL),Math.abs(this.edgeR))
    this.fast+=(full-this.fast)*(full>this.fast?this.rise:this.fall)
    this.base+=(this.fast-this.base)*(this.fast>this.base?this.follow:this.decay)
    this.pick+=(edge-this.pick)*(edge>this.pick?this.rise:this.fall)
    this.bed+=(this.pick-this.bed)*(this.pick>this.bed?this.follow:this.decay)
    // Require a real rise above the local envelope and the noise floor.
    const wide=(this.fast-1.3*this.base-.001)/(this.base+.002)
    const pluck=(this.pick-1.35*this.bed-.0007)/(this.bed+.018*this.base+.001)
    const hit=Math.max(0,Math.min(1,Math.max(wide,pluck)))
    this.onset+=(hit-this.onset)*(hit>this.onset?this.open:this.close)
    this.body+=(this.onset-this.body)*(this.onset>this.body?this.fill:this.drain)
  }
  // Keep the quiet passages of one song at the same setting as its loud
  // passages. A single stray sample in one render block cannot set the trim.
  // Meter the actual stereo mix upstream of the extended preamp. Both
  // channels already include the EQ, device profile and master safety trim.
  budget(a,b,n,db,reserve,strength) {
    // A drum can finish before the second window. Confirm a crest within
    // a block using its third largest magnitude, so a one- or two-sample
    // spike cannot by itself turn down the whole song. The final limiter
    // still protects every sample, including isolated impulses.
    let peak=0,second=0,third=0
    if(a)for(let i=this.ignore;i<n;i++){
      const value=Math.max(Math.abs(a[i]),Math.abs(b[i]))
      if(value>third){
        third=Math.min(value,second)
        second=Math.max(second,Math.min(value,peak))
        peak=Math.max(peak,value)
      }
    }
    this.confirmed=Math.max(this.confirmed,third)
    this.ignore=Math.max(0,this.ignore-n)
    this.observed=Math.max(this.observed,Math.min(peak,this.high))
    // Retain the original estimate from peaks at least 32 ms apart. A click across
    // adjacent blocks alone cannot qualify. Silence keeps both estimates.
    this.windowPeak=Math.max(this.windowPeak,peak)
    this.frames+=n
    if(this.frames>=this.windowFrames){
      this.high=Math.max(this.high,this.previous)
      this.previous=this.windowPeak
      this.windowPeak=this.frames=0
    }
    // Smooth only the measurement. Smoothing the slider correction itself
    // could make turning the volume DOWN temporarily increase the level.
    // Ease into the high-volume trim on enhanced routes. A strict
    // inverse peak ratio would turn increases in input into equal output.
    const enhanced=strength*.5
    const knee=.105-.015*enhanced
    // Give a first broad hit less weight than repeated peaks. Start
    // easing into the reserve immediately, without a second abrupt
    // adjustment on the next hit. Unenhanced playback keeps its meter.
    const observed=Math.max(this.observed,.75*enhanced*this.confirmed)
    const target=observed>knee ? (knee/observed)**(1-.22*enhanced) : 1
    const ms=target<this.scale ? 20+10*enhanced : 45
    this.scale=target+(this.scale-target)*Math.exp(-1000*n/(sampleRate*ms))
    const extra=db-this.referenceDb
    // Keep 1.2 dB more headroom at full enhancement on loud masters.
    // Move the knee by the same amount so extra slider travel always
    // adds gain. Quiet masters still have the full requested range.
    const headroom=1.2*enhanced
    const kneeDb=1.5-headroom
    if(extra<=kneeDb || this.scale>=1)return 1
    // Leave space for the following beat. At high drive, spending all
    // of the EQ allowance on preamp gain pins consecutive hits together.
    const reclaim=reserve*(1-.75*enhanced)
    const taper=(extra-kneeDb)*(10+headroom-reclaim)/(12-kneeDb)
    return Math.max(10**(-taper/20),this.scale)
  }
  process(inputs, outputs, params) {
    if(this.finished)return false
    const pair = inputs[0], out = outputs[0]
    const a=pair[0], b=pair[1] || a
    const n=out[0].length, db=params.db[0]
    // Fit the steady gain before the 4 ms emergency limiter. Moving below
    // the extended range immediately restores the original volume curve.
    const scale=this.budget(a,b,n,db,params.reserve[0],params.attack[0])
    const correction=scale<this.trim && scale<1 ? (this.trim/scale)**(1/n) : 1
    this.trim=scale
    const step=(10**(db/20)*scale-this.level)/n
    const strength=params.attack[0]
    const delta=(strength-this.strength)/n
    const enabled=strength>0 || this.strength>0
    // Reuse the existing 4 ms delay. Retaining a peak longer does not
    // delay playback. Recovery is gentler on the decay of a loud hit.
    const hold=Math.round(this.hold*.5*strength)
    const release=this.release/(1+.22*strength)
    // The extended range starts at 100%. During an onset, only recover
    // attenuation left over from an earlier, larger peak. Never step past
    // the linked ceiling or speed up release on an unchanging signal.
    const drive=Math.max(0,Math.min(1,(db-this.referenceDb)/12))
    const recovery=65*drive
    // At high gain a quiet hit has spare room for a larger boost than
    // a loud one. Ease back that advantage to retain velocity contrast.
    const lift=.5-.25*drive*Math.min(1,(1-scale)*1.5)
    const tailDepth=.15-.05*drive
    const size=this.peaks.length, look=this.look
    let head=this.head, tail=this.tail, ring=this.ring
    for(let i=0;i<n;i++,this.time++) {
      this.level+=step
      const l=a ? a[i]*this.level : 0
      const r=b ? b[i]*this.level : 0
      // Monotone queue holds the largest absolute sample in the lookahead
      // including the sample about to leave the delay. No per-block allocations.
      while(head!==tail && this.times[head]<this.time-look-hold)head=(head+1)%size
      const peak=Math.max(Math.abs(l),Math.abs(r))
      while(head!==tail) {
        const prev=(tail+size-1)%size
        if(this.peaks[prev]>peak)break
        tail=prev
      }
      this.peaks[tail]=peak
      this.times[tail]=this.time
      tail=(tail+1)%size
      const max=this.peaks[head]
      const safe=max>.96 ? .96/max : 1
      if(safe<this.gain)this.gain=Math.max(safe,this.gain-1/look)
      else {
        // Retire only the part of the fast attenuation already covered
        // by the slower trim, in sync with the delayed audio. Otherwise
        // a sustained peak dips twice when the meter first takes over.
        this.gain=Math.min(safe,this.gain*this.corrections[ring])
        const speed=1+recovery*this.strength*this.onset*(1-safe)
        this.gain+=(safe-this.gain)*Math.min(1,release*speed)
      }
      this.corrections[ring]=correction
      let gain=this.gain
      if(enabled) {
        this.strength+=delta
        this.contrast(a?a[i]:0,b?b[i]:0)
        // Reserve only surplus headroom. A new peak can consume all of
        // it in one lookahead window, before that sample reaches the output.
        const spare=max>=.96 ? 0 : max<=.64 ? .5 : .96/max-1
        if(spare<this.room)this.room=Math.max(spare,this.room-.5/look)
        else this.room+=(spare-this.room)*this.drain
        const punch=this.room*lift*this.onset
        // Keep some contrast when the hit itself is at the ceiling.
        const decay=tailDepth*this.body*(1-this.onset)
        gain*=1+this.strength*(punch-decay)
      }
      out[0][i]=this.delay[0][ring]*gain
      out[1][i]=this.delay[1][ring]*gain
      this.delay[0][ring]=l
      this.delay[1][ring]=r
      if(++ring===look)ring=0
    }
    if(enabled && strength===0) {
      this.lowL=this.lowR=this.edgeL=this.edgeR=0
      this.fast=this.base=this.pick=this.bed=0
      this.room=this.onset=this.body=0
    }
    this.strength=strength
    this.head=head
    this.tail=tail
    this.ring=ring
    return true
  }
}
registerProcessor('reprise-output',RepriseLimiter)
