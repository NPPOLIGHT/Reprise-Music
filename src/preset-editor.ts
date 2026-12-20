import {convert,region,type PreviewTime,type Region} from './loop.ts'
import {profile,type Profile,type Preset} from './profiles.ts'
import type {Track} from './loader.ts'
import type {Transport} from './transport.ts'
import {byId,button,input,select,icon,message} from './ui.ts'

export function presetEditor(change:(r?:Region)=>void,transport:Transport,unlock:()=>Promise<boolean>,
    previewSeconds:()=>PreviewTime) {
  const fields=document.createElement('section')
  fields.className='recipe'
  fields.innerHTML=`
    <label>循环方案<select id="preset" aria-label="已保存的循环方案"></select></label>
    <input id="presetName" placeholder="方案名称" maxlength="48" aria-label="方案名称">
    <button id="duplicate" class="icon" title="另存为新方案" aria-label="另存为新方案"></button>
    <button id="dropPreset" class="icon" title="移除这组方案" aria-label="移除这组方案"></button>
    <label class="repetitions">回跳 <input id="repeatCount" type="number" inputmode="numeric" min="0" max="999" value="0" aria-label="回跳次数"> 次</label>
    <small id="returnHelp">0 次表示无限循环</small>`
  document.querySelector('#custom .editing')!.after(fields)
  button('duplicate').append(icon('plus'))
  button('dropPreset').append(icon('minus'))
  const picker=select('preset'),name=input('presetName'),count=input('repeatCount')
  const blind=buttonNew('blind','盲听')
  document.querySelector('#custom .actions')!.prepend(blind)
  let track:Track, book:Profile, current=-1
  let automatic:Region,draft:Region
  let staged=false
  const details=()=>book.presets[current]

  function repaint() {
    picker.replaceChildren(new Option('自动选点','-1'))
    book.presets.forEach((item,i)=>picker.append(new Option(item.name,String(i))))
    picker.value=String(current)
    const item=details()
    name.value=item?.name ?? ''
    name.disabled=!item
    count.value=String(item?.selection.limit??0)
    button('dropPreset').disabled=!item
    hint()
  }
  function hint() {
    byId('returnHelp').textContent=Number(count.value)>0?'回跳后听完原尾奏':'0 表示无限循环'
  }
  function freshName(want:string) {
    if(!book.presets.some(p=>p.name===want)) return want
    let i=2
    while(book.presets.some(p=>p.name===want+' '+i)) i++
    return want+' '+i
  }
  function newCopy(focus:boolean) {
    if(book.presets.length>=100) {message('本曲最多保存 100 个方案。');return false}
    const item:Preset={name:freshName(focus && details()?'副歌':'主体'),rate:track.data.sampleRate,
      selection:{a:draft.a,b:draft.b,fade:draft.fade,...(details()?.selection.limit?{limit:details().selection.limit}:{})}}
    staged=false
    current=book.presets.push(item)-1
    repaint()
    if(focus) { name.focus();name.select() }
    return true
  }
  function rename() {
    const item=details()
    if (!item) return true
    const title=name.value.trim()
    if (!title || book.presets.some((p,i)=>i!==current&&p.name===title)) {
      message('请给方案取一个不重复的名字。')
      name.value=item.name
      return false
    }
    item.name=title
    picker.options[current+1].textContent=title
    return true
  }
  function saveCount() {
    const limit=count.valueAsNumber
    if (!Number.isInteger(limit)||limit<0||limit>999) {
      count.value=String(details()?.selection.limit??0)
      message('次数范围是 0 到 999，0 表示无限。')
      return false
    }
    if (!details() && !limit) return true
    if (!details() && !newCopy(false)) return false
    count.value=String(limit)
    if(limit) details().selection.limit=limit
    else delete details().selection.limit
    hint()
    return true
  }
  function choose(index:number) {
    const item=book.presets[index]
    const selection=item?convert(item.selection,item.rate,track.data):undefined
    if(item && !selection) {message('这组接点超出当前歌曲长度。');repaint();return}
    staged=false
    current=index
    draft=selection??automatic
    repaint()
    change(selection)
  }
  picker.onchange=()=>choose(Number(picker.value))
  name.onchange=rename
  count.onchange=()=>{if(saveCount() && details())change(draft)}
  button('duplicate').onclick=()=>{if(newCopy(true))change(draft)}
  button('dropPreset').onclick=()=>{if(details()) {book.presets.splice(current,1);choose(-1)}}
  const compare=blindSession(transport,unlock)
  blind.onclick=()=>compare(track,draft,previewSeconds())
  function edit(r:Region) {
    draft=r
    if (!details() && !newCopy(false)) return false
    const limit=details().selection.limit
    details().selection={a:r.a,b:r.b,fade:r.fade,...(limit?{limit}:{})}
    details().rate=track.data.sampleRate
    staged=false
    return true
  }
  return {
    open(song:Track,auto:Region,manual?:Region) {
      staged=false
      track=song;automatic=auto;draft=manual??auto
      book=profile(track.key)
      current=manual?book.presets.findIndex(s=>s.name===book.selected):-1
      repaint()
    },
    edit,
    // Auditioning and blind comparison only replace the scratch selection.
    // A reset or a preset switch must leave the previously selected entry intact.
    candidate(r:Region) { draft=r; staged=true },
    // A late result updates the automatic option, never the in-progress book.
    updateAutomatic(next:Region) {
      automatic=next
      if (current<0 && !staged) draft=next
    },
    automatic() { staged=false; current=-1; draft=automatic;repaint() },
    save():Profile|undefined {
      if (!rename()||!saveCount()||(staged&&!edit(draft))) return
      book.selected=details()?.name??''
      return book
    }
  }
}

