import {android,onHost} from './native.ts'

// Android can keep a WebView attached and visible while a foreground audio
// service owns playback. Neither signal alone should restart visual work.
let resumed=true
export const foreground=()=>resumed && !globalThis.document?.hidden
let visible=foreground()
const listeners=new Set<(visible:boolean)=>void>()
export function onForeground(handler:(visible:boolean)=>void) {
  listeners.add(handler)
  return ()=>{listeners.delete(handler)}
}
function changed() {
  if(visible===foreground())return
  visible=foreground()
  for(const listener of listeners)listener(visible)
}
globalThis.document?.addEventListener('visibilitychange',changed)
if(android)onHost(command=>{
  if(command==='motion:pause'||command==='motion:resume') {
    resumed=command==='motion:resume'
    changed()
  }
})
