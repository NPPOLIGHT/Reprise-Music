import {createElement, Maximize2} from 'lucide'
import {android,sendHost} from './native.ts'
import {byId,button,icon} from './ui.ts'

// One draft, one set of controls. Changing the layout must never convert,
// copy, apply or save the user's selection.
export function preciseEditor(cancelDrag:()=>void,resetNearby:()=>void) {
  const dialog=byId<HTMLDialogElement>('custom')
  const toggle=document.createElement('button')
  toggle.type='button'
  toggle.id='precision'
  const steps=document.createElement('div')
  steps.id='precisionSteps'
  steps.setAttribute('role','group')
  steps.setAttribute('aria-label','起点与终点微调步长')
  steps.append('步长')
  for(const value of [1,10,100]) {
    const b=document.createElement('button')
    b.type='button'
    b.dataset.ms=String(value)
    b.textContent=value+' ms'
    b.setAttribute('aria-label',value+' 毫秒')
    b.onclick=()=>select(value)
    steps.append(b)
  }
  button('closeEdit').after(toggle,steps)
  const expand=createElement(Maximize2,{'aria-hidden':'true'})
  const backIcon=icon('return')
  let step=10,active=false,scrollTop=0
  function select(ms:number) {
    step=ms
    for(const b of steps.querySelectorAll('button'))
      b.setAttribute('aria-pressed',String(b.dataset.ms===String(ms)))
    for(const b of dialog.querySelectorAll<HTMLButtonElement>('[data-step]')) {
      const key=b.dataset.step!
      const name=(key[0]==='a'?'起点':'终点')+(key[1]==='-'?'提前':'推后')
      b.setAttribute('aria-label',name+' '+ms+' 毫秒')
    }
  }
  function layout(on:boolean) {
    resetNearby()
    active=on
    dialog.classList.toggle('precision',on)
    toggle.replaceChildren(on?backIcon:expand,on?'返回编辑':android?'横屏精调':'精细调节')
    toggle.title=on?'返回自定义循环，保留本次修改':'展开波形，精确调整起点与终点'
    toggle.setAttribute('aria-expanded',String(on))
    select(10)
  }
  function close() {
    cancelDrag()
    if(!active)return
    layout(false)
    if(android)sendHost('window:precision:off')
    dialog.scrollTop=scrollTop
  }
  function back() {
    if(!active)return false
    close()
    toggle.focus({preventScroll:true})
    return true
  }
  toggle.onclick=()=>{
    if(back())return
    cancelDrag()
    scrollTop=dialog.scrollTop
    layout(true)
    dialog.scrollTop=0
    if(android)sendHost('window:precision:on')
  }
  // WebView can leave the focused time field below the resized frame
  // when the landscape keyboard occupies most of the window.
  window.addEventListener('resize',()=>{
    const field=document.activeElement
    if(active && field?.matches('#a,#b'))field.scrollIntoView({block:'nearest'})
  })
  dialog.addEventListener('close',()=>{ if(!dialog.open)close() })
  return {open:()=>{close();layout(false)},close,back,step:()=>step}
}
