import { forMode, region, type Mode, type Region } from './loop.ts'
import { Transport } from './transport.ts'
import { active, profile, saveProfile, type Profile } from './profiles.ts'
import { loadTrack, type Entry, type Track } from './loader.ts'
import { customEditor } from './custom.ts'
import { makeQueue } from './queue.ts'
import { recommend, type Suggestion } from './automatic.ts'
import { mountIcons, byId, button, input, select, message, replaceIcon, time, fillRange } from './ui.ts'

import { createStats } from './stats.ts'
import { sleepTimer } from './sleep.ts'
import { androidMedia } from './android.ts'
import {lyricsView} from './lyrics.ts'
import {soundPanel} from './effects.ts'
import {onHost,sendHost,windows} from './native.ts'
import {dismissChoices} from './choices.ts'

type PlaybackMode=Exclude<Mode,'body'>|'list'|'shuffle'
let current:Entry|undefined
let track:Track|undefined
let pending:AbortController|undefined
let editOnReady:AbortController|undefined
let playingSource:AbortController|undefined
let watchedReview:Promise<void>|undefined
let postponed:Track|undefined
// Only an explicit button press arms A/B looping. Persist the ordinary mode
// behind it so even older sessions which saved 'body' start in a normal mode.
let mode:PlaybackMode='list'
let infinite=false
let automatic:Suggestion
let custom:Region|undefined
let clockTimer=0
let artworkURL=''
let lastVolume=75
let scrubbing=false
let noticeTimer=0
// A request to play can outlive both file loading and AudioContext.resume().
let intent=0
let starting=false
let playWhenReady=false
let resumeOnFailure=false

mountIcons()
const ctx=new AudioContext()
const transport=new Transport(ctx,refreshPlayback,onEnded)
transport.onError=message
const queue=makeQueue(openTrack,()=>current,()=>transport.playing,()=>setMode('list'),
  ()=>({mode,time:track?transport.mainPosition/track.data.sampleRate:0,remaining:transport.remaining}),
  last=>{
    if(!track)return
    if(last.mode && ['list','shuffle','whole','once'].includes(last.mode))setMode(last.mode as PlaybackMode)
    if(last.time && Number.isFinite(last.time))transport.seek(last.time*track.data.sampleRate)
  })
const editor=customEditor(transport,enableAudio,togglePlay,saveEdit,seeked=>{
  if(seeked)transport.configure(effective())
  else if(track && postponed===track)adoptSuggestion(track)
  postponed=undefined
})
const dock=byId('dock')
const progress=input('progress')
const volume=input('volume')
const modeControl=select('mode')

const lyrics=lyricsView(seconds=>{if(track)seek(Math.round(seconds*track.data.sampleRate))})
const sound=soundPanel(ctx,transport,updateVolume)

const stats=createStats(transport,()=>current && track ? {
  id:track.key || current.id,title:current.name,artist:current.artist || '未知歌手',album:current.album
}:undefined)
const sleep=sleepTimer(ctx,transport,()=>mobile.sync(),()=>transport.configure(effective()),
  quit=>{
    cancelStart()
    paintPlayButton()
    void stats.flush().then(()=>mobile.stopped(quit))
  },stats.privateMode)
const mobile=androidMedia(transport,{
  now:()=>track && current ? {title:current.name,artist:current.artist||'未知歌手',
    duration:track.data.duration,rate:track.data.sampleRate}:undefined,
  play:startPlayback,pause:pausePlayback,
  seek:ms=>{if (track) seek(Math.round(ms*track.data.sampleRate/1000))},
  previous:()=>queue.step(-1),next:()=>queue.step(1,mode==='shuffle'),
  check:()=>sleep.check(),deadline:()=>sleep.deadline()
})

