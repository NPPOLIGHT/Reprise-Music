import { type Region, minimum, region, valid } from './loop.ts'
import { byId, button, input, parseTime, time, message } from './ui.ts'
import { frameAt } from './wave.ts'

type Panel = {data:{length:number;sampleRate:number}; selection:Region; position:number}
type Action = (r:Region,commit:boolean)=>void

export function connectEditor(get:()=>Panel|undefined, change:Action, seek:(frame:number)=>void) {
  function adjust(key:'a'|'b',frame:number,commit=true,strict=false) {
    const panel=get()
    if (!panel) return
    const {data,selection:r}=panel
    const min=minimum(data)
    const lo=key==='a'?0:r.a+min
    const hi=key==='a'?r.b-min:data.length
    if (!Number.isFinite(frame) || (strict && (frame<lo || frame>hi))) {
      message('请输入分:秒.毫秒或秒数，起点与终点至少相隔 0.25 秒。')
      input(key).value=time(r[key]/data.sampleRate,true)
      return
    }
    const target=Math.round(Math.min(hi,Math.max(lo,frame)))
    const next=region(key==='a'?target:r.a,key==='b'?target:r.b,data,r.fade*1000/data.sampleRate)
    if (valid(next,data)) change(next,commit)
  }
  for (const key of ['a','b'] as const) {
    const edit=input(key)
    edit.onfocus=()=>edit.select()
    edit.onchange=()=>{
      const panel=get()
      if (!panel) return
      const frame=Math.round(parseTime(edit.value)*panel.data.sampleRate)
      adjust(key,frame,true,true)
    }
    edit.onkeydown=e=>{
      const panel=get()
      if (!panel) return
      if (e.key==='Escape') edit.value=time(panel.selection[key]/panel.data.sampleRate,true)
      if (e.key==='Escape' || e.key==='Enter') edit.blur()
    }
    button('pin'+key.toUpperCase()).onclick=()=>{
      const panel=get()
      if (panel) adjust(key,panel.position,true,true)
    }
    const mark=button('mark'+key.toUpperCase())
    let original:Region|undefined
    mark.onpointerdown=e=>{
      if (e.button!==0 || !get()) return
      original=get()!.selection
      mark.setPointerCapture(e.pointerId)
    }
    mark.onpointermove=e=>{
      const panel=get()
      if (panel && original && mark.hasPointerCapture(e.pointerId))
        adjust(key,frameAt(e,panel.data.length),false)
    }
    mark.onpointerup=e=>{
      const panel=get()
      if (panel && original && mark.hasPointerCapture(e.pointerId)) {
        if (original[key]!==panel.selection[key]) change(panel.selection,true)
        original=undefined
      }
    }
    mark.onpointercancel=()=>{
      if (original) change(original,false)
      original=undefined
    }
    mark.onkeydown=e=>{
      const panel=get()
      if (!panel || !['ArrowLeft','ArrowRight'].includes(e.key)) return
      e.preventDefault()
      const jump=Math.round((e.shiftKey ? 0.1 : 0.01)*panel.data.sampleRate)
      adjust(key,panel.selection[key]+(e.key==='ArrowLeft' ? -jump : jump))
    }
  }
  for (const el of document.querySelectorAll<HTMLButtonElement>('[data-step]')) {
    el.onclick=e=>{
      const panel=get()
      if (!panel) return
      const key=el.dataset.step![0] as 'a'|'b'
      const amt=Math.round(panel.data.sampleRate*(e.shiftKey ? 0.1 : 0.01))
      adjust(key,panel.selection[key]+(el.dataset.step![1]==='+' ? amt : -amt))
    }
  }
  const fade=input('fade')
  const updateFade=(commit:boolean)=>{
    const panel=get()
    if (!panel) return
    const {a,b}=panel.selection
    change(region(a,b,panel.data,Number(fade.value)),commit)
  }
  fade.oninput=()=>updateFade(false)
  fade.onchange=()=>updateFade(true)

  const wave=byId('wave')
  wave.onpointerdown=e=>{
    if (e.button!==0 || !get()) return
    wave.setPointerCapture(e.pointerId)
  }
  wave.onpointerup=e=>{
    const panel=get()
    if (panel && wave.hasPointerCapture(e.pointerId)) seek(frameAt(e,panel.data.length))
  }
  wave.onkeydown=e=>{
    const panel=get()
    if (!panel) return
    const step=panel.data.sampleRate*5
    const values:Record<string,number>={ArrowLeft:panel.position-step,ArrowRight:panel.position+step,
      Home:0,End:panel.data.length-1}
    if (e.key in values) {
      e.preventDefault()
      seek(values[e.key])
    }
  }
}
