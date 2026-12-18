import {readLists,LISTS,parseM3u,m3uText,preview,commitBundle,readBundle,exportBundle,type Strategy,type Playlist} from './transfer.ts'
import {exportText,readTextFile} from './native.ts'
import {action,description,sheet,promptText,confirmAction} from './dialogs.ts'
import {forgetArt} from './playlist-art.ts'
import {byId,input,select,message,time} from './ui.ts'
import type {Profile} from './profiles.ts'
import type {Entry} from './loader.ts'
import {externalOnly,ref} from './catalog.ts'

function showConflicts(delta:ReturnType<typeof preview>,entries:Entry[]) {
  const decisions=new Map<string,Strategy>()
  const list=byId('conflicts')
  const titles=new Map(entries.map(e=>[ref(e),e.name]))
  const info=(p:Profile)=>{
    const lines=p.presets.map(({name,selection:s,rate})=>
      (p.selected===name?'✓ ':'')+name+'　'+time(s.a/rate,true)+' → '+time(s.b/rate,true)+
        ' · '+(s.limit?'回跳 '+s.limit+' 次':'无限')+' · 淡化 '+Math.round(s.fade*1000/rate)+' ms')
    if(!p.selected)lines.unshift('自动选点')
    if(p.shift)lines.push('歌词偏移 '+p.shift+' ms')
    return lines.join('\n')
  }
  const tracks=(p:Playlist)=>p.ids.length+' 首　'+p.ids.slice(0,10).map(id=>
    titles.get(id)??'离线 · '+id.slice(-8)).join('、')+(p.ids.length>10?'…':'')
  for (const c of delta.conflicts) {
    const row=document.createElement('details')
    const title=document.createElement('summary')
    title.textContent=c.title
    row.append(title)
    const here=c.kind==='song'?info(c.here):tracks(c.here)
    const incoming=c.kind==='song'?info(c.incoming):tracks(c.incoming)
    description(row,'本机　'+here)
    description(row,'导入　'+incoming)
    const choice=document.createElement('select')
    choice.setAttribute('aria-label',c.title+'的冲突处理')
    choice.append(new Option('跟随统一选择',''),new Option('保留本机','keep'),
      new Option('合并并保留两版','merge'),new Option('采用导入版本','replace'))
    choice.onchange=()=>{
      if(choice.value)decisions.set(c.key,choice.value as Strategy)
      else decisions.delete(c.key)
      title.textContent=c.title+(choice.value?' · '+choice.selectedOptions[0].textContent:'')
    }
    row.append(choice)
    list.append(row)
  }
  list.hidden=!delta.conflicts.length
  select('strategy').parentElement!.hidden=list.hidden
  byId('conflictHelp').hidden=list.hidden
  return decisions
}

