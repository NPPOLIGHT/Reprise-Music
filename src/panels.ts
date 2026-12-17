import {createElement, Timer, ChartColumn, Settings2, X} from 'lucide'

export function panel(id:'timer'|'stats'|'audio', label:string, template:string) {
  const trigger=document.createElement('button')
  trigger.id=id
  trigger.type='button'
  trigger.className=id==='timer'?'icon panelButton sleepTrigger':'icon panelButton'
  trigger.title=label
  trigger.setAttribute('aria-label',label)
  trigger.append(createElement({timer:Timer,stats:ChartColumn,audio:Settings2}[id],{'aria-hidden':'true'}))
  if (id==='timer') document.querySelector('#customize')!.after(trigger)
  else document.querySelector('.quick #open')!.before(trigger)
  const box=document.createElement('dialog')
  box.id=id+'Panel'
  box.className='toolbox'
  box.setAttribute('aria-labelledby',id+'Title')
  const head=document.createElement('div')
  head.className='dialogTitle'
  const title=document.createElement('h2')
  title.id=id+'Title'
  title.textContent=label
  const close=document.createElement('button')
  close.className='icon'
  close.setAttribute('aria-label','关闭'+label)
  close.append(createElement(X,{'aria-hidden':'true'}))
  head.append(title,close)
  const body=document.createElement('div')
  body.className='panelBody'
  // All panel templates are static local strings. Track tags only use textContent.
  body.innerHTML=template
  box.append(head,body)
  document.body.append(box)
  close.onclick=()=>box.close()
  trigger.onclick=()=>box.showModal()
  box.addEventListener('click',e=>{
    if (e.target!==box) return
    const r=box.getBoundingClientRect()
    if (e.clientX<r.left || e.clientX>r.right || e.clientY<r.top || e.clientY>r.bottom) box.close()
  })
  return {box,trigger,body}
}
