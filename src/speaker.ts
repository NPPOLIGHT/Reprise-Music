// Android speaker profiles. The stream and the saved five-band EQ remain
// untouched. Only the system can distribute this stereo mix to the drivers.
export type SpeakerMode='off'|'warm'|'wide'
type Wet={input:GainNode;level:GainNode;width:GainNode;bass:AudioParam;lowMid:AudioParam}

// The spatial renderer already supplies difference cues. Keep the bass
// boost bounded and move its centre down, without adding another filter.
const ordinary={hz:155,cut:-1.15,trim:2.8}
// Shift weight below the upper-bass overlap on already spatial mixes.
// Keep the same maximum boost, damping and profile headroom.
const spatial={hz:100,cut:-.65,trim:2.35}

function path(ctx:BaseAudioContext,source:AudioNode,out:AudioNode):Wet {
  const input=ctx.createGain()
  input.channelCountMode='explicit'
  input.channelCount=2
  input.channelInterpretation='speakers'
  // Emphasise audible upper bass rather than boosting subsonic content.
  const bells:BiquadFilterNode[]=[]
  let tone:AudioNode=input
  for(const [hz,q,gain] of [[ordinary.hz,.87,2.15],[425,1.07,ordinary.cut],[3050,.8,.85]]) {
    const bell=ctx.createBiquadFilter()
    bell.type='peaking'
    bell.frequency.value=Math.min(ctx.sampleRate*.42,hz)
    bell.Q.value=q
    bell.gain.value=gain
    bells.push(bell)
    tone=tone.connect(bell)
  }
  // Add +k*(L-R) to L and -k*(L-R) to R, above the bass range only.
  // No interchannel delay, no artificial stereo on mono input. Folding the
  // result down to mono cancels the side branch sample for sample.
  const channels=tone.connect(ctx.createChannelSplitter(2))
  const reverse=ctx.createGain()
  reverse.gain.value=-1
  const delta=ctx.createBiquadFilter()
  delta.type='highpass'
  delta.frequency.value=540
  delta.Q.value=-4 // Web Audio highpass Q is expressed in dB.
  channels.connect(delta,0)
  channels.connect(reverse,1)
  reverse.connect(delta)
  const width=ctx.createGain()
  delta.connect(width)
  width.gain.value=0
  const inverse=ctx.createGain()
  inverse.gain.value=-1
  const pair=ctx.createChannelMerger(2)
  width.connect(pair,0,0)
  width.connect(inverse).connect(pair,0,1)
  const level=ctx.createGain()
  level.gain.value=0
  tone.connect(level)
  pair.connect(level)
  level.connect(out)
  source.connect(input)
  return {input,level,width,bass:bells[0].frequency,lowMid:bells[1].gain}
}

export function speakerStage(ctx:BaseAudioContext,source:AudioNode) {
  const dry=ctx.createGain(),output=ctx.createGain()
  source.connect(dry).connect(output)
  let wet:Wet|undefined
  let enabled:SpeakerMode='off',trim=1,retire=0,revision=0
  let tuning=ordinary
  function set(mode:SpeakerMode,volume:number,speakerScene=false) {
    const next=mode==='wide' && speakerScene?spatial:ordinary
    // The spatial mix no longer adds the second stereo widening stage.
    // Both profiles retain more headroom than the maximum bass boost.
    const level=Math.max(0,Math.min(1,volume/100))
    const target=mode==='off'?1:10**(-next.trim*level*level/20)
    if(enabled===mode && trim===target && tuning===next)return
    clearTimeout(retire)
    const change=++revision
    if(mode!=='off' && !wet) {
      wet=path(ctx,source,output)
      wet.bass.value=next.hz
      wet.lowMid.value=next.cut
    }
    // Schedule both paths on the same future audio quantum.
    const now=ctx.currentTime,time=now+.005
    const ramp=(p:AudioParam,value:number)=>{
      // An explicit anchor is essential after a long steady passage:
      // a new ramp alone starts at the previous automation event.
      const previous=p.value
      // If a previous fade is still running, freeze it now. Waiting
      // until the scheduled start to freeze would step back by 5 ms.
      if(p.cancelAndHoldAtTime)p.cancelAndHoldAtTime(now)
      else p.cancelScheduledValues(now)
      p.setValueAtTime(previous,now)
      p.setValueAtTime(previous,time)
      p.linearRampToValueAtTime(value,time+.045)
    }
    if(wet) {
      if(mode!=='off' && tuning!==next) {
        ramp(wet.bass,next.hz)
        ramp(wet.lowMid,next.cut)
      }
      ramp(wet.width.gain,mode==='wide' && next===ordinary ? .085 : 0)
      ramp(wet.level.gain,mode==='off'?0:target)
      ramp(dry.gain,mode==='off'?1:0)
      if(mode==='off') {
        const old=wet
        // Retire after the audio clock has finished the crossfade. A paused
        // context can safely hold a disconnected-from-the-device graph.
        const release=()=>{
          if(change!==revision || old!==wet || enabled!=='off')return
          if(ctx.currentTime<time+.05) {
            if(ctx.state==='running')retire=window.setTimeout(release,80)
            else if(ctx.state==='suspended')ctx.addEventListener('statechange',release,{once:true})
            return
          }
          source.disconnect(old.input)
          old.level.disconnect()
          wet=undefined
        }
        retire=window.setTimeout(release,90)
      }
    }
    // Retain the wet profile during fade-out in case it is re-enabled.
    if(mode!=='off')tuning=next
    enabled=mode
    trim=target
  }
  return {output,set}
}
