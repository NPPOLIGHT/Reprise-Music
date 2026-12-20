import { nativePort, receive } from './native.ts'
import { thumbnail } from './covers.ts'
import { panel } from './panels.ts'
import { byId, button, input, message } from './ui.ts'
import type { Transport } from './transport.ts'

type Now = {title:string;artist:string;album:string;mediaId:string;cover?:Blob;duration:number;rate:number}
type AndroidActions={
  next:()=>void; previous:()=>void; play:()=>void; pause:(stop?:boolean)=>void; seek:(ms:number)=>void
  now:()=>Now|undefined; deadline:()=>number; check:()=>void
}
export function androidMedia(transport:Transport,actions:AndroidActions) {
  const android=location.origin==='https://appassets.androidplatform.net'
  const win=location.origin==='https://reprise.invalid'
  let port:MessagePort|undefined
  let mixing=false
  let preparing=false
  // Claim the Android media service before the first asynchronous read.
  // A pending play is cancellable and is not a playing media session yet.
  function prepare(on:boolean) {
    // A second tap on a different song renews the bounded native reservation.
    if(!android || (!on && !preparing))return
    preparing=on
    port?.postMessage(on?'play:prepare':'play:ready')
  }
  let lastPosition=0
  let lastId='',lastURL=''
  let job:AbortController|undefined
  let artTimer=0
  const encoded=new WeakMap<Blob,string>()
  const image=byId<HTMLImageElement>('miniArt')
  // Use the already decoded cover. A late onload, encode or reconnect must
  // never put the previous song's picture on the lock screen.
  function artwork() {
    const song=actions.now(),channel=port
    if(!channel || !song || song.mediaId!==lastId)return
    const {mediaId,cover}=song
    const url=image.currentSrc
    if(!image.complete || !image.naturalWidth || !url || url!==image.src || url===lastURL)return
    clearTimeout(artTimer)
    job?.abort()
    const {signal}=job=new AbortController()
    artTimer=window.setTimeout(async()=>{
      try {
        let value=cover && encoded.get(cover)
        if(!value && url.startsWith('data:image/jpeg;base64,') &&
          Math.max(image.naturalWidth,image.naturalHeight)<=320)value=url
        if(!value && !url.startsWith('data:image/svg'))
          value=await thumbnail(image,256,signal)
        if(signal.aborted || channel!==port || mediaId!==actions.now()?.mediaId ||
          image.currentSrc!==url || image.src!==url)return
        lastURL=url
        if(value && cover)encoded.set(cover,value)
        const jpeg=value?.split(',')[1]??''
        if(jpeg.length<=174760 && (jpeg || !url.startsWith('data:image/svg')))
          channel.postMessage('art:'+JSON.stringify({mediaId,jpeg}))
      } catch { /* A missing cover must never interrupt playback. */ }
    },120)
  }
  // Android advances the notification position between state updates.
  // Check for loop returns only while a live voice owns the media session.
  let positionTimer=0
  function checkPosition() {
    if(!transport.playing)return
    const song=actions.now()
    if(!song)return
    const ms=1000*transport.position/song.rate
    if (ms<lastPosition || ms-lastPosition>=4700)sync()
    else positionTimer=window.setTimeout(checkPosition,1000)
  }
  function sync() {
    clearTimeout(positionTimer)
    if (!port) return
    const current=actions.now()
    if (!current) return
    const position=Math.round(1000*transport.position/current.rate)
    if(android && transport.playing)positionTimer=window.setTimeout(checkPosition,1000)
    lastPosition=position
    port.postMessage(JSON.stringify({
      position,duration:Math.round(current.duration*1000),title:current.title.slice(0,300),
      mediaId:current.mediaId,album:current.album.slice(0,180),
      artist:current.artist.slice(0,180),playing:transport.playing,mix:mixing,
      deadline:actions.deadline()
    }))
    if(lastId!==current.mediaId) {
      lastId=current.mediaId
      lastURL=''
      job?.abort()
      clearTimeout(artTimer)
      artwork()
    }
  }
  function stopped(quit:boolean) {
    prepare(false)
    clearTimeout(positionTimer)
    if (android) port?.postMessage(quit?'quit':'stopped')
    else if (win && quit) {
      const host=window as unknown as {chrome:{webview:{postMessage:(msg:string)=>void}}}
      host.chrome.webview.postMessage('quit')
    }
  }
  if (android) {
    image.addEventListener('load',artwork)
    panel('audio','后台与音频',`
      <label class="check"><input id="mixing" type="checkbox">允许与其他应用同时播放</label>
      <p id="mixNote"></p>
      <h3>后台播放</h3>
      <p>播放期间使用系统媒体服务，可从通知栏或锁屏控制。拔出耳机时自动暂停。</p>
      <p>若锁屏后经常中断，可在系统应用信息中检查余韵的电池限制。</p>
      <button id="appSettings" class="button">打开系统应用信息</button>`)
    const mix=input('mixing')
    try {mixing=localStorage.getItem('reprise.mix')==='yes'} catch { /* session only */ }
    mix.checked=mixing
    function explain() {
      byId('mixNote').textContent=mixing ?
        '余韵不主动抢占音频焦点。其他应用或手机系统仍可能中断或降低音量。' :
        '其他应用接管音频焦点时，余韵会暂停。'
    }
    explain()
    mix.onchange=()=>{
      mixing=mix.checked
      try {localStorage.setItem('reprise.mix',mixing?'yes':'no')} catch { /* session only */ }
      explain()
      sync()
    }
    button('appSettings').onclick=()=>port?.postMessage('settings')
    window.addEventListener('message',event=>{
      if (event.data!=='reprise-audio' || event.ports.length!==1 || window.parent!==window) return
      port?.close()
      lastId=''
      port=event.ports[0]
      nativePort(port)
      if(preparing)port.postMessage('play:prepare')
      port.onmessage=({data})=>{
        if (typeof data!=='string') return
        switch (data) {
          case 'play': actions.play(); break
          case 'pause': actions.pause(); break
          case 'stop': actions.pause(true);break
          case 'next': actions.next();break
          case 'previous': actions.previous();break
          case 'deadline': actions.check();break
          case 'focusDenied': actions.pause();message('系统暂未允许余韵播放音频。');break
          case 'serviceDenied': actions.pause();message('系统限制了后台服务，请回到前台重新播放。');break
          default:
            if (/^seek:\d+$/.test(data)) actions.seek(Number(data.slice(5)))
            else receive(data)
        }
      }
      sync()
    })
  }
  return {sync,stopped,prepare}
}
