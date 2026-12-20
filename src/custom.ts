import {previewControls} from './preview-controls.ts'
import {presetEditor} from './preset-editor.ts'
import type {Profile} from './profiles.ts'
import { connectEditor } from './editor.ts'
import { paintWave } from './wave.ts'
import { type Choice, type Region, type Tier } from './loop.ts'
import type { Track } from './loader.ts'
import type { Transport } from './transport.ts'
import { same, type Suggestion } from './automatic.ts'
import { byId, button, input, select, replaceIcon, time } from './ui.ts'

const tierNames:Record<Tier,string>={strict:'严选',natural:'自然',long:'延长',wide:'最长'}

const methods:Record<NonNullable<Choice['method']>,string>={
  bar:'小节对齐',wave:'波形复现',phrase:'乐句重复',rhythm:'节奏相似',spectrum:'频谱匹配',pickup:'尾段短句',breath:'舒展回环'
}
type Fallback=Region & {kind:'fallback';source:'edges'|'full'}
type Candidate=Choice|Fallback
const fallbackNames={edges:'去除首尾弱声',full:'整曲保留'}
function warning(c?:Candidate) {
  if(c?.kind!=='match')return ''
  return c.continuation==='diverges'?'后续乐句不同':c.continuation==='short'?'后续不足':''
}
const overlap=(r:Region,rate:number)=>'交叠 '+Number((r.fade/rate).toFixed(3))+' 秒'
function method(c?:Candidate) {
  return c?.kind==='match' && c.method?methods[c.method]:''
}

