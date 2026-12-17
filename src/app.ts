import { forMode, type Mode, type Region } from './loop.ts'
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

type PlaybackMode=Mode|'list'|'shuffle'
let current:Entry|undefined
let track:Track|undefined
let pending:AbortController|undefined
let playingSource:AbortController|undefined
let waitingToEdit:Track|undefined
let mode:PlaybackMode='body'
let automatic:Suggestion
let custom:Region|undefined
let frameRequest=0,lowTimer=0
let artworkURL=''
let lastVolume=75
let scrubbing=false
let noticeTimer=0
let stoppedGeneration=0

mountIcons()
const ctx=new AudioContext()
const transport=new Transport(ctx,refreshPlayback,onEnded)
transport.onError=message
const queue=makeQueue(openTrack,()=>current,()=>transport.playing,()=>setMode('list'),
  ()=>({mode,time:track?transport.mainPosition/track.data.sampleRate:0,remaining:transport.remaining}),
  last=>{
    if(!track)return
    if(last.mode && ['body','list','shuffle','whole','once'].includes(last.mode))setMode(last.mode as PlaybackMode)
    transport.resumeCount(last.remaining)
    if(last.time && Number.isFinite(last.time))transport.seek(last.time*track.data.sampleRate)
  })
const editor=customEditor(transport,enableAudio,togglePlay,saveEdit,()=>transport.configure(effective()))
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
    stoppedGeneration++
    void stats.flush().then(()=>mobile.stopped(quit))
  },stats.privateMode)
const mobile=androidMedia(transport,{
  now:()=>track && current ? {title:current.name,artist:current.artist||'未知歌手',
    duration:track.data.duration,rate:track.data.sampleRate}:undefined,
  play:async()=>{if (await enableAudio()) transport.play()},
  seek:ms=>{if (track) seek(Math.round(ms*track.data.sampleRate/1000))},
  previous:()=>queue.step(-1),next:()=>queue.step(1,mode==='shuffle'),
  check:()=>sleep.check(),deadline:()=>sleep.deadline()
})