function buttonNew(id:string,label:string) {
  const btn=document.createElement('button')
  btn.id=id;btn.textContent=label;btn.className='button'
  return btn
}

function blindSession(transport:Transport,unlock:()=>Promise<boolean>) {
  const box=document.createElement('dialog')
  box.id='blindTest';box.className='toolbox'
  box.innerHTML=`<div class="dialogTitle"><h2>盲听对比</h2><button id="leaveBlind" class="icon" aria-label="结束盲听"></button></div>
    <div class="panelBody"><p>顺序已打乱。听两段，再选衔接更自然的一段。</p>
    <div class="buttonPair"><button class="button" id="hear1">试听 1</button><button class="button" id="hear2">试听 2</button></div>
    <button id="backToSong" class="button">立即返回原播放位置</button>
    <label class="formLine">更喜欢<select id="preference"><option value="1">第 1 段</option><option value="2">第 2 段</option><option value="0">难以区分</option></select></label>
    <div id="issues"></div>
    <p id="verdict" role="status"></p>
    <details id="blindHistory"><summary>本曲盲听记录</summary><div></div></details>
    <div class="toolsFoot"><button class="button" id="again">重新随机</button><button id="reveal" class="button red">记录并揭晓</button></div></div>`
  document.body.append(box)
  button('leaveBlind').append(icon('close'))
  let original=1,heard=new Set<number>(),song:Track,chosen:Region,windowTime:PreviewTime
  const issues=['断句','漏拍','接错乐句','双重人声','音量突变']
  function showHistory() {
    const container=byId('blindHistory').querySelector('div')!
    container.replaceChildren()
    try {
      const items=JSON.parse(localStorage.getItem('reprise.comparisons.'+song.key)??'[]')
      for (const log of items.slice(-50).reverse()) {
        const p=document.createElement('p')
        p.textContent=new Date(log.at).toLocaleDateString()+' · '+log.result+' · '+
          (log.a/log.rate).toFixed(2)+' – '+(log.b/log.rate).toFixed(2)+' 秒。原版'+
          (log.original.join('、')||'未标注')+'，候选'+(log.candidate.join('、')||'未标注')
        container.append(p)
      }
      if (!items.length) container.textContent='还没有记录。'
    } catch {container.textContent='无法读取历史记录。'}
  }
  function reset() {
    transport.stopPreview()
    byId<HTMLDetailsElement>('blindHistory').open=false
    showHistory()
    original=1+(crypto.getRandomValues(new Uint8Array(1))[0]&1)
    heard=new Set()
    byId('verdict').textContent=''
    button('reveal').disabled=true
    select('preference').value='1'
    byId('issues').replaceChildren()
    for(const i of [1,2]) {
      const line=document.createElement('div')
      line.append('第 '+i+' 段')
      for (const issue of issues) {
        const label=document.createElement('label'),check=document.createElement('input')
        check.type='checkbox';check.value=issue;check.name='issues'+i
        label.append(check,issue);line.append(label)
      }
      byId('issues').append(line)
      button('hear'+i).onclick=async()=>{
        if (!await unlock() || !box.open) return
        heard.add(i)
        button('reveal').disabled=heard.size!==2
        transport.preview(original===i?region(0,song.data.length,song.data,0):chosen,windowTime.after,windowTime.before)
      }
    }
  }
  button('reveal').onclick=()=>{
    const vote=Number(select('preference').value)
    const result=vote===0?'难以区分':vote===original?'原版更好':'候选更好'
    const flags=(i:number)=>Array.from(box.querySelectorAll<HTMLInputElement>('input[name=issues'+i+']:checked'),e=>e.value)
    const log={at:Date.now(),result,original:flags(original),candidate:flags(3-original),
      rate:song.data.sampleRate,a:chosen.a,b:chosen.b,fade:chosen.fade}
    let saved=false
    try {
      const key='reprise.comparisons.'+song.key
      const history=JSON.parse(localStorage.getItem(key)??'[]')
      localStorage.setItem(key,JSON.stringify([...history.slice(-49),log]))
      saved=true
    } catch { /* a result can still be shown */ }
    byId('verdict').textContent='第 '+original+' 段是原版。你的选择为「'+result+'」。'+(saved?'已记在本机。':'未能保存。')
    button('reveal').disabled=true
    heard.clear()
    showHistory()
  }
  button('again').onclick=reset
  button('backToSong').onclick=()=>transport.stopPreview()
  button('leaveBlind').onclick=()=>box.close()
  box.onclose=()=>transport.stopPreview()
  return (s:Track,r:Region,seconds:PreviewTime)=>{
    song=s;chosen=r;windowTime=seconds
    reset()
    box.showModal()
  }
}
