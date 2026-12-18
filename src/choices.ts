import {autoUpdate, computePosition, flip, offset, shift, size} from '@floating-ui/dom'
import {icon} from './ui.ts'

// The actual select remains the single source of truth for forms, keyboard
// focus, persistence, programmatic updates and accessibility.
const modeIcons:Record<string,Parameters<typeof icon>[0]>={
  list:'nextList',shuffle:'shuffle',whole:'repeat',once:'end'
}
const nativeOnly=()=>!('showPopover' in HTMLElement.prototype) || matchMedia('(forced-colors: active)').matches
function field(e:Event) {
  const target=e.target
  return target instanceof HTMLSelectElement && !target.multiple && !target.disabled &&
    target.size<=1 && target.options.length>0 && !nativeOnly()?target:null
}
type Panel={
  source:HTMLSelectElement;box:HTMLDivElement;stop:()=>void;
  key:(event:KeyboardEvent)=>void
}
let opened:Panel|undefined
export function dismissChoices() {
  const current=opened
  if (!current)return false
  opened=undefined
  const {source,box}=current
  current.stop()
  if(box.matches(':popover-open'))box.hidePopover()
  box.remove()
  source.setAttribute('aria-expanded','false')
  source.removeAttribute('aria-activedescendant')
  source.removeAttribute('aria-controls')
  return true
}

function openChoices(source:HTMLSelectElement) {
  dismissChoices()
  const box=document.createElement('div')
  box.id='choicePopup';box.popover='manual'
  box.setAttribute('role','listbox')
  const label=source.getAttribute('aria-label')||source.labels?.[0]?.firstChild?.textContent?.trim()||'选择'
  box.setAttribute('aria-label',label)
  const mode=source.id==='mode'
  const theme=['theme','dayTheme','nightTheme'].includes(source.id)
  const options=Array.from(source.options)
  const enabled=options.map((o,i)=>o.matches(':disabled')||o.hidden?-1:i).filter(i=>i>=0)
  if (!enabled.length)return
  if (mode) {
    box.classList.add('playModes')
    const title=document.createElement('div')
    title.className='choicesTitle'
    title.textContent=source.dataset.override?'选择后退出无限循环':'播放模式'
    title.setAttribute('aria-hidden','true')
    box.append(title)
  }
  const selected=source.selectedIndex
  let cursor=enabled.includes(selected)?selected:enabled[0]
  const rows=options.map((opt,index)=>{
    const row=document.createElement('div')
    row.id='choiceRow'+index
    row.dataset.value=opt.value
    row.setAttribute('role','option')
    row.setAttribute('aria-selected',String(index===selected))
    row.setAttribute('aria-disabled',String(opt.matches(':disabled')))
    row.hidden=opt.hidden
    if (mode && modeIcons[opt.value])row.append(icon(modeIcons[opt.value]))
    if (theme) {
      const dot=document.createElement('span')
      dot.className='choiceSwatch'
      dot.setAttribute('aria-hidden','true')
      row.append(dot)
    }
    const text=document.createElement('span')
    text.className='optionText';text.textContent=opt.label
    const check=icon('check')
    check.classList.add('optionCheck')
    row.append(text,check)
    row.onpointermove=evt=>{if(evt.pointerType!=='touch')activate(index)}
    row.onclick=evt=>{evt.stopPropagation();if(activate(index))pick()}
    box.append(row)
    return row
  })
  function activate(index:number,scroll=false) {
    if(!enabled.includes(index))return false
    rows[cursor]?.classList.remove('cursor')
    cursor=index
    const row=rows[index]
    row.classList.add('cursor')
    source.setAttribute('aria-activedescendant',row.id)
    if(scroll)row.scrollIntoView({block:'nearest',inline:'nearest'})
    return true
  }
  function pick(){
    const option=options[cursor]
    dismissChoices()
    if (!source.isConnected || source.disabled || !option || option.matches(':disabled') ||
      source.options[cursor]!==option || (source.selectedIndex===cursor && !source.dataset.override))return
    source.selectedIndex=cursor
    source.dispatchEvent(new Event('input',{bubbles:true}))
    source.dispatchEvent(new Event('change',{bubbles:true}))
  }
  let query='',stamp=0
  function key(event:KeyboardEvent) {
    const index=enabled.indexOf(cursor)
    switch(event.key){
      case 'Escape':case 'F4':dismissChoices();break
      case 'ArrowDown':activate(enabled[(index+1)%enabled.length],true);break
      case 'ArrowUp':activate(enabled[(index+enabled.length-1)%enabled.length],true);break
      case 'Home':activate(enabled[0],true);break
      case 'End':activate(enabled[enabled.length-1],true);break
      case 'PageDown':activate(enabled[Math.min(enabled.length-1,index+5)],true);break
      case 'PageUp':activate(enabled[Math.max(0,index-5)],true);break
      case 'Enter':case ' ':pick();break
      case 'Tab':dismissChoices();return
      default:
        if(event.key.length!==1 || event.metaKey || event.ctrlKey)return
        if(event.timeStamp-stamp>750)query=''
        stamp=event.timeStamp
        query+=event.key.toLocaleLowerCase()
        const match=enabled.find(i=>options[i].label.toLocaleLowerCase().startsWith(query))
        if(match!==undefined)activate(match,true)
    }
    event.preventDefault()
    event.stopImmediatePropagation()
  }
  const anchor=source.closest<HTMLElement>('.picker')??source
  const host=source.closest('dialog')??document.body
  source.focus({preventScroll:true})
  box.onmousedown=e=>e.preventDefault()
  box.onpointerdown=e=>e.stopPropagation()
  box.onclick=e=>e.stopPropagation()
  host.append(box)
  box.style.minWidth=Math.min(innerWidth-24,Math.max(mode?198:164,anchor.getBoundingClientRect().width))+'px'
  box.showPopover()
  source.setAttribute('aria-controls',box.id)
  source.setAttribute('aria-expanded','true')
  activate(cursor)
  let first=true
  async function place() {
    if(opened?.box!==box)return
    if (!source.isConnected || !anchor.getClientRects().length || source.disabled) {
      dismissChoices();return
    }
    const result=await computePosition(anchor,box,{
      strategy:'fixed',placement:mode?'top':'bottom-end',
      middleware:[offset(10),flip({padding:10}),shift({padding:10}),size({
        padding:10,
        apply({availableHeight,elements}) {
          elements.floating.style.maxHeight=Math.max(0,Math.min(385,availableHeight))+'px'
        }
      })]
    })
    if(opened?.box!==box)return
    box.style.left=Math.round(result.x)+'px'
    box.style.top=Math.round(result.y)+'px'
    box.dataset.side=result.placement.split('-')[0]
    if(first) {
      first=false;box.classList.add('placed')
      activate(cursor,true)
    }
  }
  const panel:Panel={source,box,key,stop:()=>{}}
  opened=panel
  const observer=new MutationObserver(()=>{if(opened===panel)dismissChoices()})
  observer.observe(source,{childList:true,subtree:true,attributes:true,attributeFilter:['disabled']})
  const dispose=autoUpdate(anchor,box,()=>void place())
  panel.stop=()=>{observer.disconnect();dispose()}
  return panel
}

