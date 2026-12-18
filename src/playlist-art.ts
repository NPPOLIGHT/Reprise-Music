import {openDB} from 'idb'
import {action,sheet} from './dialogs.ts'
import {fillRange} from './ui.ts'
import type {Playlist} from './transfer.ts'

type Draft={image:Blob;x:number;y:number;scale:number}
const db=openDB('reprise-playlist-art',1,{upgrade(d){
  d.createObjectStore('drafts')
  d.createObjectStore('covers')
}}).catch(()=>null)

export async function playlistArt(id:string):Promise<string|undefined> {
  return (await db)?.get('covers',id).catch(()=>undefined)
}
async function write(id:string,draft?:Draft,cover?:string) {
  const d=await db
  if(!d)throw new Error('暂时无法访问本机图片存储。')
  const tx=d.transaction(['drafts','covers'],'readwrite')
  const source=tx.objectStore('drafts'),output=tx.objectStore('covers')
  await Promise.all([draft?source.put(draft,id):source.delete(id),
    cover?output.put(cover,id):output.delete(id),tx.done])
}

export function forgetArt(id?:string) {
  if(id)void write(id).catch(()=>{})
}

function square(width:number) {
  const canvas=document.createElement('canvas')
  canvas.width=canvas.height=width
  return canvas
}
// Decode only local raster formats. Save a bounded copy without the file name,
// EXIF location or access to the original camera roll.
async function prepare(file:File) {
  if(!file.size||file.size>20*1024*1024)throw new Error('请选择 20 MB 以内的图片。')
  const bytes=new Uint8Array(await file.slice(0,12).arrayBuffer())
  const signature=String.fromCharCode(...bytes)
  if(!(bytes[0]===255&&bytes[1]===216||bytes[0]===137&&signature.slice(1,4)==='PNG'||
      signature.startsWith('RIFF')&&signature.slice(8)==='WEBP'))
    throw new Error('请选择 JPG、PNG 或 WebP 图片。')
  const source=await createImageBitmap(file)
  try {
    const scale=Math.min(1,1600/Math.max(source.width,source.height))
    const canvas=square(1)
    canvas.width=Math.max(1,Math.round(source.width*scale))
    canvas.height=Math.max(1,Math.round(source.height*scale))
    const ctx=canvas.getContext('2d')!
    ctx.imageSmoothingQuality='high'
    ctx.fillStyle='#17171b'
    ctx.fillRect(0,0,canvas.width,canvas.height)
    ctx.drawImage(source,0,0,canvas.width,canvas.height)
    return await new Promise<Blob>((resolve,reject)=>canvas.toBlob(b=>b?resolve(b):reject(),'image/jpeg',.94))
  } finally {source.close()}
}

