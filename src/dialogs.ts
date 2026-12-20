import {createElement,Ellipsis,ArrowUp,ArrowDown,GripVertical,ListPlus,Plus,ChevronRight,Trash2,Pencil,CheckSquare,Settings2,FileMusic,RefreshCw,FolderPlus,Disc3 as Note,Headphones,AudioLines,ArrowRightLeft,Save,Download,Upload,SlidersHorizontal} from 'lucide'
import {markSheet,removeSheet} from './bottom-sheets.ts'
import {icon,message} from './ui.ts'

const glyphs={more:Ellipsis,up:ArrowUp,down:ArrowDown,grip:GripVertical,next:ListPlus,plus:Plus,
  forward:ChevronRight,trash:Trash2,edit:Pencil,select:CheckSquare,settings:Settings2,add:FileMusic,
  refresh:RefreshCw,folder:FolderPlus,lyrics:Note,headphones:Headphones,eq:AudioLines,
  transfer:ArrowRightLeft,save:Save,download:Download,upload:Upload,controls:SlidersHorizontal}
export type Glyph=keyof typeof glyphs
export function action(label:string,glyph:Glyph,fn:()=>unknown,id='',small=false) {
  const b=document.createElement('button')
  b.type='button'
  if(id)b.id=id
  b.title=label
  b.setAttribute('aria-label',label)
  b.className=small?'icon':'button'
  b.append(createElement(glyphs[glyph],{'aria-hidden':'true'}))
  if(!small) b.append(label)
  b.onclick=e=>{e.stopPropagation();try {Promise.resolve(fn()).catch(error=>message(error.message))}catch(err){message((err as Error).message)}}
  return b
}

export function sheet(id:string,title:string,content='') {
  // A quick reopen must never leave stale input IDs in front of this sheet.
  const previous=document.getElementById(id)
  if(previous instanceof HTMLDialogElement && !previous.open && previous.classList.contains('utility'))previous.remove()
  const dialog=document.createElement('dialog')
  dialog.id=id;dialog.className='toolbox utility'
  const head=document.createElement('div')
  head.className='dialogTitle'
  const h=document.createElement('h2')
  h.id=id+'Heading';h.textContent=title
  dialog.setAttribute('aria-labelledby',h.id)
  const dismiss=document.createElement('button')
  dismiss.className='icon';dismiss.append(icon('close'));dismiss.setAttribute('aria-label','关闭'+title)
  dismiss.onclick=()=>dialog.close()
  head.append(h,dismiss)
  const body=document.createElement('div')
  body.className='panelBody'
  body.innerHTML=content // Only local template literals. User text uses textContent.
  dialog.append(head,body)
  markSheet(dialog)
  document.body.append(dialog)
  dialog.onclose=()=>removeSheet(dialog)
  dialog.onclick=e=>{
    const r=dialog.getBoundingClientRect()
    if(e.target===dialog && (e.clientX<r.left || e.clientX>r.right || e.clientY<r.top || e.clientY>r.bottom))
      dialog.close()
  }
  dialog.showModal()
  const close=()=>dialog.close()
  return {dialog,body,close}
}
export function description(parent:HTMLElement,text:string) {
  const p=document.createElement('p')
  p.textContent=text;parent.append(p)
  return p
}
export function promptText(title:string,value:string,submit:(name:string)=>void) {
  const {body,close}=sheet('enterText',title)
  const edit=document.createElement('input')
  edit.type='text';edit.maxLength=64;edit.placeholder='输入歌单名称';edit.value=value
  const done=action('保存','save',()=>{
    const name=edit.value.trim()
    if(!name) throw new Error('请输入名称。')
    submit(name);close()
  },'confirmName')
  done.classList.add('red')
  edit.onkeydown=e=>{if(e.key==='Enter'&&!e.isComposing)done.click()}
  body.append(edit,done);edit.focus();edit.select()
}
export function confirmAction(title:string,note:string,proceed:()=>void) {
  const {body,close}=sheet('confirmAction',title)
  description(body,note)
  const confirm=action('确认'+title,'trash',()=>{proceed();close()},'confirmActionButton')
  confirm.classList.add('warning')
  const cancel=document.createElement('button')
  cancel.textContent='取消'
  cancel.className='button';cancel.onclick=close
  body.append(confirm,cancel)
  cancel.focus()
}