// Cancel the select's built-in platform popup, but leave native form methods
// intact. One delegated listener also covers freshly created dialog controls.
document.addEventListener('pointerdown',e=>{
  if(opened && !opened.box.contains(e.target as Node) && e.target!==opened.source)dismissChoices()
  const select=field(e)
  if (select && e.button===0) {e.preventDefault();select.focus({preventScroll:true})}
},true)
document.addEventListener('mousedown',e=>{if(field(e) && e.button===0)e.preventDefault()},true)
document.addEventListener('click',e=>{
  const select=field(e)
  if(!select)return
  e.preventDefault()
  if(opened?.source===select)dismissChoices()
  else openChoices(select)
},true)
document.addEventListener('keydown',e=>{
  if(opened){opened.key(e);return}
  const select=field(e)
  if(!select || !['ArrowDown','ArrowUp',' ','Enter','F4'].includes(e.key))return
  e.preventDefault();e.stopImmediatePropagation()
  const panel=openChoices(select)
  if(!e.altKey && (e.key==='ArrowDown'||e.key==='ArrowUp'))panel?.key(e)
},true)
document.addEventListener('focusin',e=>{
  if(opened && opened.source!==e.target && !opened.box.contains(e.target as Node))dismissChoices()
},true)
document.addEventListener('close',e=>{
  if(opened && (e.target as Element).contains(opened.source))dismissChoices()
},true)
window.addEventListener('blur',dismissChoices)
document.addEventListener('visibilitychange',()=>{if(document.hidden)dismissChoices()})