function effective():Region|undefined {
  if (!track || sleep.finishing())return
  if(infinite)return forMode('body',custom??automatic.points,track.data)
  if(mode==='whole')return forMode('whole',automatic.points,track.data)
}
function setMode(next:PlaybackMode) {
  sleep.interrupt()
  const changed=infinite||mode!==next
  infinite=false
  mode=next
  paintMode()
  if(track&&changed)transport.configure(effective())
}
function toggleInfinite() {
  if(!track||pending)return
  sleep.interrupt()
  infinite=!infinite
  if(infinite&&!custom)requestReview(track)
  paintMode()
  transport.configure(effective())
  message(infinite?button('infinite').title:'已恢复'+modeControl.selectedOptions[0].textContent)
}
function paintMode() {
  modeControl.value=mode
  const text=modeControl.selectedOptions[0].textContent
  const toggle=button('infinite')
  toggle.setAttribute('aria-pressed',String(infinite))
  const label=custom?.limit?'按方案回跳 '+custom.limit+' 次':custom?'自定义接点':
    track?.review?'正在分析接点':({tag:'文件标记',match:'自动接点',edges:'略过静音',full:'保留整曲'} as const)[automatic.source]
  toggle.title=infinite?'无限循环已开启 · '+label:'开启无限循环 · '+label
  if(infinite)modeControl.dataset.override='true'
  else delete modeControl.dataset.override
  byId('modeLabel').title=infinite?'关闭无限循环后恢复'+text:String(text)
  replaceIcon(byId('modeLabel'),({whole:'repeat',list:'nextList',shuffle:'shuffle',once:'end'} as const)[mode])
  button('customize').classList.toggle('manual',!!custom)
  button('customize').title=custom?'编辑已保存的循环区间':'自定义循环 · 当前为自动选点'
}
function saveEdit(book:Profile) {
  if (!track) return
  custom=active(book,track.data)
  postponed=undefined
  if(infinite && !custom)requestReview(track)
  const ok=saveProfile(track.key,book)
  paintMode()
  transport.configure(effective())
  const saved=custom?'已保存这首歌的循环区间':'已恢复自动选点'
  message(ok ? saved+(infinite?'':'，点亮 ∞ 后生效') : '当前无法写入本机存储，设置仅本次有效。')
}
// Until the worker returns, a saved preset or a file marker can already be
// used. Otherwise keep the original recording and skip synchronous PCM scans.
function initialSuggestion(song:Track):Suggestion {
  if(song.choices.length || song.fallback)return recommend(song)
  return {source:'full',points:region(0,song.data.length,song.data,0)}
}
function adoptSuggestion(song:Track) {
  if(track!==song || !infinite || custom || sleep.finishing())return
  if(editor.isOpen()) {postponed=song;return}
  const r=automatic.points
  if(transport.mainPosition>=r.b || (r.a===0 && r.b===song.data.length))return
  // Keep the original clock when the streaming scheduler still has room.
  // A buffer or a previously scheduled boundary needs a new voice.
  if(!transport.adoptAutomatic(r))transport.configure(r)
}
function publishReview(song:Track) {
  if(track!==song)return
  automatic=initialSuggestion(song)
  editor.reviewed(song,automatic)
  adoptSuggestion(song)
  paintMode()
}
function requestReview(song:Track) {
  const task=song.review??song.analyseOnDemand?.()
  if(!task || watchedReview===task)return
  watchedReview=task
  void task.then(()=>{
    if(track!==song || watchedReview!==task)return
    watchedReview=undefined
    publishReview(song)
  })
}
function setCover(entry:Entry,info:Track) {
  if (artworkURL) URL.revokeObjectURL(artworkURL)
  artworkURL=''
  let src=''
  try {
    if(info.info.cover)src=artworkURL=URL.createObjectURL(info.info.cover)
    else src=queue.cover(entry)
  } catch { /* Artwork failure cannot invalidate a playable audio source. */ }
  for (const id of ['miniArt','editArt','discArt']) {
    const img=byId<HTMLImageElement>(id)
    if(src)img.src=src
    else img.removeAttribute('src')
    img.dataset.cover=entry.id
  }
  byId<HTMLImageElement>('miniArt').onerror=()=>{
    if (track===info && entry===current && artworkURL && info.info.cover) {
      info.info.cover=undefined
      setCover(entry,info)
    }
  }
  document.querySelector<HTMLElement>('.backdrop')!.style.backgroundImage=src?'url("'+src+'")':'none'
}
function describe(entry:Entry,loaded:Track,late=false) {
  const {info,data}=loaded
  const title=info.title?.trim() || entry.name
  const artist=info.artist?.trim() || '未知歌手'
  const album=info.album?.trim() || '未知专辑'
  Object.assign(entry,{name:title,artist,album,seconds:data.duration})
  for (const prefix of ['','full','edit']) {
    const heading=byId(prefix?prefix+'Title':'title')
    heading.textContent=heading.title=title
    const who=byId(prefix?prefix+'Artist':'artist')
    who.textContent=who.title=artist
  }
  byId('album').textContent=album
  document.title=title+' · 余韵 Reprise'
  const rate=info.sourceRate ?? data.sampleRate
  byId('spec').textContent=[entry.codec?'NCM · '+entry.codec:entry.kind,rate/1000+' kHz',data.numberOfChannels===2?'立体声':
    data.numberOfChannels===1?'单声道':data.numberOfChannels+' 声道'].join('   ·   ')
  byId('duration').textContent=time(data.duration)
  if(!late) {
    queue.updated()
    setCover(entry,loaded)
    void lyrics.load(entry,loaded).catch(()=>message('无法读取本地歌词。'))
  }
  if ('mediaSession' in navigator && 'MediaMetadata' in window)
    navigator.mediaSession.metadata=new MediaMetadata({title,artist,album})
  paintMode()
}
function dockState(loading:boolean) {
  dock.setAttribute('aria-busy',String(loading||!track))
  dock.inert=!loading&&!track
  // Keep a quick second click on the scissors tied to the requested song.
  for(const el of dock.querySelectorAll<HTMLElement>('.summary,.timeline,#modeLabel,#infinite,#queue,.extra > :not(#customize,.volume)'))
    el.inert=loading
  paintPlayButton()
  button('customize').removeAttribute('aria-busy')
}
async function openTrack(entry:Entry,play:boolean) {
  if (closing || editor.isOpen()) return false
  const resume=transport.playing || (!!pending && resumeOnFailure)
  cancelStart()
  sleep.interrupt()
  scrubbing=false
  if (play && ctx.state!=='running') void ctx.resume().catch(()=>message('音频设备不可用。'))
  pending?.abort()
  pending=undefined
  editOnReady=undefined
  clearTimeout(noticeTimer)
  byId('loading').hidden=true
  if (current===entry && track && entry.key===track.key) {
    dockState(false)
    transport.pause()
    transport.seek(0)
    transport.configure(effective())
    if (play) transport.play()
    return true
  }
  const controller=new AbortController()
  pending=controller
  playWhenReady=play
  resumeOnFailure=resume
  const release=play?transport.preparePlayback():undefined
  if(release)controller.signal.addEventListener('abort',release,{once:true})
  transport.pause()
  dockState(true)
  noticeTimer=window.setTimeout(()=>{byId('loading').hidden=false},420)
  try {
    const loaded=await loadTrack(entry,ctx,controller.signal,play,infinite)
    if (controller.signal.aborted) {
      if('dispose' in loaded.data) loaded.data.dispose()
      return false
    }
    const suggested=initialSuggestion(loaded)
    postponed=undefined
    watchedReview=undefined
    playingSource?.abort()
    playingSource=controller
    entry.key=loaded.key
    current=entry
    track=loaded
    custom=active(profile(loaded.key),loaded.data)
    automatic=suggested
    transport.load(loaded.data,effective())
    sound.set(loaded.info)
    if (playWhenReady) transport.play()
    else refreshPlayback()
    describe(entry,loaded)
    if(loaded.artwork)void loaded.artwork.then(()=>{
      if(track===loaded && !controller.signal.aborted && loaded.info.cover)setCover(entry,loaded)
    })
    if(loaded.review || (infinite&&!custom))requestReview(loaded)
    if(loaded.details)void loaded.details.then(()=>{
      if(track!==loaded || controller.signal.aborted)return
      sound.set(loaded.info)
      describe(entry,loaded,true)
      if(!watchedReview && loaded.choices[0]?.kind==='tag' && automatic.source!=='tag')
        publishReview(loaded)
    })
    return true
  } catch (e) {
    if (controller.signal.aborted) return false
    const detail=e instanceof Error && /[\u4e00-\u9fff]/.test(e.message) ? e.message :
      '无法读取这首歌。请尝试 MP3、WAV 或 FLAC 格式。'
    message(detail)
    if (track && resumeOnFailure) transport.play()
    return false
  } finally {
    release?.()
    if(release)controller.signal.removeEventListener('abort',release)
    if (!controller.signal.aborted) {
      pending=undefined
      playWhenReady=resumeOnFailure=false
      clearTimeout(noticeTimer)
      byId('loading').hidden=true
      mobile.sync()
      dockState(false)
      if(editOnReady===controller && playingSource===controller)openEditor()
      editOnReady=undefined
    }
  }
}
function onEnded() {
  if (sleep.onEnded() || editor.isOpen() || pending) return
  if(infinite) {
    // Only a finite custom repeat can naturally finish while A/B is armed.
    setMode(mode)
    return
  }
  if (mode==='list'||mode==='shuffle') queue.step(1,mode==='shuffle')
}
function seek(frame:number) {
  if (!track) return
  if (!sleep.finishing() && transport.remaining!==0 && infinite && frame>=(custom??automatic.points).b && frame<track.data.length) {
    setMode(mode)
    message('已进入尾奏，恢复'+modeControl.selectedOptions[0].textContent+'。')
  }
  transport.seek(frame)
}
function tick() {
  if (!track) return
  const frame=transport.position
  if (!scrubbing) {
    const value=Math.round(frame/track.data.length*Number(progress.max))
    if(progress.valueAsNumber!==value || !progress.style.getPropertyValue('--level')) {
      progress.valueAsNumber=value
      fillRange(progress)
    }
    const clock=time(frame/track.data.sampleRate)
    const elapsed=byId('elapsed')
    if(elapsed.textContent!==clock)elapsed.textContent=clock
    if(progress.getAttribute('aria-valuetext')!==clock)progress.setAttribute('aria-valuetext',clock)
  }
  lyrics.tick(transport.mainPosition/track.data.sampleRate)
  editor.tick(frame)
  if (transport.playing && !document.hidden) {
    // This clock only paints time labels and the playhead. At 144/160 Hz
    // continuous slider updates can starve WebView2's incoming audio IPC.
    // Audio scheduling and the spectrum have their own independent clocks.
    clockTimer=window.setTimeout(tick,document.documentElement.dataset.power==='low'?200:40)
  }
}
function paintPlayButton() {
  const wantsPlay=pending?playWhenReady:starting || transport.playing
  const name=wantsPlay?'暂停':'播放'
  const control=button('play')
  replaceIcon(control,wantsPlay?'pause':'play')
  control.setAttribute('aria-label',name)
  control.title=pending?(wantsPlay?'暂停，加载后保持静音':'加载完成后播放'):name+'（空格）'
}
function refreshPlayback() {
  if (!track) return
  const playing=transport.playing
  document.body.classList.toggle('playing',playing)
  paintPlayButton()
  if ('mediaSession' in navigator) navigator.mediaSession.playbackState=playing?'playing':'paused'
  if(windows)sendHost('state:'+JSON.stringify({title:current?.name,artist:current?.artist,playing}))
  if (playing && !transport.previewing && current && stats.recording()) queue.rememberPlayed(current)
  editor.playback()
  if (!pending) {mobile.sync();queue.snapshot()}
  clearTimeout(clockTimer)
  tick()
}
function cancelStart() {
  ++intent
  starting=playWhenReady=resumeOnFailure=false
}
function pausePlayback(stop=false) {
  cancelStart()
  transport.pause()
  if(stop)transport.seek(0)
  if(pending)paintPlayButton()
}
async function enableAudio() {
  const id=intent
  try {
    if(ctx.state!=='running')await ctx.resume()
    return id===intent && ctx.state==='running' && !pending && !!track && !closing
  } catch {
    if(id===intent)message('无法启动音频设备。请重新打开播放器。')
    return false
  }
}
async function startPlayback() {
  if(closing)return
  if(pending) {
    playWhenReady=true
    paintPlayButton()
    if(ctx.state!=='running')void ctx.resume().catch(()=>{})
    return
  }
  if(!track || transport.playing || starting)return
  const id=++intent
  starting=true
  paintPlayButton()
  const ok=await enableAudio()
  if(intent!==id)return
  starting=false
  if(ok)transport.play()
  else paintPlayButton()
}
function togglePlay() {
  if(pending?playWhenReady:starting || transport.playing)pausePlayback()
  else void startPlayback()
}
function updateVolume() {
  const level=Number(volume.value)
  if (level>0) lastVolume=level
  transport.setVolume(level/100)
  const symbol=level===0?'mute':level<40?'quiet':'volume'
  if (button('mute').dataset.symbol!==symbol) {
    replaceIcon(button('mute'),symbol)
    button('mute').dataset.symbol=symbol
  }
  byId('volumeHint').textContent=level+'%'
  volume.setAttribute('aria-valuetext',level+'%')
  button('mute').setAttribute('aria-label',level===0?'取消静音':'静音')
  button('mute').title=level===0?'取消静音':'静音'
  fillRange(volume)
}
function skip(seconds:number) {
  if (track) transport.seek(transport.position+seconds*track.data.sampleRate)
}