export function customEditor(
  transport:Transport, unlock:()=>Promise<boolean>, toggle:()=>void,
  save:(book:Profile)=>void, restorePlayback:(seeked:boolean)=>void
) {
  const dialog=byId<HTMLDialogElement>('custom')
  const menu=select('choices')
  const tiers=byId('tierChoices')
  const count=document.createElement('span')
  count.id='choiceCount'
  byId('choiceText').after(count)
  // The visible shortcuts and the menu must refer to the same review,
  // including while a newer analysis waits for an audition to finish.
  let choices:Choice[]
  let fallback:Fallback|undefined
  function collect(song:Track) {
    choices=song.choices.slice()
    const base=song.fallback
    fallback=base && (base.source==='edges'||base.source==='full')?
      {...base.points,kind:'fallback',source:base.source}:undefined
  }
  const primary=(tier:Tier)=>choices.find(c=>c.kind==='match' && c.tier===tier)
  const shortcuts=(Object.keys(tierNames) as Tier[]).map(tier=>{
    const key=document.createElement('button'),stamp=document.createElement('small')
    key.type='button'
    key.dataset.tier=tier
    key.append(tierNames[tier],stamp)
    key.onclick=()=>audition(primary(tier))
    tiers.append(key)
    return {key,stamp,tier}
  })
  let track:Track
  let auto:Suggestion
  let draft:Region
  let usingAuto=true
  let picked:Candidate|undefined
  let dragging:number|undefined
  let previewTicket=0
  let auditioning=false
  let onFirstReview=false
  const timing=previewControls(toggled=>{
    onFirstReview=false
    if(toggled) {
      if(timing.auto)void preview(true)
      else {previewTicket++;transport.stopPreview()}
    } else if(auditioning)void preview(true)
  })
  let freeSeek=false
  let incoming:Suggestion|undefined
  let analysing=false
  let pendingDeep:Track|undefined
  let baseHint=''
  function updateHint() {
    if(!dialog.open)return
    byId('hint').textContent=pendingDeep===track && usingAuto && !analysing?
      '正在深度分析，可先试听。'+baseHint:baseHint
  }
  function deepPending(song:Track,pending:boolean) {
    pendingDeep=pending?song:undefined
    updateHint()
  }
  const presets=presetEditor(r=>{
    if (r!==picked) picked=undefined
    usingAuto=!r;draft=r??auto.points;display(true)
    adjusted()
  },transport,unlock,()=>timing)

  function open(song:Track,automatic:Suggestion,custom?:Region) {
    track=song
    collect(song)
    picked=undefined
    auto=automatic
    incoming=undefined
    analysing=!!(track.review || track.analyseOnDemand)
    draft=custom ?? auto.points
    usingAuto=!custom
    freeSeek=false
    dragging=undefined
    byId('editDuration').textContent=time(track.data.duration)
    presets.open(track,automatic.points,custom)
    dialog.showModal()
    display(true)
    playback()
    tick(transport.position)
    precision.open()
    // Opening a paused track must stay quiet. An in-flight analysis must
    // not start an audition of a temporary whole-song placeholder.
    onFirstReview=timing.auto && transport.playing && usingAuto && analysing
    if(timing.auto && transport.playing && !onFirstReview)void preview(true)
  }
  function close(apply=false) {
    if (!dialog.open) return
    const book=apply?presets.save():undefined
    if(apply && !book) return
    previewTicket++
    onFirstReview=false
    precision.close()
    dialog.close()
    // configure() consumes the preview snapshot directly when saving.
    if (book) save(book)
    else {transport.stopPreview();restorePlayback(freeSeek)}
  }
  // A review may finish during a partial time entry or a blind comparison.
  // Keep the marker under the pointer and any open menu stable, too.
  function applyIncoming() {
    if(!dialog.open || !incoming || dragging!==undefined ||
       menu.getAttribute('aria-expanded')==='true' ||
       ['a','b','fadeMs'].some(id=>document.activeElement===byId(id)))return
    // A repeating preview may run indefinitely. Publish new alternatives
    // if the active automatic region is unchanged. Never move an audition
    // to a different point partway through an explicit comparison.
    if(transport.previewing && (!analysing || usingAuto) && !(usingAuto && same(draft,incoming.points))) {
      byId('hint').textContent='新候选已就绪，结束试听后更新。'+baseHint
      return
    }
    collect(track)
    auto=incoming
    incoming=undefined
    analysing=false
    presets.updateAutomatic(auto.points)
    if(usingAuto)draft=auto.points
    display(usingAuto)
    if(onFirstReview && usingAuto && transport.playing && !transport.previewing)
      void preview(true)
    onFirstReview=false
  }
  function reviewed(song:Track,suggestion:Suggestion) {
    if(!dialog.open || track!==song)return
    incoming=suggestion
    wave()
    applyIncoming()
  }
  dialog.addEventListener('focusout',()=>queueMicrotask(applyIncoming))
  new MutationObserver(applyIncoming).observe(menu,{attributes:true,attributeFilter:['aria-expanded']})
  dialog.addEventListener('pointerdown',event=>{
    if ((event.target as Element).closest('.mark,#fade')) dragging=event.pointerId
  })
  const finishDrag=(event:PointerEvent)=>{
    if (dragging!==event.pointerId) return
    dragging=undefined
    applyIncoming()
  }
  dialog.addEventListener('pointerup',finishDrag)
  dialog.addEventListener('pointercancel',finishDrag)
  dialog.addEventListener('lostpointercapture',finishDrag)
  function wave() {
    if (dialog.open) paintWave(track.peaks,track.data,draft,true)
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
    if(!transport.playing)onFirstReview=false
    if (!transport.previewing) {
      auditioning=false
      applyIncoming()
    }
    if (!dialog.open) return
    replaceIcon(button('editPlay'),transport.playing?'pause':'play')
    byId('previewCaption').hidden=auditioning
    byId('previewState').hidden=!auditioning
    byId('previewState').textContent=timing.auto?'循环试听中':'衔接试听中'
    const btn=button('preview')
    btn.classList.toggle('active',auditioning)
    btn.querySelector('span')!.textContent=auditioning?'结束试听':'试听衔接'
    replaceIcon(btn,auditioning?'stop':'phones')
    wave()
  }
  async function preview(restart=false) {
    onFirstReview=false
    const ticket=++previewTicket
    if (!restart && auditioning) { transport.stopPreview(); return }
    if (!(await unlock()) || !dialog.open || ticket!==previewTicket || byId<HTMLDialogElement>('blindTest').open) return
    auditioning=true
    transport.preview(draft,timing.after,timing.before,timing.auto)
  }
  function adjusted() {
    onFirstReview=false
    if(timing.auto)void preview(true)
    else {previewTicket++;transport.stopPreview()}
  }
  function audition(next?:Candidate) {
    if (!next) return
    picked=next
    draft=next
    usingAuto=false
    presets.candidate(next)
    display(true)
    // Transport retains the original position across consecutive previews.
    void preview(true)
  }
  function showChoices(rate:number) {
    const label=analysing?'自动选点中':{tag:'文件标记',match:'自动匹配',...fallbackNames}[auto.source]
    const automaticFallback=!analysing && (auto.source==='edges'||auto.source==='full')
    const extra=fallback && !automaticFallback && !same(auto.points,fallback)?fallback:undefined
    const best=choices.find(c=>same(c,auto.points))
    const selection=picked
    const index=selection?.kind==='match'?choices.findIndex(c=>same(c,selection) && c.method===selection.method):-1
    const alt=(i:number)=>{
      if (choices[i].method==='breath') return methods.breath
      const tier=choices[i].tier
      if (!tier) return '候选 '+(i+1)
      const previous=choices.slice(0,i).filter(c=>c.tier===tier).length
      return tierNames[tier]+(previous?' '+(previous+1):'')
    }
    const option=(name:string,value:string,r:Region,c?:Candidate)=>{
      const length=time(Math.round((r.b-r.a)/rate))
      const title=c?.kind==='match' && c.method==='breath'?methods.breath+' · '+overlap(c,rate):
        [name,method(c),length].filter(Boolean).join(' · ')
      const range=time(r.a/rate,true)+' – '+time(r.b/rate,true)
      const line=title+'\n'+[range,warning(c)].filter(Boolean).join(' · ')
      const item=new Option(line,value)
      item.label=line // Preserve the two lines in the popover and support a native select.
      return item
    }
    const selectedFallback=selection?.kind==='fallback'?selection:undefined
    const isExtra=!!(extra && selectedFallback && same(selectedFallback,extra))
    const text=usingAuto?label:selectedFallback?fallbackNames[selectedFallback.source]:
      index>=0?alt(index):selection?'已选候选':'手动设置'
    byId('choiceText').textContent=text
    menu.replaceChildren(option(automaticFallback?'保底 · '+label:label,'auto',auto.points,best))
    if(extra)menu.append(option('保底 · '+fallbackNames[extra.source],'fallback',extra))
    choices.forEach((c,i)=>{
      if (c.kind==='match') menu.append(option(alt(i),String(i),c,c))
    })
    if (!usingAuto && index<0 && !isExtra) menu.append(option(text,'manual',draft,selection))
    menu.value=usingAuto?'auto':isExtra?'fallback':index>=0?String(index):'manual'
    const matches=choices.filter(c=>c.kind==='match').length
    count.hidden=!matches
    count.textContent='· '+matches+' 个候选'
    menu.disabled=menu.length===1
    byId('choiceLabel').classList.toggle('fixed',menu.disabled)
    tiers.hidden=!choices.some(c=>c.kind==='match' && c.tier)
    for (const {key,stamp,tier} of shortcuts) {
      const next=primary(tier)
      key.disabled=!next
      key.setAttribute('aria-pressed',String(!!next && same(next,draft)))
      stamp.textContent=next?time(Math.round((next.b-next.a)/rate)):'—'
      key.title=next?['试听'+tierNames[tier],method(next),stamp.textContent,warning(next)].filter(Boolean).join(' · '):'暂无'+tierNames[tier]+'候选'
      key.setAttribute('aria-label',key.title)
    }
    return usingAuto?best:selection
  }
  function display(fresh=false) {
    const {data}=track
    const rate=data.sampleRate
    const period=(draft.b-draft.a)/rate
    const selected=showChoices(rate)
    let hint=draft.a>0?'前奏只播一次，每 '+Number(period.toFixed(2))+' 秒从 B 回到 A。':'播放到 B 后回到歌曲开头。'
    const base=usingAuto?auto.source:selected?.kind==='fallback'?selected.source:undefined
    if (base==='full') hint=track.note ?? '保底方案保留整曲，从结尾回到开头。可拖动 A、B 调整。'
    if (base==='edges') hint='保底方案仅跳过首尾弱声，保留曲中停顿。循环 '+Number(period.toFixed(2))+' 秒。'
    if (selected?.kind==='match') {
      const bars=selected.bars && selected.beatsPerBar?'估计 '+selected.beatsPerBar+' 拍 × '+selected.bars+' 小节':''
      hint=[method(selected),'循环 '+Number(period.toFixed(2))+' 秒',bars].filter(Boolean).join(' · ')+'。'
    }
    if (!tiers.hidden && !primary('strict')) hint+='暂无严选。'
    if (selected?.kind==='match') {
      const caution=warning(selected)
      if (selected.method==='breath') {
        hint=methods.breath+' · 尾奏与前奏'+overlap(selected,rate)+'。每 '+Number(period.toFixed(2))+' 秒回跳一次，保存后点亮 ∞ 生效。'
      } else if (caution) hint+=caution+'，仅供试听。'
      else if (selected.tier==='long' || selected.tier==='wide') hint+='延长可能错拍，请试听。'
      else if (selected.tier==='strict') hint+='严选也请试听确认。'
      else hint+='点选试听，留意节拍和断句。'
    }
    if (analysing)hint=usingAuto?'正在后台分析，可直接拖动 A、B 设置循环。':'已可编辑和试听，正在后台补充波形与候选接点。'
    if(track.deep && usingAuto && !analysing && auto.source!=='tag')hint='已完成深度分析。'+hint
    baseHint=hint
    updateHint()
    for (const k of ['a','b'] as const) input(k).value=time(draft[k]/rate,true)
    showFade(fresh)
    button('reset').disabled=usingAuto
    wave()
  }

  function reset() {
    previewTicket++
    onFirstReview=false
    transport.stopPreview()
    draft=auto.points
    picked=undefined
    presets.automatic()
    usingAuto=true
    display(true)
    if(timing.auto)void preview(true)
  }
  menu.onchange=()=>{
    if (menu.value==='auto') {reset();return}
    audition(menu.value==='fallback'?fallback:choices[Number(menu.value)])
  }
  function back(){if(!precision.back())close()}
  dialog.oncancel=e=>{e.preventDefault();back()}
  button('editPlay').onclick=()=>{
    onFirstReview=false
    if(!transport.playing && timing.auto)void preview(true)
    else {previewTicket++;toggle()}
  }
  button('preview').onclick=()=>preview()
  button('reset').onclick=reset
  button('save').onclick=()=>close(true)
  button('closeEdit').onclick=button('cancel').onclick=()=>close()
  const {showFade,precision}=connectEditor(
    ()=>dialog.open ? {data:track.data,selection:draft,position:transport.position}:undefined,
    (r,commit,auditionPoint)=>{
      draft=r
      if(!commit) {
        // Only paint what follows the pointer. A cancelled drag never
        // creates a preset or sends a new decode request to the transport.
        for(const key of ['a','b'] as const)input(key).value=time(r[key]/track.data.sampleRate,true)
        showFade()
        wave()
        return
      }
      usingAuto=false
      picked=undefined
      presets.edit(r)
      display()
      if(auditionPoint)void preview(true)
      else adjusted()
    },
    frame=>{
      onFirstReview=false
      previewTicket++
      if (!freeSeek) { freeSeek=true; transport.configure(undefined) }
      transport.seek(frame)
    }
  )
  new ResizeObserver(wave).observe(byId('wave'))
  return {open,close,back,reviewed,deepPending,playback,tick,isOpen:()=>dialog.open}
}
