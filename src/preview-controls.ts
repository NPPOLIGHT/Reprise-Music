import {previewSeconds,type PreviewTime} from './loop.ts'
import {byId,button,input,message} from './ui.ts'

type Settings=PreviewTime & {auto:boolean}
const storeKey='reprise.audition.v1'
function settings():Settings {
  try {
    const data=JSON.parse(localStorage.getItem(storeKey)??'{}')
    return {before:previewSeconds(data.before),after:previewSeconds(data.after),auto:data.auto!==false}
  } catch {return {before:4,after:4,auto:true}}
}

// Kept outside the song profile. Changing a listening preference must never
// create a preset, move A/B or affect the global infinite-playback switch.
export function previewControls(changed:(toggled:boolean)=>void) {
  const state=settings()
  const toggle=button('autoPreview')
  const fields={before:input('previewBefore'),after:input('previewAfter')}
  function paint() {
    fields.before.value=String(state.before)
    fields.after.value=String(state.after)
    toggle.setAttribute('aria-pressed',String(state.auto))
    byId('previewCaption').textContent=state.auto?'自动试听':'手动试听'
  }
  function commit(next:Settings) {
    const toggled=state.auto!==next.auto
    const restart=toggled || next.before!==state.before || next.after!==state.after
    Object.assign(state,next)
    paint()
    if(!restart)return
    try {localStorage.setItem(storeKey,JSON.stringify(state))} catch { /* Session only */ }
    changed(toggled)
  }
  for(const side of ['before','after'] as const) {
    const field=fields[side]
    field.onfocus=()=>field.select()
    field.onchange=()=>{
      if(!field.validity.valid || !Number.isFinite(field.valueAsNumber)) {
        field.value=String(state[side])
        message('试听时间可设为 0.1 到 60 秒，最多一位小数。')
        return
      }
      commit({...state,[side]:previewSeconds(field.valueAsNumber)})
    }
    field.onkeydown=e=>{
      if(e.key==='Escape')field.value=String(state[side])
      if(e.key==='Enter'||e.key==='Escape'){e.preventDefault();field.blur()}
    }
  }
  toggle.onclick=()=>commit({...state,auto:!state.auto})
  paint()
  return state
}