function expand(show:boolean) {
  byId('detail').hidden=!show
  byId('library').inert=show
  document.body.classList.toggle('expanded',show)
  if (show) button('collapse').focus()
  else button('expand').focus()
}
function goBack() {
  if(dismissChoices()) return true
  const drawer=byId<HTMLDialogElement>('drawer')
  const panel=[...document.querySelectorAll<HTMLDialogElement>('dialog.toolbox[open]')].at(-1)
  if (panel) panel.close()
  else if (editor.isOpen()) editor.close()
  else if (drawer.open) drawer.close()
  else if (!byId('detail').hidden) expand(false)
  else return queue.backToList()
  return true
}
let closing=false
async function repriseClose() {
  if(closing)return
  closing=true
  cancelStart()
  try {
    pending?.abort()
    clearTimeout(noticeTimer)
    transport.pause()
    queue.snapshot()
    playingSource?.abort()
    await stats.flush()
  } finally {mobile.stopped(true)}
}
Object.assign(window,{repriseBack:goBack,pauseReprise:()=>pausePlayback(),repriseClose})
button('expand').onclick=()=>expand(true)
button('collapse').onclick=()=>expand(false)
function openEditor() {
  if(!track || document.querySelector('dialog[open]'))return
  editor.open(track,automatic,custom)
  requestReview(track)
}
button('customize').onclick=()=>{
  if(pending) {
    editOnReady=pending
    button('customize').setAttribute('aria-busy','true')
    byId('loading').hidden=false
  } else openEditor()
}
button('infinite').onclick=toggleInfinite
button('play').onclick=togglePlay
button('prev').onclick=()=>queue.step(-1,mode==='shuffle')
button('next').onclick=()=>queue.step(1,mode==='shuffle')
button('mute').onclick=()=>{
  volume.value=Number(volume.value)===0?String(lastVolume):'0'
  updateVolume()
  sound.persist()
}
volume.oninput=()=>{updateVolume();sound.persist()}
onHost(command=>{
  if(windows && command==='window:closing')void repriseClose()
  if(closing)return
  if(command==='playPause')void togglePlay()
  if(command==='previous')queue.step(-1,mode==='shuffle')
  if(command==='next')queue.step(1,mode==='shuffle')
  if(command==='pause')pausePlayback()
})
document.addEventListener('visibilitychange',()=>{
  clearTimeout(clockTimer)
  if(!document.hidden)tick()
})
if(windows)setInterval(()=>{if(track && transport.playing && document.hidden)lyrics.tick(transport.mainPosition/track.data.sampleRate)},200)
progress.oninput=()=>{
  if (!track) return
  scrubbing=true
  fillRange(progress)
  byId('elapsed').textContent=time(Number(progress.value)/Number(progress.max)*track.data.duration)
}
progress.onchange=()=>{
  scrubbing=false
  if (track) seek(Math.min(track.data.length-1,Math.round(Number(progress.value)/Number(progress.max)*track.data.length)))
}
progress.onpointercancel=()=>{scrubbing=false}
modeControl.onchange=()=>{
  setMode(modeControl.value as PlaybackMode)
  message(byId('modeLabel').title)
}
window.addEventListener('keydown',e=>{
  if (e.key==='Escape' && !document.querySelector('dialog[open]')) { goBack();return }
  if ((!track && !pending) || document.querySelector('dialog[open]') ||
      (e.target as HTMLElement).matches('input, select, button,[role=slider]')) return
  if (e.code==='Space') { e.preventDefault(); if(!e.repeat)togglePlay() }
  if (pending)return
  if (e.code==='ArrowLeft') skip(-5)
  if (e.code==='ArrowRight') skip(5)
})
if ('mediaSession' in navigator) {
  const handlers:Partial<Record<MediaSessionAction,MediaSessionActionHandler>>={
    play:startPlayback,
    pause:()=>pausePlayback(), stop:()=>pausePlayback(true),
    previoustrack:()=>queue.step(-1), nexttrack:()=>queue.step(1,mode==='shuffle'),
    seekbackward:()=>skip(-10),seekforward:()=>skip(10)
  }
  for (const [action,fn] of Object.entries(handlers)) {
    try { navigator.mediaSession.setActionHandler(action as MediaSessionAction,fn) }
    catch { /* optional on some Android WebViews */ }
  }
}
window.addEventListener('reprise-reconnect',()=>{
  if(!current||!track)return
  const title=track.info.title?.trim()||current.name
  document.title=title+' · 余韵 Reprise'
  for(const id of ['title','fullTitle','editTitle'])byId(id).textContent=title
  void lyrics.load(current,track).catch(()=>message('无法刷新本地歌词。'))
})
window.addEventListener('reprise-settings',()=>{
  if(!track)return
  custom=active(profile(track.key),track.data)
  if(infinite && !custom)requestReview(track)
  if(infinite)transport.configure(effective())
  paintMode()
})
updateVolume()
void queue.start()
