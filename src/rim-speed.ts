// Change only playback rate. Replacing an animation or changing its duration
// would rewind the pattern on every pause, seek or beat.
export function rimSpeed() {
  let animations:Animation[]=[],dirty=true,last=1
  const ribbon=(name:string)=>name==='orbit'||name==='stardrift'
  const mark=(e:AnimationEvent)=>{if(ribbon(e.animationName))dirty=true}
  document.addEventListener('animationstart',mark,true)
  document.addEventListener('animationcancel',mark,true)
  return (rate:number)=>{
    const speed=Math.round(rate*25)/25
    if (speed===last && !dirty)return
    if (dirty) {
      animations=document.getAnimations().filter(a=>
        a instanceof CSSAnimation && ribbon(a.animationName))
      dirty=false
    }
    for (const item of animations) {
      if (item.playState==='idle')continue
      if(typeof item.updatePlaybackRate==='function')item.updatePlaybackRate(speed)
      else item.playbackRate=speed
    }
    last=speed
  }
}
