import {Lrc} from 'lrc-kit'
import {openDB} from 'idb'
import {action,sheet} from './dialogs.ts'
import {button,byId,input,message,time} from './ui.ts'
import {lyricsOf,readTextFile,sendHost,windows,android} from './native.ts'
import {profile,saveProfile} from './profiles.ts'
import type {Entry,Track} from './loader.ts'

type Line={ms:number;text:string}
export function parseLines(text:string):Line[] {
  const clean=text.replace(/^\uFEFF/,'').replace(/\r\n?/g,'\n')
  const parsed=Lrc.parse(clean)
  const raw=Number.parseInt(String(parsed.info.offset??'0'),10)
  const offset=Number.isFinite(raw)?raw:0
  const result=parsed.lyrics.map(l=>({ms:Math.round(1000*l.timestamp)-offset,text:l.content.trim()}))
    .filter(l=>Number.isFinite(l.ms)).sort((a,b)=>a.ms-b.ms)
  if (!result.length) return clean.split('\n').map(text=>({ms:-1,text:text.trim()})).filter(l=>l.text)
  const lines:Line[]=[]
  for(const l of result) {
    const previous=lines.at(-1)
    if(previous && previous.ms===l.ms) previous.text+=' · '+l.text
    else lines.push(l)
  }
  return lines
}
export function lineIndex(lines:Line[],at:number,shift=0) {
  let lo=0,hi=lines.length
  while(lo<hi) {
    const mid=(lo+hi)>>>1
    if (lines[mid].ms+shift<=at) lo=mid+1
    else hi=mid
  }
  return lo-1
}

export function lyricsView(seek:(seconds:number)=>void) {
  const db=openDB('reprise-lyrics',1,{upgrade(db){db.createObjectStore('attachments')}}).catch(()=>null)
  let lines:Line[]=[],shift=0,ms=0,last=-2,serial=0,title='',origin='',key='',matched='',track:Track|undefined
  let timed=false
  const lyric=document.createElement('button')
  const mobile=android || (!windows && matchMedia('(pointer:coarse)').matches)
  lyric.hidden=mobile
  lyric.id='currentLine';lyric.title='歌词与时间偏移'
  document.querySelector('.detailInfo')!.append(lyric)
  function showLine(force=false) {
    const index=timed?lineIndex(lines,ms,shift):-1
    if(!force && index===last) return
    last=index
    const line=lines[index]?.text || ''
    lyric.hidden=mobile && !lines.length
    lyric.textContent=lyric.hidden?'':line || (lines.length?'查看歌词':'添加歌词')
    if(windows)sendHost('lyric:'+JSON.stringify({title,line,following:timed?(lines[index+1]?.text??''):''}))
    const box=byId('lyricLines')
    if (!box) return
    box.querySelector('.sung')?.classList.remove('sung')
    const current=box.children[index] as HTMLElement
    if (current) {
      current.classList.add('sung')
      box.scrollTop=current.offsetTop-box.clientHeight*.42
    }
  }
  function render() {
    const box=byId('lyricLines')
    if (!box)return
    const elements=lines.map(l=>{
      const row=document.createElement('button')
      row.className='line'
      row.textContent=l.text||'♪'
      if(timed){
        row.title=time(Math.max(0,l.ms+shift)/1000,true)
        row.onclick=()=>seek(Math.max(0,l.ms+shift)/1000)
      }else row.disabled=true
      return row
    })
    box.replaceChildren(...elements)
    if(!lines.length)box.textContent='这首歌还没有歌词。可以选取 LRC，或将同名歌词放在已授权的音乐文件夹。'
    byId('lyricSource').textContent=title+' · '+origin
    byId('shiftControls').hidden=!timed
    input('lyricOffset').value=String(shift)
    button('removeLyrics').hidden=origin!=='手动关联'
    showLine(true)
  }
  function choose(own='') {
    if (!track)return
    const embedded=track.info
    try {
      if (own||matched) {
        lines=parseLines(own||matched)
        origin=own?'手动关联':'同名 LRC'
      } else if(embedded.synced?.length) {
        lines=embedded.synced.slice().sort((a,b)=>a.ms-b.ms);origin='内嵌同步歌词'
      } else {
        lines=embedded.lyrics?parseLines(embedded.lyrics):[]
        origin=lines.length?'内嵌歌词':'未找到歌词'
      }
    } catch {lines=[];origin='歌词格式无法识别'}
    if (!lines.some(l=>l.text.trim()))lines=[]
    timed=lines.some(l=>l.ms!==-1)
    last=-2
    render();showLine(true)
  }
  async function load(e:Entry,t:Track) {
    const tag=++serial
    track=t;key=t.key;title=e.name;ms=0;matched=''
    shift=profile(key).shift
    choose()
    // Load a sidecar only once. Late embedded tags must not reset the clock
    // or replace a manual attachment while a file picker is open.
    if(t.details)void t.details.then(()=>{
      if(tag===serial && !matched && origin!=='手动关联' && (t.info.synced?.length || t.info.lyrics))choose()
    })
    const [side,own]=await Promise.all([lyricsOf(e).catch(()=>''),
      db.then(d=>d?.get('attachments',t.key)).catch(()=>'')])
    if(tag!==serial)return
    matched=side??''
    choose(typeof own==='string'?own:'')
  }
  function adjust(n:number) {
    if(!Number.isFinite(n))return
    shift=Math.round(Math.min(600000,Math.max(-600000,n)))
    if(!saveProfile(key,{...profile(key),shift}))message('歌词偏移仅本次有效。')
    input('lyricOffset').value=String(shift)
    showLine(true)
  }
  function open() {
    const pane=sheet('lyricsPanel','歌词与偏移',`
      <p id="lyricSource"></p>
      <div id="lyricLines"></div>
      <div class="formLine" id="shiftControls">
        <button id="earlier" class="button">提前 0.1 秒</button>
        <label><input id="lyricOffset" type="number" step="10" min="-600000" max="600000" aria-label="歌词偏移毫秒"> 毫秒</label>
        <button id="later" class="button">延后 0.1 秒</button>
      </div><div id="lyricActions" class="buttonPair"></div>`)
    const actions=byId('lyricActions')
    actions.append(action('选择 LRC','upload',()=>{
      const id=key
      readTextFile('.lrc,.txt','选择本地歌词',async text=>{
        if(text.length>1000000 || !text.trim())throw new Error('请选择有效的本地歌词。')
        if(!parseLines(text).length)throw new Error('未能解析歌词。')
        const storage=await db
        if(storage) await storage.put('attachments',text,id)
        if(key===id)choose(text)
      })
    },'addLyrics'),action('解除关联','trash',async()=>{
      const id=key
      await (await db)?.delete('attachments',id)
      if(id===key) choose()
    },'removeLyrics'))
    if(windows) actions.append(action('桌面歌词','lyrics',()=>{sendHost('toggleLyrics');showLine(true)}))
    button('earlier').onclick=()=>adjust(shift-100)
    button('later').onclick=()=>adjust(shift+100)
    input('lyricOffset').onchange=()=>adjust(input('lyricOffset').valueAsNumber)
    render()
    pane.dialog.addEventListener('close',()=>{last=-2})
  }
  lyric.onclick=open
  window.addEventListener('reprise-lyrics',open)
  window.addEventListener('reprise-settings',()=>{shift=profile(key).shift;showLine(true)})
  return {load,tick:(seconds:number)=>{ms=seconds*1000;showLine()}}
}
