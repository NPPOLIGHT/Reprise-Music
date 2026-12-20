import { type Region, maxFade, minimum, region, valid } from './loop.ts'
import { byId, button, fillRange, input, parseTime, time, message } from './ui.ts'
import { frameAt } from './wave.ts'
import { nearbyControls } from './nearby-controls.ts'
import { preciseEditor } from './precision.ts'

import type {AudioDataSource} from './stream.ts'

type Panel = {data:AudioDataSource; selection:Region; position:number}
type Action = (r:Region,commit:boolean,auditionPoint?:boolean)=>void

export function connectEditor(get:()=>Panel|undefined, change:Action, seek:(frame:number)=>void) {
  let cancelDrag:(()=>void)|undefined
  const nearby=nearbyControls(get,r=>change(r,true,true))
  const precision=preciseEditor(()=>cancelDrag?.(),nearby.release)
  function adjust(key:'a'|'b',frame:number,commit=true,strict=false,original?:Region) {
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
    if (original && target===r[key])return
    // Crossing a fade limit while dragging is reversible until release.
    const next=original && target===original[key] ? original :
      region(key==='a'?target:r.a,key==='b'?target:r.b,data,(original??r).fade*1000/data.sampleRate)
    if (valid(next,data)) {
      change(next,commit)
      if(commit)nearby.search(key)
    }
  }
  for (const key of ['a','b'] as const) {
    const edit=input(key)
    edit.enterKeyHint='done'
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
      if (e.key==='Escape' || e.key==='Enter') { e.preventDefault();edit.blur() }
    }
    button('pin'+key.toUpperCase()).onclick=()=>{
      const panel=get()
      if (panel) adjust(key,panel.position,true,true)
    }
    const mark=button('mark'+key.toUpperCase())
    mark.onpointerdown=e=>{
      const panel=get()
      if (e.button!==0 || !panel || cancelDrag || !e.isPrimary) return
      const {selection:original,data}=panel
      const {pointerId:id,clientX:start}=e
      const width=wave.getBoundingClientRect().width
      if (!width) return
      mark.setPointerCapture(id)
      nearby.reset()
      // The labels extend to one side of each handle. Measure displacement
      // from the grab point so a tap at the edge never shifts a marker.
      let moving=false
      mark.onpointermove=event=>{
        if (event.pointerId!==id) return
        const dx=event.clientX-start
        if (!moving && Math.abs(dx)<(e.pointerType==='touch'?2:0.5))return
        moving=true
        adjust(key,original[key]+dx*data.length/width,false,false,original)
      }
      function finish(commit:boolean) {
        cancelDrag=undefined
        mark.onpointermove=mark.onpointerup=mark.onpointercancel=mark.onlostpointercapture=null
        const now=get()?.selection
        if (now && original[key]!==now[key]) change(commit?now:original,commit)
        if(commit)nearby.search(key)
      }
      mark.onpointerup=event=>{if (event.pointerId===id)finish(true)}
      mark.onpointercancel=mark.onlostpointercapture=event=>{if (event.pointerId===id)finish(false)}
      cancelDrag=()=>finish(false)
    }
    mark.onkeydown=e=>{
      const panel=get()
      if (!panel || !['ArrowLeft','ArrowRight'].includes(e.key)) return
      e.preventDefault()
      const jump=Math.round((e.shiftKey ? 100 : precision.step())*panel.data.sampleRate/1000)
      adjust(key,panel.selection[key]+(e.key==='ArrowLeft' ? -jump : jump))
    }
  }
  for (const el of document.querySelectorAll<HTMLButtonElement>('[data-step]')) {
    el.onclick=e=>{
      const panel=get()
      if (!panel) return
      const key=el.dataset.step![0] as 'a'|'b'
      const amt=Math.round(panel.data.sampleRate*(e.shiftKey ? 100 : precision.step())/1000)
      adjust(key,panel.selection[key]+(el.dataset.step![1]==='+' ? amt : -amt))
    }
  }
  // Keep the full slider width for sub-second edits. Switch scales only
  // on explicit requests or new selections, never partway through a drag.
  const fade=input('fade'),ms=input('fadeMs')
  const short=button('fadeShort'),long=button('fadeLong')
  const fine=250
  let extended=false
  function showFade(fresh=false) {
    const panel=get()
    if (!panel)return
    const {data,selection}=panel
    const max=Math.floor(maxFade(selection,data)*1000/data.sampleRate)
    const value=Math.min(max,Math.round(selection.fade*1000/data.sampleRate))
    if(fresh || max<=fine || value>fine)extended=value>fine
    short.setAttribute('aria-pressed',String(!extended))
    long.setAttribute('aria-pressed',String(extended))
    long.disabled=max<=fine
    short.disabled=fade.disabled=ms.disabled=ms.hidden=!max
    short.title=value>fine?'缩短至 250 毫秒':'微调至 '+Math.min(fine,max)+' 毫秒'
    long.title=long.disabled?'需要更长的前奏和循环区间':'扩展至 '+max+' 毫秒'
    ms.max=String(max)
    fade.max=String(extended?max:Math.min(max,fine))
    fade.value=ms.value=String(value)
    fade.setAttribute('aria-valuetext',value+' 毫秒')
    byId('fadeUnit').textContent=max?'毫秒':'起点前需有余量'
    fillRange(fade)
  }
  function updateFade(value:number,commit:boolean) {
    const panel=get()
    if (!panel) return
    const {a,b}=panel.selection
    change(region(a,b,panel.data,value),commit)
  }
  short.onclick=()=>{
    extended=false
    if(fade.valueAsNumber>fine)updateFade(fine,true)
    else showFade()
  }
  long.onclick=()=>{extended=true;showFade()}
  fade.oninput=()=>updateFade(fade.valueAsNumber,false)
  fade.onchange=()=>updateFade(fade.valueAsNumber,true)
  ms.onfocus=()=>ms.select()
  ms.onchange=()=>{
    if(!Number.isInteger(ms.valueAsNumber)||!ms.validity.valid) {
      message('请输入 0 到 '+ms.max+' 之间的整数毫秒。')
      ms.value=fade.value
      return
    }
    if(ms.valueAsNumber!==fade.valueAsNumber)updateFade(ms.valueAsNumber,true)
  }
  ms.onkeydown=e=>{
    if(e.key==='Escape')ms.value=fade.value
    if(e.key==='Escape' || e.key==='Enter') {e.preventDefault();ms.blur()}
  }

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
  return {showFade,precision}
}