function effective():Region|undefined {
  if (!track || sleep.finishing() || mode==='list' || mode==='shuffle') return
  return forMode(mode,custom ?? automatic.points,track.data)
}
function setMode(next:PlaybackMode) {
  sleep.interrupt()
  const previous=mode
  mode=next
  paintMode()
  if (track && !(previous===next && mode!=='body')) transport.configure(effective())
}
function paintMode() {
  modeControl.value=mode
  const text=modeControl.selectedOptions[0].textContent
  byId('modeLabel').title=text+(mode==='body'?(custom?' · 自定义':' · 自动'):'')
  replaceIcon(byId('modeLabel'),({body:'repeat',whole:'loop',list:'nextList',shuffle:'shuffle',once:'end'} as const)[mode])
  button('customize').classList.toggle('manual',!!custom)
  button('customize').title=custom?'编辑已保存的循环区间':'自定义循环 · 当前为自动选点'
}
function saveEdit(book:Profile) {
  if (!track) return
  custom=active(book,track.data)
  const ok=saveProfile(track.key,book)
  setMode('body')
  message(ok ? (custom?'已保存这首歌的循环区间':'已恢复自动循环') : '当前无法写入本机存储，设置仅本次有效。')
}
function setCover(entry:Entry,info:Track) {
  if (artworkURL) URL.revokeObjectURL(artworkURL)
  artworkURL=''
  let src=entry.demo?queue.cover(entry):undefined
  if (info.info.cover) {
    artworkURL=URL.createObjectURL(info.info.cover)
    src=artworkURL
  }
  if (!src) src=queue.cover(entry)
  for (const id of ['miniArt','editArt','discArt']) {
    const img=byId<HTMLImageElement>(id)
    img.src=src
    img.dataset.cover=entry.id
  }
  byId<HTMLImageElement>('miniArt').onerror=()=>{
    if (entry===current && info.info.cover) {
      info.info.cover=undefined
      setCover(entry,info)
    }
  }
  document.querySelector<HTMLElement>('.backdrop')!.style.backgroundImage='url("'+src+'")'
  queue.updated()
}
function describe(entry:Entry,loaded:Track) {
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
  sound.set(info)
  void lyrics.load(entry,loaded).catch(()=>message('无法读取本地歌词。'))
  setCover(entry,loaded)
  if ('mediaSession' in navigator && 'MediaMetadata' in window)
    navigator.mediaSession.metadata=new MediaMetadata({title,artist,album})
  paintMode()
}
async function openTrack(entry:Entry,play:boolean) {
  if (editor.isOpen()) return false
  const generation=stoppedGeneration
  sleep.interrupt()
  scrubbing=false
  const resume=transport.playing
  if (play && ctx.state!=='running') void ctx.resume().catch(()=>message('音频设备不可用。'))
  pending?.abort()
  pending=undefined
  waitingToEdit=undefined
  clearTimeout(noticeTimer)
  byId('loading').hidden=true
  if (current===entry && track && entry.key===track.key) {
    dock.inert=false
    dock.setAttribute('aria-busy','false')
    transport.pause()
    transport.seek(0)
    transport.configure(effective())
    if (play) transport.play()
    return true
  }
  const controller=new AbortController()
  pending=controller
  transport.pause()
  dock.setAttribute('aria-busy','true')
  dock.inert=true
  noticeTimer=window.setTimeout(()=>{byId('loading').hidden=false},420)
  try {
    const loaded=await loadTrack(entry,ctx,controller.signal,play)
    if (controller.signal.aborted) {
      if('dispose' in loaded.data) loaded.data.dispose()
      return false
    }
    const suggested=recommend(loaded)
    playingSource?.abort()
    playingSource=controller
    entry.key=loaded.key
    current=entry
    track=loaded
    custom=active(profile(loaded.key),loaded.data)
    automatic=suggested
    transport.load(loaded.data,effective())
    describe(entry,loaded)
    if (play && generation===stoppedGeneration) transport.play()
    else refreshPlayback()
    if(loaded.review)void loaded.review.then(()=>{
      loaded.review=undefined
      if(track!==loaded || controller.signal.aborted)return
      automatic=recommend(loaded)
      if(mode==='body' && !custom && !sleep.finishing() && !editor.isOpen())
        transport.adoptAutomatic(automatic.points)
      paintMode()
    })
    return true
  } catch (e) {
    if (controller.signal.aborted) return false
    const detail=e instanceof Error && /[\u4e00-\u9fff]/.test(e.message) ? e.message :
      '无法读取这首歌。请尝试 MP3、WAV 或 FLAC 格式。'
    message(detail)
    if (track && resume && generation===stoppedGeneration) transport.play()
    return false
  } finally {
    if (!controller.signal.aborted) {
      pending=undefined
      clearTimeout(noticeTimer)
      byId('loading').hidden=true
      mobile.sync()
      dock.inert=!track
      dock.setAttribute('aria-busy',String(!track))
    }
  }
}
function onEnded() {
  if (sleep.onEnded() || editor.isOpen() || pending) return
  if (mode==='list'||mode==='shuffle') queue.step(1,mode==='shuffle')
}
function seek(frame:number) {
  if (!track) return
  if (!sleep.finishing() && transport.remaining!==0 && mode==='body' && frame>=(custom??automatic.points).b && frame<track.data.length) {
    setMode('once')
    message('已进入尾奏，播放到结尾后停止。')
  }
  transport.seek(frame)
}
function tick() {
  if (!track) return
  const frame=transport.position
  if (!scrubbing) {
    progress.value=String(Math.round(frame/track.data.length*Number(progress.max)))
    fillRange(progress)
    const clock=time(frame/track.data.sampleRate)
    byId('elapsed').textContent=clock
    progress.setAttribute('aria-valuetext',clock)
  }
  lyrics.tick(transport.mainPosition/track.data.sampleRate)
  editor.tick(frame)
  if (transport.playing && !document.hidden) {
    if(document.documentElement.dataset.power==='low')lowTimer=window.setTimeout(tick,200)
    else frameRequest=requestAnimationFrame(tick)
  }
}
function refreshPlayback() {
  if (!track) return
  const playing=transport.playing
  const name=playing?'暂停':'播放'
  document.body.classList.toggle('playing',playing)
  replaceIcon(button('play'),playing?'pause':'play')
  button('play').setAttribute('aria-label',name)
  button('play').title=name+'（空格）'
  if ('mediaSession' in navigator) navigator.mediaSession.playbackState=playing?'playing':'paused'
  if(windows)sendHost('state:'+JSON.stringify({title:current?.name,artist:current?.artist,playing}))
  if (playing && !transport.previewing && current && stats.recording()) queue.rememberPlayed(current)
  editor.playback()
  if (!pending) {mobile.sync();queue.snapshot()}
  cancelAnimationFrame(frameRequest)
  clearTimeout(lowTimer)
  tick()
}
async function enableAudio() {
  try {
    if (ctx.state!=='running') await ctx.resume()
    return ctx.state==='running' && !pending && !!track
  } catch {
    message('无法启动音频设备。请重新打开播放器。')
    return false
  }
}
async function togglePlay() {
  if (transport.playing) transport.pause()
  else if (await enableAudio()) transport.play()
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
Object.assign(window,{repriseBack:goBack, pauseReprise:()=>transport.pause(),
  repriseClose:async()=>{transport.pause();await stats.flush();mobile.stopped(true)}})
button('expand').onclick=()=>expand(true)
button('collapse').onclick=()=>expand(false)
button('customize').onclick=async()=>{
  if(!track || pending || waitingToEdit)return
  const song=track
  if(song.review) {
    waitingToEdit=song
    byId('loading').hidden=false
    await song.review
    if(waitingToEdit!==song)return
    byId('loading').hidden=true
    waitingToEdit=undefined
  }
  if(track===song && !pending && !document.querySelector('dialog[open]'))editor.open(song,automatic,custom)
}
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
  if(command==='playPause')void togglePlay()
  if(command==='previous')queue.step(-1,mode==='shuffle')
  if(command==='next')queue.step(1,mode==='shuffle')
  if(command==='pause')transport.pause()
})
document.addEventListener('visibilitychange',()=>{
  cancelAnimationFrame(frameRequest)
  clearTimeout(lowTimer)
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
  if (!track || pending || document.querySelector('dialog[open]') ||
      (e.target as HTMLElement).matches('input, select, button,[role=slider]')) return
  if (e.code==='Space') { e.preventDefault(); void togglePlay() }
  if (e.code==='ArrowLeft') skip(-5)
  if (e.code==='ArrowRight') skip(5)
})
if ('mediaSession' in navigator) {
  const handlers:Partial<Record<MediaSessionAction,MediaSessionActionHandler>>={
    play:async()=>{ if (await enableAudio()) transport.play() },
    pause:()=>transport.pause(), stop:()=>{transport.pause();transport.seek(0)},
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
  if(mode==='body')transport.configure(effective())
  paintMode()
})
updateVolume()
void queue.start()
