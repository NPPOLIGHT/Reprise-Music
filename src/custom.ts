import {presetEditor} from './preset-editor.ts'
import type {Profile} from './profiles.ts'
import { connectEditor } from './editor.ts'
import { paintWave } from './wave.ts'
import { maxFade, region, type Region } from './loop.ts'
import type { Track } from './loader.ts'
import type { Transport } from './transport.ts'
import { same, type Suggestion } from './automatic.ts'
import { byId, button, input, select, replaceIcon, time, fillRange } from './ui.ts'

export function customEditor(
  transport:Transport, unlock:()=>Promise<boolean>, toggle:()=>void,
  save:(book:Profile)=>void, restorePlayback:(seeked:boolean)=>void
) {
  const dialog=byId<HTMLDialogElement>('custom')
  const menu=select('choices')
  let track:Track
  let auto:Suggestion
  let draft:Region
  let usingAuto=true
  let previewKind:'original'|'preview'|undefined
  let freeSeek=false
  let incoming:Suggestion|undefined
  let analysing=false
  const presets=presetEditor(r=>{
    transport.stopPreview()
    usingAuto=!r;draft=r??auto.points;display()
  },transport,unlock)

  function open(song:Track,automatic:Suggestion,custom?:Region) {
    track=song
    auto=automatic
    incoming=undefined
    analysing=!!(track.review || track.analyseOnDemand)
    draft=custom ?? auto.points
    usingAuto=!custom
    freeSeek=false
    byId('editDuration').textContent=time(track.data.duration)
    presets.open(track,automatic.points,custom)
    dialog.showModal()
    display()
    playback()
    tick(transport.position)
  }
  function close(apply=false) {
    if (!dialog.open) return
    const book=apply?presets.save():undefined
    if(apply && !book) return
    dialog.close()
    transport.stopPreview()
    if (book) save(book)
    else restorePlayback(freeSeek)
  }
  // A review may finish during a partial time entry or a blind comparison.
  // Dragged points already have a manual draft, so they also stay put.
  function applyIncoming() {
    if(!dialog.open || !incoming || transport.previewing ||
       ['a','b'].some(id=>document.activeElement===byId(id)))return
    auto=incoming
    incoming=undefined
    analysing=false
    presets.updateAutomatic(auto.points)
    if(usingAuto)draft=auto.points
    display()
  }
  function reviewed(song:Track,suggestion:Suggestion) {
    if(!dialog.open || track!==song)return
    incoming=suggestion
    wave()
    applyIncoming()
  }
  dialog.addEventListener('focusout',()=>queueMicrotask(applyIncoming))
  function wave() {
    if (dialog.open) paintWave(track.peaks,track.data,draft,previewKind!=='original')
  }
  function tick(frame:number) {
    if (!dialog.open) return
    const clock=time(frame/track.data.sampleRate)
    const percentage=frame/track.data.length*100
    const cursor=byId('cursor')
    const left=percentage.toFixed(2)+'%'
    if(cursor.style.left!==left)cursor.style.left=left
    const current=byId('editTime'),slider=byId('wave')
    if(current.textContent!==clock)current.textContent=clock
    const value=percentage.toFixed(1)
    if(slider.getAttribute('aria-valuenow')!==value)slider.setAttribute('aria-valuenow',value)
    if(slider.getAttribute('aria-valuetext')!==clock)slider.setAttribute('aria-valuetext',clock)
  }
  function playback() {
    if (!transport.previewing) {
      previewKind=undefined
      applyIncoming()
    }
    if (!dialog.open) return
    replaceIcon(button('editPlay'),transport.playing?'pause':'play')
    byId('previewState').hidden=!previewKind
    byId('previewState').textContent=previewKind==='preview'?'正在试听衔接':'正在试听原曲首尾'
    for (const key of ['preview','original'] as const) {
      const active=key===previewKind
      const btn=button(key)
      btn.classList.toggle('active',active)
      btn.querySelector('span')!.textContent=active?'结束试听':key==='preview'?'试听衔接':'原曲对比'
      replaceIcon(btn,active?'stop':key==='preview'?'phones':'repeat')
    }
    wave()
  }
  async function preview(kind:'original'|'preview') {
    if (previewKind===kind) { transport.stopPreview(); return }
    if (!(await unlock()) || !dialog.open) return
    previewKind=kind
    transport.preview(kind==='original'?region(0,track.data.length,track.data,0):draft)
  }
  function display() {
    const {data,choices}=track
    const rate=data.sampleRate
    const label=analysing?'自动选点中':{tag:'文件标记',match:'自动匹配',edges:'自动去静音',full:'整曲保留'}[auto.source]
    const period=(draft.b-draft.a)/rate
    const index=choices.findIndex(c=>same(c,draft))
    const alt=(i:number)=>'候选 '+(i+1)
    const text=usingAuto?label:index>=0 && !same(draft,auto.points)?alt(index):'手动设置'
    byId('choiceText').textContent=text
    menu.replaceChildren(new Option(label,'auto'))
    choices.forEach((c,i)=>{
      if (same(c,auto.points)) return
      const start=time(c.a/rate,true),end=time(c.b/rate,true)
      menu.append(new Option(alt(i)+'　'+start+' – '+end,String(i)))
    })
    if (!usingAuto && text==='手动设置') menu.append(new Option(text,'manual'))
    menu.value=usingAuto?'auto':text==='手动设置'?'manual':String(index)
    menu.disabled=menu.length===1
    byId('choiceLabel').classList.toggle('fixed',menu.disabled)
    let hint=draft.a>0?'前奏只播一次，每 '+Number(period.toFixed(2))+' 秒从 B 回到 A。':'播放到 B 后回到歌曲开头。'
    if (usingAuto && auto.source==='full')
      hint=track.note ?? '未找到可靠的重复乐句，暂时保留整首歌。可拖动 A、B 调整。'
    if (usingAuto && auto.source==='edges') hint='仅略过首尾的长静音，保留有声部分。'
    if (!usingAuto && choices[index]?.strong===false) hint='请先试听这组接点，留意歌词和鼓点是否连贯。'
    if (analysing)hint=usingAuto?'正在后台分析，可直接拖动 A、B 设置循环。':'已可编辑和试听，正在后台补充波形与候选接点。'
    byId('hint').textContent=hint
    for (const k of ['a','b'] as const) input(k).value=time(draft[k]/rate,true)
    const fade=input('fade')
    fade.max=String(Math.floor(maxFade(draft,data)*1000/rate))
    fade.value=String(Math.round(draft.fade*1000/rate))
    fade.disabled=Number(fade.max)===0
    byId('fadeText').textContent=fade.disabled ? '起点前需有余量' : fade.value+' 毫秒'
    fillRange(fade)
    button('reset').disabled=usingAuto
    wave()
  }

  function reset() {
    transport.stopPreview()
    draft=auto.points
    presets.automatic()
    usingAuto=true
    display()
  }
  menu.onchange=()=>{
    if (menu.value==='auto') {reset();return}
    const next=track.choices[Number(menu.value)]
    if (next) {
      transport.stopPreview()
      draft=next
      presets.edit(next)
      usingAuto=false
      display()
    }
  }
  dialog.oncancel=e=>{e.preventDefault();close()}
  button('editPlay').onclick=toggle
  button('original').onclick=()=>preview('original')
  button('preview').onclick=()=>preview('preview')
  button('reset').onclick=reset
  button('save').onclick=()=>close(true)
  button('closeEdit').onclick=button('cancel').onclick=()=>close()
  connectEditor(
    ()=>dialog.open ? {data:track.data,selection:draft,position:transport.position}:undefined,
    r=>{
      transport.stopPreview()
      usingAuto=false
      draft=r
      presets.edit(r)
      display()
    },
    frame=>{
      if (!freeSeek) { freeSeek=true; transport.configure(undefined) }
      transport.seek(frame)
    }
  )
  new ResizeObserver(wave).observe(byId('wave'))
  return {open,close,reviewed,playback,tick,isOpen:()=>dialog.open}
}
