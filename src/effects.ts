import {byId,input,select,message} from './ui.ts'
import {outputMenu} from './output-menu.ts'
import {systemOutput,masterVolume,profiles,type RouteHint} from './output-profiles.ts'
import type {Transport} from './transport.ts'
import type {Details} from './tracks.ts'
import {onHost,sendHost,android,windows} from './native.ts'
import {renderMode,setRenderMode} from './spatial.ts'
import {detailedCurve} from './equalizer.ts'

export function soundPanel(ctx:AudioContext,t:Transport,changed:()=>void,routeChanged:()=>void) {
  const prefs=profiles()
  const volume=input('volume')
  volume.max='100'
  let menu:ReturnType<typeof outputMenu>|undefined
  let device='',system=''

  function apply() {
    const previous=renderMode()
    setRenderMode(prefs.headphones(device)?2:1)
    // The transport can keep a snapshot while playback changes routes.
    t.setEQ(detailedCurve(prefs.get(device).eq).slice())
    if(renderMode()!==previous)routeChanged()
  }
  function persist() {
    menu?.sync(false)
    try {localStorage.setItem('reprise.volume',volume.value)}
    catch {message('音量仅本次有效。')}
  }
  function route(key:string,name:string,hint?:RouteHint) {
    const updated=prefs.remember(key,name,hint)
    if(device===key && !updated)return
    device=key
    apply()
    menu?.sync()
  }
  const audio=ctx as AudioContext&{setSinkId?:(id:string)=>Promise<void>;sinkId?:string}
  async function outputs() {
    const list=select('outputDevice')
    if(!list||android)return
    const devices=await navigator.mediaDevices?.enumerateDevices().catch(()=>[])??[]
    if(!list.isConnected)return
    list.replaceChildren(new Option('系统默认',''))
    let n=0
    for(const d of devices)if(d.kind==='audiooutput' && d.deviceId && !['default','communications'].includes(d.deviceId)){
      const name=d.label||'输出设备 '+(++n)
      list.append(new Option(name,d.deviceId))
      // Only selecting an output adds it to the saved EQ list.
    }
    list.value=typeof audio.sinkId==='string'?audio.sinkId:''
    byId('routeControls').hidden=typeof audio.setSinkId!=='function'||list.options.length===1
    menu?.sync()
    list.onchange=async()=>{
      const id=list.value,label=list.selectedOptions[0].textContent||systemOutput
      list.disabled=true
      try {
        await audio.setSinkId!(id)
        route(id||system,id?label:system||systemOutput)
      } catch {message('无法切换设备，请使用系统输出设置。');void outputs()}
      finally {list.disabled=false}
    }
  }
  function show() {
    if(byId<HTMLDialogElement>('effects')?.open)return
    prefs.discover()
    const pane=outputMenu({
      prefs,current:()=>device,enumerate:outputs,
      setVolume(value){volume.value=String(value);changed();persist()},
      normalized:()=>t.normalized,
      normalizationStatus:()=>t.normalizationStatus,
      setNormalize:on=>t.setNormalize(on),
      edit(id) {
        prefs.save(id)
        if(id===device)apply()
        menu?.sync()
      },
      unregister(){if(menu===pane)menu=undefined}
    })
    menu=pane
    if(android)sendHost('refreshRoute')
  }
  function reload() {
    prefs.reload()
    volume.value=String(masterVolume())
    changed()
    apply()
    menu?.sync()
  }
  t.onNormalizationChange=()=>menu?.sync(false)
  window.addEventListener('reprise-eq',show)
  window.addEventListener('reprise-settings',reload)
  navigator.mediaDevices?.addEventListener('devicechange',()=>void outputs())
  onHost(command=>{
    const header=/^route(-headset|-speaker)?:/.exec(command)
    if(header) {
      system=command.slice(header[0].length,header[0].length+120)
      if(!android && audio.sinkId) {
        menu?.sync()
      } else route(system,system,header[1]==='-headset'?'headphones':header[1]==='-speaker'?'external':undefined)
    }
  })
  reload()
  return {set:(_info:Details)=>menu?.sync(false),persist,back:()=>menu?.back()??false}
}