export function editCover(list:Playlist,current:HTMLImageElement,save:()=>void) {
  const {dialog,body,close}=sheet('coverEditor','编辑歌单封面')
  const preview=square(512)
  preview.tabIndex=0
  preview.setAttribute('aria-label','拖动图片或按方向键调整位置')
  const ctx=preview.getContext('2d')!
  ctx.imageSmoothingQuality='high'
  const help=document.createElement('p')
  help.setAttribute('role','status')
  const resetHelp=()=>{help.textContent='拖动图片调整位置，滑动下方滑块缩放。'}
  const picker=document.createElement('input')
  picker.type='file'
  picker.hidden=true
  picker.accept='image/jpeg,image/png,image/webp'
  const controls=document.createElement('label')
  const zoom=document.createElement('input')
  zoom.type='range';zoom.min='100';zoom.max='400';zoom.className='range'
  const amount=document.createElement('output')
  controls.append('缩放',zoom,amount)
  const buttons=document.createElement('div')
  buttons.className='buttonPair'
  const choose=action('选择图片','upload',()=>picker.click(),'pickArt')
  const reset=action('恢复默认','refresh',()=>commit(),'resetArt')
  const done=action('保存封面','save',()=>commit(draft),'saveArt')
  done.classList.add('red')
  buttons.append(choose,reset)
  body.append(preview,controls,help,picker,buttons,done)
  reset.disabled=!list.art
  let source:ImageBitmap|undefined,draft:Draft|undefined,serial=0
  const limit=(v:number,max:number)=>Math.min(max,Math.max(0,v))
  function draw() {
    if(!source||!draft)return
    const {width,height}=source
    const side=Math.min(width,height)/draft.scale
    draft.x=limit(draft.x-side/2,width-side)+side/2
    draft.y=limit(draft.y-side/2,height-side)+side/2
    ctx.drawImage(source,draft.x-side/2,draft.y-side/2,side,side,0,0,512,512)
    zoom.value=String(Math.round(draft.scale*100))
    amount.value=zoom.value+'%'
    fillRange(zoom)
  }
  async function show(load:Promise<Draft|Blob|undefined>) {
    const ticket=++serial
    done.disabled=true
    zoom.disabled=true
    try {
      const item=await load
      if(ticket!==serial||!item)return
      const image=item instanceof Blob?item:item.image
      const next=await createImageBitmap(image)
      if(ticket!==serial){next.close();return}
      source?.close()
      source=next
      draft=item instanceof Blob?{image,x:source.width/2,y:source.height/2,scale:1}:item
      draw()
      resetHelp()
    }catch(err){
      if(ticket===serial)help.textContent=err instanceof Error && /[\u4e00-\u9fff]/.test(err.message)?err.message:'图片无法读取，请换一张。'
    }finally{
      if(ticket===serial)done.disabled=zoom.disabled=!draft
    }
  }
  async function commit(next?:Draft) {
    const old=list.art
    const id=next?crypto.randomUUID():undefined
    const locked=[choose,reset,done]
    locked.forEach(b=>b.disabled=true)
    try {
      if(id)await write(id,next,preview.toDataURL('image/jpeg',.9))
      if(!dialog.open){forgetArt(id);return}
      list.art=id
      save()
      forgetArt(old)
      close()
    }catch {
      list.art=old
      forgetArt(id)
      help.textContent='无法保存，请检查本机剩余空间。'
      choose.disabled=false;reset.disabled=!old;done.disabled=!draft
    }
  }
  dialog.addEventListener('close',()=>{serial++;source?.close()})
  picker.onchange=()=>{
    const file=picker.files?.[0]
    picker.value=''
    if(file)void show(prepare(file))
  }
  zoom.oninput=()=>{if(draft){draft.scale=zoom.valueAsNumber/100;draw()}}
  let drag:{x:number;y:number;id:number}|undefined
  function move(dx:number,dy:number) {
    if(!draft||!source)return
    const ratio=Math.min(source.width,source.height)/(preview.clientWidth*draft.scale)
    draft.x-=dx*ratio;draft.y-=dy*ratio
    draw()
  }
  preview.onpointerdown=e=>{
    if(!e.isPrimary||!draft)return
    preview.setPointerCapture(e.pointerId)
    drag={x:e.clientX,y:e.clientY,id:e.pointerId}
  }
  preview.onpointermove=e=>{
    if(drag?.id!==e.pointerId)return
    move(e.clientX-drag.x,e.clientY-drag.y)
    drag.x=e.clientX;drag.y=e.clientY
  }
  preview.onlostpointercapture=()=>{drag=undefined}
  preview.onkeydown=e=>{
    const i=['ArrowLeft','ArrowUp','ArrowRight','ArrowDown'].indexOf(e.key)
    if(i<0)return
    e.preventDefault()
    move([-4,0,4,0][i],[0,-4,0,4][i])
  }
  if(current.complete&&current.naturalWidth)ctx.drawImage(current,0,0,512,512)
  else current.addEventListener('load',()=>{
    if(dialog.open&&!draft)ctx.drawImage(current,0,0,512,512)
  },{once:true})
  help.textContent='选择一张本机图片作为封面。'
  amount.value='100%';zoom.value='100';fillRange(zoom)
  const id=list.art
  void show(db.then(d=>id?d?.get('drafts',id):undefined))
}
