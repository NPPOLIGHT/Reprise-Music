import {byId,button,input,fillRange,icon} from './ui.ts'
import {sheet,action,confirmAction} from './dialogs.ts'
import {android,windows,sendHost} from './native.ts'
import {bands,detailedCurve} from './equalizer.ts'
import {equalizerControls} from './equalizer-ui.ts'
import {builtIn,systemOutput,type profiles} from './output-profiles.ts'

type Outputs={
  prefs:ReturnType<typeof profiles>
  current:()=>string
  setVolume:(n:number)=>void
  normalized:()=>boolean
  normalizationStatus:()=>string
  setNormalize:(on:boolean)=>void
  edit:(id:string)=>void
  enumerate:()=>Promise<void>
  unregister:()=>void
}
export function outputMenu(o:Outputs) {
  const {prefs,current}=o
  const {dialog,body}=sheet('effects','音效与输出')
  const title=byId('effectsHeading')
  const up=document.createElement('button')
  up.id='backOutputs'
  up.className='icon'
  up.setAttribute('aria-label','返回设备列表')
  up.append(icon('return'))
  let editing:string|undefined,listTop=0
  const name=(id:string)=>prefs.names.get(id)||id||systemOutput

  function list() {
    const root=byId('outputsList')
    const active=current()
    const ids=new Set([active,...(android?[builtIn]:[]),...prefs.names.keys()])
    root.replaceChildren()
    for(const id of ids) {
      const row=document.createElement('button')
      row.dataset.current=String(id===active)
      row.className='outputRow'
      const summary=document.createElement('span')
      const label=document.createElement('strong')
      const sub=document.createElement('small')
      const s=prefs.get(id)
      label.textContent=name(id)
      sub.textContent=s.eq.some(v=>v!==0)?'手动均衡器 · 已调整':'手动均衡器 · 平直'
      summary.append(label,sub)
      row.append(icon(id===builtIn?'volume':prefs.headphones(id)?'phones':'now'),summary)
      if(id===active) {
        const badge=document.createElement('span')
        badge.className='outputBadge'
        badge.textContent='使用中'
        row.append(badge)
      }
      row.append(icon('down'))
      row.onclick=()=>{listTop=body.scrollTop;open(id)}
      root.append(row)
    }
  }
  function rootView() {
    const last=editing
    editing=undefined
    dialog.dataset.audioPage='outputs'
    up.remove()
    title.textContent='音效与输出'
    body.innerHTML=`<div class="formLine"><label for="level">余韵音量</label><output id="loudness"></output></div>
      <input type="range" id="level" class="range" min="0" max="100">
      <section id="normalizeChoice">
        <label class="check">音量均衡<input type="checkbox" id="normalize" aria-describedby="normalizeHint normalizationStatus"></label>
        <p id="normalizeHint" class="fine outputTip">只调低明显偏响的歌，让它接近平时听歌的音量。整首歌保留原有强弱变化。</p>
        <p id="normalizationStatus" class="fine outputTip" role="status"></p>
      </section>
      <div class="formLine outputHeader"><h3>播放设备</h3></div>
      <div id="outputsList"></div>
      <p class="fine outputTip">点按设备调整均衡器或移除闲置设备。音量和音量均衡对所有设备生效。</p>
      <div id="routeControls"><label class="formLine">切换输出<select id="outputDevice" aria-label="切换输出"></select></label></div>`
    input('level').oninput=()=>o.setVolume(input('level').valueAsNumber)
    input('normalize').onchange=()=>o.setNormalize(input('normalize').checked)
    byId('routeControls').hidden=true
    if(android||windows) {
      const choose=action('切换输出','headphones',()=>sendHost('output'),'outputSettings')
      body.querySelector('.outputHeader')!.append(choose)
    }
    sync()
    body.scrollTop=listTop
    if(last!==undefined) {
      const row=[...body.querySelectorAll<HTMLButtonElement>('.outputRow')].find(b=>b.querySelector('strong')?.textContent===name(last))
      row?.focus({preventScroll:true})
    }
    if(!android)void o.enumerate()
  }
  function open(id:string) {
    editing=id
    dialog.dataset.audioPage='device'
    title.before(up)
    title.textContent=name(id)
    body.innerHTML=`<p id="deviceState" class="fine" role="status"></p>
      <div class="formLine"><h3>十段均衡器</h3><button id="flat">恢复平直</button></div>
      <div class="eqFields"></div>`
    equalizerControls(body.querySelector('.eqFields')!,bands,(index,value)=>{
      const s=prefs.get(id),eq=detailedCurve(s.eq)
      if(eq[index]===value)return
      eq[index]=value
      s.eq=eq
      o.edit(id)
    })
    const forget=action('移除此设备','trash',()=>{
      if(id===current())return
      confirmAction('移除设备','移除「'+name(id)+'」和它在余韵的均衡器设置？系统配对会保留，再次使用时会重新添加。',()=>{
        if(!dialog.open || id===current() || editing!==id)return
        if(prefs.forget(id)) {
          rootView()
          input('normalize').focus({preventScroll:true})
        }
      })
    },'forgetOutput')
    forget.classList.add('warning')
    body.append(forget)
    button('flat').onclick=()=>{
      prefs.get(id).eq=bands.map(()=>0)
      o.edit(id)
    }
    sync()
    body.scrollTop=0
    up.focus({preventScroll:true})
  }
  function sync(relist=true) {
    if(!dialog.open)return
    if(editing===undefined) {
      const slider=input('level')
      slider.value=input('volume').value
      const text=slider.value+'%'
      slider.setAttribute('aria-valuetext',text)
      byId('loudness').textContent=text
      fillRange(slider)
      input('normalize').checked=o.normalized()
      const status=byId('normalizationStatus')
      const description=o.normalizationStatus()
      if(status.textContent!==description)status.textContent=description
      if(relist)list()
      return
    }
    const s=prefs.get(editing),active=editing===current()
    button('forgetOutput').hidden=active || !editing || editing===builtIn || editing===systemOutput
    const state=byId('deviceState')
    state.textContent=active?'使用中 · 更改自动保存':'未在使用 · 更改仅保存到此设备'
    state.dataset.current=String(active)
    for(const [idx,v] of detailedCurve(s.eq).entries()){
      const slider=input('eq'+idx)
      slider.value=String(v)
      slider.setAttribute('aria-valuetext',v+' dB')
      fillRange(slider)
      byId('value'+idx).textContent=(v>0?'+':'')+v
    }
  }
  function back() {
    if(editing===undefined||!dialog.open)return false
    rootView()
    return true
  }
  up.onclick=back
  dialog.addEventListener('cancel',e=>{if(back())e.preventDefault()})
  dialog.addEventListener('close',o.unregister,{once:true})
  rootView()
  return {sync,back}
}
