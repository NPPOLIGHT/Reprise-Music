import {action,sheet} from './dialogs.ts'
import {sweep} from './sweep.ts'
import {onHost,sendHost,type Registered} from './native.ts'
import {byId,input,message,select,time} from './ui.ts'

type Song={id:string;title:string;artist:string;album:string;filename:string;seconds:number;source:string;folder:string}
type Batch={items?:Song[];reset?:boolean;done?:boolean;error?:string}
type Options={
  ready:()=>boolean
  duplicate:(name:string)=>boolean
  folder:()=>void
  files:()=>void
  add:(read:()=>Promise<Registered[]>,name:string,progress:(done:number,total:number)=>void,
    visible:()=>boolean)=>Promise<number>
}

// Keep the MediaStore preview ephemeral. Only an explicit selection can
// reach the persistent library, decoder, cover reader or digest service.
export function deviceScan(options:Options) {
  let resumeScan:(()=>void)|undefined
  let accept:((batch:Batch)=>void)|undefined
  let reply:((rows:Registered[]|{error:string})=>void)|undefined
  onHost(command=>{
    if(command==='offerMusic') {
      if(options.ready() && !reply && !document.querySelector('dialog[open]') &&
          !document.body.classList.contains('playing'))openScan()
    } else if(command==='musicGranted') {
      resumeScan?.()
    } else if(command.startsWith('scanMusic:')&&accept) {
      try {accept(JSON.parse(command.slice(10)))}
      catch {accept?.({error:'无法读取扫描结果。'})}
    } else if(command.startsWith('importMusic:')&&reply) {
      try {reply(JSON.parse(command.slice(12)))}
      catch {reply?.({error:'无法读取所选歌曲。'})}
    }
  })
  function register(ids:string[]) {
    return new Promise<Registered[]>((resolve,reject)=>{
      const timer=setTimeout(()=>finish({error:'系统未响应，请重试。'}),45000)
      function finish(rows:Registered[]|{error:string}) {
        clearTimeout(timer)
        reply=undefined
        if(!Array.isArray(rows))reject(new Error(rows?.error||'无法导入歌曲。'))
        else {
          // Never index unsolicited IDs. Preserve the displayed order.
          const files=new Map(rows.map(row=>[row.id,row]))
          resolve(ids.flatMap(id=>files.has(id)?[files.get(id)!]:[]))
        }
      }
      reply=finish
      sendHost('importMusic:'+JSON.stringify(ids))
    })
  }
  return openScan
  function openScan(){
    if(!options.ready()||reply){message('曲库正在更新，请稍后再试。');return}
    const {dialog,body,close}=sheet('localScan','扫描本机',`
      <p id="scanStatus" role="status"></p>
      <div class="buttonPair" id="scanRecovery" hidden></div>
      <div id="scanPicker" hidden>
        <input id="scanSearch" type="search" aria-label="搜索扫描结果" placeholder="搜索歌曲、歌手、专辑或文件名">
        <div class="scanFilters">
          <select id="scanSource" aria-label="存储位置"></select>
          <select id="scanFolder" aria-label="目录"></select>
        </div>
        <div class="formLine">
          <label class="check"><input type="checkbox" id="scanAll">全选结果</label>
          <span id="scanCount" role="status"></span>
        </div>
        <div id="scanRows" role="group" aria-label="歌曲"></div>
        <div id="scanPages" class="formLine"></div>
        <input type="text" id="scanName" maxlength="64" aria-label="新歌单名称" placeholder="新歌单名称">
        <div class="buttonPair" id="scanActions"></div>
      </div>
      <p class="fine">长按歌曲后上下滑动可批量勾选或取消。仅导入勾选项。未找到下载的音乐或 NCM？可一次授权整个音乐文件夹，包含子目录。应用私有目录可能无法访问。</p>
      <div class="buttonPair" id="scanExtra"></div>`)
    const status=byId('scanStatus'),picker=byId('scanPicker')
    const source=select('scanSource'),folder=select('scanFolder'),search=input('scanSearch')
    const name=input('scanName'),all=input('scanAll'),rows=byId('scanRows')
    const songs=new Map<string,Song>(),chosen=new Set<string>()
    const paths=new Map<string,string>()
    // A folder label is a convenience, never a guess based on a song's name.
    function pathLabel(path:string) {
      const label=paths.get(path)
      if(label)return label
      const brand=/(^|\/)(?:netease\/cloudmusic|com\.netease\.cloudmusic|cloudmusic)(\/|$)/i.test(path)?'网易云音乐':
        /(^|\/)(?:qqmusic|com\.tencent\.qqmusic)(\/|$)/i.test(path)?'QQ音乐':
        /(^|\/)kugou(\/|$)/i.test(path)?'酷狗音乐':/(^|\/)kuwo(\/|$)/i.test(path)?'酷我音乐':''
      const text=brand?brand+' · '+path:path
      paths.set(path,text)
      return text
    }
    let filtered:Song[]=[],page=0,importing=false,disposed=false
    function dispose() {
      if(disposed)return
      disposed=true
      sendHost('cancelScanMusic')
    }
    const size=50
    const next=action('下一页','forward',()=>{page++;paint()},'scanNext')
    const back=action('上一页','forward',()=>{page--;paint()},'scanPrev')
    const position=document.createElement('span')
    byId('scanPages').append(back,position,next)
    const add=action('只加曲库','add',()=>submit(false),'scanAdd')
    const create=action('新建歌单','plus',()=>submit(true),'scanCreate')
    create.classList.add('red')
    byId('scanActions').append(add,create)
    const grant=action('添加文件夹','folder',()=>{close();options.folder()},'scanGrant')
    const settings=action('应用设置','settings',()=>sendHost('settings'),'scanSettings')
    const retry=action('重新扫描','refresh',requestScan,'scanRetry')
    const files=action('多选文件','add',()=>{close();options.files()},'scanFiles')
    byId('scanRecovery').append(retry,settings)
    byId('scanExtra').append(grant,files)
    const visible=new Map<string,HTMLInputElement>()
    let picked=0
    function choose(id:string,on:boolean) {
      const box=visible.get(id)
      if(!box || chosen.has(id)===on)return
      box.checked=on
      if(on){chosen.add(id);picked++}
      else {chosen.delete(id);picked--}
    }
    // The page owns at most 50 controls. Do not rebuild them during a
    // drag, and keep selections made on other pages or under other filters.
    const stopSweep=sweep(rows,'label[data-id]',()=>[...visible.keys()],row=>row.dataset.id,id=>chosen.has(id),(ids,on)=>{
      if(!dialog.open||importing)return
      for(const id of ids)choose(id,on)
      selection()
    })
    function selection() {
      all.checked=!!picked&&picked===filtered.length
      all.indeterminate=picked>0&&picked<filtered.length
      all.disabled=!filtered.length
      create.disabled=add.disabled=!chosen.size
      byId('scanCount').textContent='当前 '+filtered.length+' 首 · 已选 '+chosen.size+' 首'
    }
    function paint() {
      stopSweep()
      const start=page*size
      visible.clear()
      rows.replaceChildren()
      rows.scrollTop=0
      if(!filtered.length)rows.textContent='没有找到符合条件的歌曲。'
      for(const item of filtered.slice(start,start+size)) {
        const line=document.createElement('label'),box=document.createElement('input')
        line.dataset.id=item.id
        box.type='checkbox';box.checked=chosen.has(item.id)
        visible.set(item.id,box)
        box.onchange=()=>{choose(item.id,box.checked);selection()}
        const title=document.createElement('strong'),detail=document.createElement('small')
        title.textContent=item.title||item.filename
        detail.textContent=[item.artist,item.folder?pathLabel(item.folder):item.source].filter(Boolean).join(' · ')
        const text=document.createElement('span')
        text.append(title,detail)
        line.append(box,text,item.seconds>0?time(item.seconds):'')
        rows.append(line)
      }
      byId('scanPages').hidden=filtered.length<=size
      back.disabled=!page
      next.disabled=start+size>=filtered.length
      position.textContent=(page+1)+' / '+Math.ceil(filtered.length/size)
      selection()
    }
    function refresh() {
      const query=search.value.trim().toLowerCase()
      filtered=[...songs.values()].filter(s=>(!source.value||s.source===source.value)&&
        (!folder.value||s.folder===folder.value)&&(!query||
        [s.title,s.artist,s.album,s.filename,pathLabel(s.folder)].join(' ').toLowerCase().includes(query)))
      picked=filtered.reduce((sum,item)=>sum+Number(chosen.has(item.id)),0)
      page=0
      paint()
    }
    function fill(field:HTMLSelectElement,title:string,values:string[]) {
      field.replaceChildren(new Option(title,''))
      for(const value of [...new Set(values.filter(Boolean))].sort())field.add(new Option(field===folder?pathLabel(value):value,value))
    }
    function directories() {
      fill(folder,'全部目录',[...songs.values()].filter(s=>!source.value||source.value===s.source).map(s=>s.folder))
      refresh()
    }
    source.onchange=directories
    folder.onchange=search.oninput=refresh
    all.onchange=()=>{
      for(const s of filtered)if(all.checked)chosen.add(s.id);else chosen.delete(s.id)
      for(const box of visible.values())box.checked=all.checked
      picked=all.checked?filtered.length:0
      selection()
    }
    async function submit(makeList:boolean) {
      if(importing||!chosen.size)return
      const title=makeList?name.value.trim():''
      if(makeList && (!title||options.duplicate(title))) {
        name.focus()
        message(title?'已有同名歌单，请换一个名称。':'请填写新歌单名称。')
        return
      }
      const ids=[...songs.keys()].filter(id=>chosen.has(id))
      const progress=(done:number,total:number)=>{status.textContent='正在导入 '+done+' / '+total+'，可关闭此页。'}
      const read=async()=>{
        const files:Registered[]=[]
        for(let i=0;i<ids.length;i+=200) {
          status.textContent='正在获取所选音乐 '+i+' / '+ids.length
          try {files.push(...await register(ids.slice(i,i+200)))}
          catch(error) {
            // Earlier batches were already registered by the system.
            if(!files.length)throw error
            break
          }
        }
        return files
      }
      importing=body.inert=true
      status.hidden=false
      dialog.scrollTop=0
      try {
        const count=await options.add(read,title,progress,()=>dialog.open)
        close()
        message((title?'已新建「'+title+'」':'已加入曲库')+' · '+count+' 首'+
          (count<ids.length?'，其余重复、不可用或未能导入。':''))
      } catch(err) {
        status.textContent=(err as Error).message
        dialog.scrollTop=0
        if(!dialog.open)message(status.textContent)
      } finally {
        importing=body.inert=false
        if(!dialog.open)dispose()
      }
    }
    let timer=0
    const receive=(batch:Batch)=>{
      if(!dialog.open)return
      clearTimeout(timer)
      if(batch.reset)songs.clear()
      for(const item of batch.items??[])if(/^[a-f0-9]{64}$/.test(item.id))songs.set(item.id,item)
      if(!batch.done&&!batch.error) {
        status.textContent='正在扫描 · 已找到 '+songs.size+' 首'
        wait()
        return
      }
      if(batch.error||!songs.size) {
        status.textContent=batch.error||'系统媒体库中没有可导入的歌曲。'
        settings.hidden=!batch.error
        byId('scanRecovery').hidden=false
        resumeScan=requestScan
      } else {
        status.hidden=true
        picker.hidden=false
        fill(source,'全部存储',[...songs.values()].map(s=>s.source))
        directories()
      }
      accept=undefined
    }
    function wait() {
      timer=window.setTimeout(()=>receive({error:'等待扫描结果超时，请检查音乐权限后重试。'}),60000)
    }
    dialog.addEventListener('close',()=>{
      stopSweep()
      clearTimeout(timer)
      if(accept===receive)accept=undefined
      if(resumeScan===requestScan)resumeScan=undefined
      if(!importing)dispose()
    })
    function requestScan(){
      if(!dialog.open||importing||accept)return
      resumeScan=undefined
      byId('scanRecovery').hidden=true
      status.textContent='请允许读取音乐和音频，以便批量选择本机歌曲。'
      accept=receive
      wait()
      sendHost('scanMusic')
    }
    requestScan()
  }
}
