import {action,description,sheet} from './dialogs.ts'
import {ref} from './catalog.ts'
import {sweep} from './sweep.ts'
import type {Entry} from './loader.ts'
import type {Playlists} from './playlists.ts'
import {message} from './ui.ts'

export function pickSongs(manager:Playlists,library:Entry[]) {
  const list=manager.shown
  if(!list)return
  const existing=new Set(list.ids)
  const pool=new Map(library.filter(e=>!e.missing&&!existing.has(ref(e))).map(e=>[ref(e),e]))
  const {dialog,body,close}=sheet('pickSongs','添加到「'+list.name+'」')
  const chosen=new Set<string>()
  const query=document.createElement('input')
  query.type='search';query.id='poolQuery';query.placeholder='搜索曲库中的歌曲、歌手或专辑'
  query.setAttribute('aria-label',query.placeholder)
  const rows=document.createElement('div')
  rows.id='songPool'
  const footer=document.createElement('div')
  footer.className='toolsFoot'
  const mark=action('全选','select',()=>{
    const all=visible.every(k=>chosen.has(k))
    change(new Set(visible),!all)
  },'poolAll')
  const done=action('添加','plus',()=>{
    if(!chosen.size || manager.shown!==list)return
    const original=list.ids
    const next=[...new Set([...original,...chosen])]
    if(next.length>50000)throw new Error('歌单最多保存 50000 首歌曲。')
    list.ids=next
    try {manager.save()}catch {list.ids=original;throw new Error('无法保存歌单，请检查存储空间。')}
    close();message('已加入 '+(next.length-original.length)+' 首歌曲。')
  },'poolAdd')
  done.classList.add('red')
  footer.append(mark,done)
  const hint=description(body,'已在歌单的歌曲自动略过。长按后可上下滑动多选。')
  hint.className='fine'
  body.append(query,rows,footer)
  let visible:string[]=[]
  const boxes=new Map<string,HTMLInputElement>()
  function refresh() {
    mark.disabled=!visible.length
    const full=visible.length>0 && visible.every(id=>chosen.has(id))
    mark.lastChild!.textContent=full?'取消全选':'全选'
    mark.setAttribute('aria-label',mark.title=full?'取消全选':'全选')
    done.disabled=!chosen.size
    done.lastChild!.textContent='添加 · '+chosen.size
    done.setAttribute('aria-label',done.title='添加 '+chosen.size+' 首歌曲')
  }
  function change(ids:Set<string>,on:boolean) {
    for(const id of ids){
      if(on)chosen.add(id);else chosen.delete(id)
      const box=boxes.get(id)
      if(box)box.checked=on
    }
    refresh()
  }
  const stop=sweep(rows,'label',()=>visible,row=>row.dataset.id,id=>chosen.has(id),change)
  dialog.addEventListener('close',stop,{once:true})
  function render() {
    stop()
    const q=query.value.trim().toLowerCase()
    const fragment=document.createDocumentFragment()
    boxes.clear();visible=[]
    for(const [id,e] of pool) {
      if(q && ![e.name,e.album,e.artist,e.filename].join(' ').toLowerCase().includes(q))continue
      const row=document.createElement('label')
      row.dataset.id=id
      const box=document.createElement('input')
      box.type='checkbox';box.checked=chosen.has(id)
      box.onchange=()=>change(new Set([id]),box.checked)
      const info=document.createElement('span'),name=document.createElement('strong'),credit=document.createElement('small')
      name.textContent=e.name
      credit.textContent=[e.artist,e.album].filter(Boolean).join(' · ')||'未知歌手'
      info.append(name,credit);row.append(box,info)
      visible.push(id);boxes.set(id,box);fragment.append(row)
    }
    rows.replaceChildren(fragment);rows.scrollTop=0
    if(!visible.length)description(rows,!library.length?'先在本地音乐中添加或扫描歌曲。':q?'没有匹配的歌曲。':'没有更多可添加的本地歌曲。')
    refresh()
  }
  query.oninput=render
  render()
}
