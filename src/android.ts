import { nativePort, receive } from './native.ts'
import { panel } from './panels.ts'
import { byId, button, input, message } from './ui.ts'
import type { Transport } from './transport.ts'

type Now = {title:string;artist:string;duration:number;rate:number}
type AndroidActions={
  next:()=>void; previous:()=>void; play:()=>void; pause:(stop?:boolean)=>void; seek:(ms:number)=>void
  now:()=>Now|undefined; deadline:()=>number; check:()=>void
}
export function androidMedia(transport:Transport,actions:AndroidActions) {
  const android=location.origin==='https://appassets.androidplatform.net'
  const win=location.origin==='https://reprise.invalid'
  let port:MessagePort|undefined
  let mixing=false
  let lastPosition=0
  function sync() {
    if (!port) return
    const current=actions.now()
    if (!current) return
    const position=Math.round(1000*transport.position/current.rate)
    lastPosition=position
    port.postMessage(JSON.stringify({
      position,duration:Math.round(current.duration*1000),title:current.title.slice(0,300),
      artist:current.artist.slice(0,180),playing:transport.playing,mix:mixing,
      deadline:actions.deadline()
    }))
  }
  function stopped(quit:boolean) {
    if (android) port?.postMessage(quit?'quit':'stopped')
    else if (win && quit) {
      const host=window as unknown as {chrome:{webview:{postMessage:(msg:string)=>void}}}
      host.chrome.webview.postMessage('quit')
    }
  }
  if (android) {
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
      port=event.ports[0]
      nativePort(port)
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
    // Android advances the notification seek bar on its own. Correct it
    // at loop returns and periodically while the Activity is not visible.
    setInterval(()=>{
      const song=actions.now()
      if (!song || !transport.playing) return
      const ms=1000*transport.position/song.rate
      if (ms<lastPosition || ms-lastPosition>=4700) sync()
    },1000)
  }
  return {sync,stopped}
}