export class Playlists {
  values=readLists()
  selected=''
  get shown() { return this.values.find(p=>p.name===this.selected) }
  private all:()=>Entry[]
  private changed:(transfer:boolean)=>void
  private liked:()=>string[]
  private display:()=>void
  constructor(all:()=>Entry[],changed:(transfer:boolean)=>void,liked:()=>string[],display:()=>void) {
    this.all=all;this.changed=changed;this.liked=liked;this.display=display
  }
  save() {
    localStorage.setItem(LISTS,JSON.stringify(this.values))
    this.changed(false)
  }
  create(ids:string[]=[],name='') {
    promptText('新建歌单',name,n=>{
      if(this.values.some(p=>p.name===n)) throw new Error('已有同名歌单。')
      this.values.push({name:n,ids:[...new Set(ids)]})
      this.selected=n;this.save();this.display()
    })
  }
  add(tracks:Entry[]) {
    const ids=tracks.map(ref)
    if(!this.values.length) {this.create(ids);return}
    const {body,close}=sheet('choosePlaylist','加入歌单')
    for(const list of this.values){
      body.append(action(list.name,'next',()=>{
        const original=list.ids.length
        list.ids=[...new Set([...list.ids,...ids])]
        this.save();close();message('新增 '+(list.ids.length-original)+' 首，重复项已略过。')
      }))
    }
    body.append(action('新建歌单','plus',()=>{close();this.create(ids)}))
  }
  remove(ids:string[]) {
    if(!this.shown) return
    this.shown.ids=this.shown.ids.filter(id=>!ids.includes(id));this.save()
  }
  order(ids:string[]) {
    if(!this.shown)return
    // Preserve references whose storage is currently offline.
    const visible=new Set(ids)
    let cursor=0
    this.shown.ids=this.shown.ids.map(id=>visible.has(id)?ids[cursor++]:id)
    this.save()
  }
  open(p:Playlist) {
    this.selected=p.name
    this.display()
  }
  choose() {
    const {body,close}=sheet('manageLists','我的歌单')
    const map=new Map(this.all().map(e=>[ref(e),e]))
    const bar=document.createElement('div')
    bar.className='buttonPair'
    bar.append(action('新建','plus',()=>{close();this.create()},'newList'),
      action('导入 M3U8','upload',()=>{close();this.readM3u()},'readM3u'))
    body.append(bar)
    if(!this.values.length) description(body,'从歌曲旁的更多菜单添加歌曲，也可以在曲库中批量选择。')
    for(const p of this.values){
      const row=document.createElement('div')
      row.className='listCard'
      const available=p.ids.filter(k=>map.get(k)&&!map.get(k)?.missing).length
      const external=p.ids.filter(k=>{const e=map.get(k);return e&&!e.missing&&externalOnly(e)}).length
      const btn=document.createElement('button')
      btn.type='button';btn.className='playlistName'
      const title=document.createElement('strong'),count=document.createElement('small')
      title.textContent=p.name
      count.textContent=p.ids.length+' 首'+(available!==p.ids.length?' · '+(p.ids.length-available)+' 首离线':'')+
        (external?' · '+external+' 首格式不支持':'')
      btn.append(title,count)
      btn.onclick=()=>{close();this.open(p)}
      row.append(btn,action('重命名','edit',()=>this.rename(p,close),'',true),
        action('导出 M3U8','download',()=>this.writeM3u(p),'',true),
        action('删除歌单','trash',()=>confirmAction('删除歌单','只移除「'+p.name+'」，保留全部歌曲文件。',()=>{
          this.values=this.values.filter(x=>x!==p)
          this.save();forgetArt(p.art);close();this.choose()
        }),'',true))
      body.append(row)
    }
  }
  private rename(p:Playlist,close:()=>void) {
    promptText('重命名歌单',p.name,newName=>{
      if(this.values.some(item=>item!==p && item.name===newName)) throw new Error('已有同名歌单。')
      if (this.selected===p.name) this.selected=newName
      p.name=newName;this.save();close()
    })
  }
  writeM3u(p:Playlist) {
    const songs=new Map(this.all().map(e=>[ref(e),e]))
    const entries=p.ids.map(id=>songs.get(id)).filter((e):e is Entry=>!!e)
    this.exportVisible(p.name,entries)
  }
  exportVisible(name:string,entries:Entry[]) {
    const clean=name.replace(/[\\/:*?"<>|\u0000-\u001f]/g,'_')
    exportText(clean+'.m3u8',m3uText(entries))
  }
  readM3u() {
    readTextFile('.m3u,.m3u8','导入 M3U8',(text,file)=>{
      const {ids,skipped}=parseM3u(text,this.all())
      const {body,close}=sheet('matchM3u','导入本地歌单')
      description(body,'匹配 '+ids.length+' 首，略过 '+skipped.length+' 行。只导入曲库中已授权的歌曲，不访问外部地址。')
      for(const path of skipped.slice(0,5)) description(body,path.slice(0,180))
      if(ids.length) body.append(action('创建歌单','plus',()=>{
        close();this.create(ids,file.name.replace(/\.m3u8?$/i,''))
      },'makeImported'))
    })
  }
  transfer() {
    const {body,close}=sheet('transfer','本地迁移')
    description(body,'先在新设备添加音乐文件夹，再导入设置。按文件内容匹配，目录和文件名可以不同。')
    description(body,'包含歌曲摘要、命名循环、歌词偏移、喜欢、歌单和外观音效偏好。自定义封面、音频、歌词原文、本机路径和收听历史仅留在本机。')
    body.append(action('导出本机设置','download',()=>{
      const b=exportBundle(this.values,this.liked())
      exportText('Reprise-'+new Date().toISOString().slice(0,10)+'.json',JSON.stringify(b,null,2))
    },'exportBundle'),action('导入并预览','upload',()=>{
      readTextFile('.json','选择余韵配置',text=>{
        const b=readBundle(text)
        const delta=preview(b,this.all(),this.values)
        close()
        const panel=sheet('importPreview','导入预览',`
          <p id="matchCount"></p>
          <p class="fine" id="conflictHelp">展开可逐项查看和选择。合并会保留本机当前方案和已有歌词偏移，歌单按本机顺序追加新歌。采用导入版本会替换冲突项。</p>
          <div id="conflicts"></div>
          <label class="formLine">统一选择<select id="strategy">
            <option value="keep">保留本机</option>
            <option value="merge">合并并保留两版</option>
            <option value="replace">采用导入版本</option>
          </select></label>
          <label class="check"><input id="useSettings" type="checkbox">同时采用外观与音效设置</label>
          <p class="fine">未匹配的方案将按摘要保留，补齐文件后生效。喜欢取并集。导入不会修改音乐文件。</p>`)
        byId('matchCount').textContent='匹配 '+delta.matches+' 首 · 待重连 '+delta.unmatched+' 首 · 冲突 '+delta.conflicts.length+' 项'
        const decisions=showConflicts(delta,this.all())
        const footer=document.createElement('div')
        footer.className='toolsFoot'
        footer.append(action('取消','more',panel.close,'cancelTransfer'),action('确认导入','save',()=>{
          commitBundle(b,select('strategy').value as Strategy,input('useSettings').checked,this.liked(),decisions)
          this.values=readLists()
          panel.close();this.changed(true)
          message('导入完成，已按歌曲内容匹配。')
        },'applyTransfer'))
        panel.body.append(footer)
      })
    },'importBundle'))
  }
}
