// The existing volume slider is the only control. Ease into +4 dB,
// keeping the bottom end close to its former sensitivity.
declare const REPRISE_LIMITER:string

type Branch={node:AudioWorkletNode;wet:GainNode}
export function volumeControl(ctx:AudioContext,source:GainNode,out:AudioNode,unavailable?:()=>void) {
  let level=0,limited=!!ctx.audioWorklet && typeof REPRISE_LIMITER==='string'
  if(!limited)unavailable?.()
  function apply(value:number) {
    level=Math.min(limited?2:1,Math.max(0,value))
    const t=Math.min(1,level/.6)
    // 0..100 stays identical to RC6. The upper half adds 6 dB per
    // 50 points. The extra preamp never enters the unprotected dry path.
    const gain=level<=1 ? level*10**(.2*t*t*(3-2*t)) : 10**(.2+.6*(level-1))
    // Above the threshold, the excess gain only exists inside the stereo
    // limiter. If the worklet cannot run, use a monotone unity-capped curve.
    const knee=.6*10**.2
    const dryGain=level<=.6 ? gain : knee+(1-knee)*(level-.6)/.4
    const master=limited?Math.min(.96,gain):dryGain
    source.gain.setTargetAtTime(master,ctx.currentTime,.012)
    void set(limited && gain>.96 ? 20*Math.log10(gain/.96) : 0)
  }
  const dry=ctx.createGain()
  source.connect(dry).connect(out)
  let ready:Promise<void>|undefined,branch:Branch|undefined
  let target=0,attack=0,reserve=0,retire=0,revision=0
  function load() {
    // A file: document has an opaque origin. Edge rejects its blob:null
    // worklet URLs. Use the same bundled code on file: and both native hosts.
    return ctx.audioWorklet.addModule('data:text/javascript;charset=utf-8,'+encodeURIComponent(REPRISE_LIMITER))
  }
  function disconnect(old:Branch) {
    old.node.onprocessorerror=null
    source.disconnect(old.node)
    old.node.disconnect()
    old.wet.disconnect()
    old.node.port.postMessage('stop')
    old.node.port.close()
    branch=undefined
  }
  function restore() {
    if(branch)disconnect(branch)
    dry.gain.cancelScheduledValues(ctx.currentTime)
    dry.gain.setValueAtTime(1,ctx.currentTime)
    target=attack=0
    limited=false
    apply(level)
    unavailable?.()
  }
  async function set(db:number,strength=attack) {
    if(!limited || (db===target && strength===attack))return
    attack=strength
    const active=db>0 || attack>0
    clearTimeout(retire)
    const ticket=++revision
    target=db
    if(!branch && active) {
      try {
        await (ready??=load())
        if(ticket!==revision)return
        const node=new AudioWorkletNode(ctx,'reprise-output',{
          channelCount:2,channelCountMode:'explicit',numberOfOutputs:1,outputChannelCount:[2]
        })
        node.parameters.get('reserve')!.value=reserve
        const wet=ctx.createGain()
        wet.gain.value=0
        source.connect(node).connect(wet).connect(out)
        branch={node,wet}
        node.onprocessorerror=()=>{if(branch?.node===node)restore()}
      } catch {
        if(ticket===revision){ready=undefined;restore()}
        return
      }
    }
    if(!branch)return
    const old=branch,now=ctx.currentTime
    function fade(p:AudioParam,value:number,wait:number,length:number) {
      const anchor=p.value
      if(p.cancelAndHoldAtTime)p.cancelAndHoldAtTime(now)
      else p.cancelScheduledValues(now)
      p.setValueAtTime(anchor,now)
      p.setValueAtTime(anchor,now+wait)
      p.linearRampToValueAtTime(value,now+wait+length)
    }
    fade(old.node.parameters.get('db')!,db,0,db>0 ? .048 : .01)
    fade(old.node.parameters.get('attack')!,attack,0,.035)
    fade(dry.gain,active?0:1,.012,.008)
    fade(old.wet.gain,active?1:0,.012,.008)
    if(!active){
      const release=()=>{
        if(branch!==old||ticket!==revision)return
        if(ctx.currentTime>=now+.025)disconnect(old)
        else if(ctx.state==='running')retire=window.setTimeout(release,60)
        else if(ctx.state==='suspended')ctx.addEventListener('statechange',release,{once:true})
      }
      retire=window.setTimeout(release,250)
    }
  }
  return Object.assign(apply,{
    setAttack:(mode:0|1|2)=>void set(target,mode),
    newTrack:()=>branch?.node.port.postMessage('track'),
    setReserve:(db:number)=>{
      reserve=Math.max(0,Math.min(2,db))
      branch?.node.parameters.get('reserve')!.setTargetAtTime(reserve,ctx.currentTime,.025)
    }
  })
}
