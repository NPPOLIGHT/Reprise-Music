import {byId,input,select,fillRange,message} from './ui.ts'
import {sheet,action} from './dialogs.ts'
import type {Transport} from './transport.ts'
import type {Details} from './tracks.ts'
import {onHost,sendHost,android,windows} from './native.ts'

type Sound={volume:number;eq:number[];rg:'off'|'track'|'album'}
const bands=[80,300,1000,3500,10500]
export function gainFor(info:Details,mode:Sound['rg'],eq:number[]) {
  const g=info.gain
  const album=mode==='album' && Number.isFinite(g?.album)
  const db=mode==='off'?0:(album?g?.album:g?.track)
  const gain=Number.isFinite(db)?Math.min(12,Math.max(-32,db!)):0
  const peak=mode==='off'?1:album?(g?.albumPeak??g?.peak):g?.peak
  const safe=peak && Number.isFinite(peak) && peak>0?peak:1
  const reserve=eq.reduce((sum,n)=>sum+Math.max(0,n),0)
  return Math.min(10**(gain/20),1/safe)*10**(-reserve/20)
}

function stored(k:string,defaults:Sound):Sound {
  try {
    const record=k?JSON.parse(localStorage.getItem(k)??'null'):{
      volume:Number(localStorage.getItem('reprise.volume')??75),
      eq:JSON.parse(localStorage.getItem('reprise.eq')??'null'),rg:localStorage.getItem('reprise.rg')}
    if(record) return {
      volume:Number.isFinite(record.volume)?Math.max(0,Math.min(100,record.volume)):defaults.volume,
      eq:Array.isArray(record.eq)&&record.eq.length===5&&record.eq.every((n:unknown)=>typeof n==='number'&&Number.isInteger(n)&&Math.abs(n)<=12)?record.eq:defaults.eq.slice(),
      rg:['off','track','album'].includes(record.rg)?record.rg:defaults.rg
    }
  } catch {}
  return {...defaults,eq:defaults.eq.slice()}
}

export function soundPanel(ctx:AudioContext,t:Transport,changed:()=>void) {
  let info:Details={}, device='', deviceName='系统默认输出',separate=false
  const pre=ctx.createGain()
  const filters=bands.map((hz,i)=>{
    const node=ctx.createBiquadFilter()
    node.type=i===0?'lowshelf':i===4?'highshelf':'peaking'
    node.frequency.value=Math.min(hz,ctx.sampleRate*.46)
    node.Q.value=1
    return node
  })
  let last:AudioNode=t.input.connect(pre)
  for(const stage of filters)last=last.connect(stage)
  t.setEffects(last)
  const volume=input('volume')
  const initial:Sound={volume:75,rg:'track',eq:[0,0,0,0,0]}
  let settings=stored('',initial)
  function apply() {
    pre.gain.setTargetAtTime(gainFor(info,settings.rg,settings.eq),ctx.currentTime,.018)
    filters.forEach((f,i)=>f.gain.setTargetAtTime(settings.eq[i],ctx.currentTime,.018))
    volume.value=String(settings.volume)
    changed()
    if(byId('gainReadout')) {
      const tags=info.gain
      const db=settings.rg==='album'?(tags?.album??tags?.track):tags?.track
      byId('gainReadout').textContent=settings.rg==='off'?'已关闭响度调整':Number.isFinite(db)?
        '标签 '+db!.toFixed(1)+' dB · 峰值保护后 '+(20*Math.log10(gainFor(info,settings.rg,settings.eq))).toFixed(1)+' dB':
        '当前歌曲未提供对应的响度标签。'
      select('gainMode').value=settings.rg
      byId('deviceName').textContent=deviceName
      input('separate').checked=separate
      input('separate').disabled=!device
      for(const [idx,v] of settings.eq.entries()){
        const slider=input('eq'+idx)
        slider.value=String(v)
        slider.setAttribute('aria-valuetext',v+' dB')
        fillRange(slider)
        byId('value'+idx).textContent=(v>0?'+':'')+v
      }
      input('level').value=volume.value
      input('level').setAttribute('aria-valuetext',volume.value+'%')
      fillRange(input('level'))
      byId('loudness').textContent=volume.value+'%'
    }
  }
  function persist() {
    settings.volume=Number(volume.value)
    try {
      if(separate && device) localStorage.setItem('reprise.device.'+device,JSON.stringify(settings))
      else {
        localStorage.setItem('reprise.rg',settings.rg)
        localStorage.setItem('reprise.volume',String(settings.volume))
        localStorage.setItem('reprise.eq',JSON.stringify(settings.eq))
      }
    } catch {message('音量和音效仅本次有效。')}
  }
  function route(key:string,name:string) {
    device=key;deviceName=name||'系统默认输出'
    const global=stored('',initial)
    const local='reprise.device.'+key
    try {separate=!!key && !!localStorage.getItem(local)} catch {separate=false}
    settings=separate?stored(local,global):global
    apply()
  }
  const audio=ctx as AudioContext&{setSinkId?:(id:string)=>Promise<void>;sinkId?:string}
  async function outputs() {
    const list=select('outputDevice')
    if(!list)return
    list.replaceChildren(new Option('系统默认',''))
    const devices=await navigator.mediaDevices?.enumerateDevices().catch(()=>[])??[]
    let n=0
    for(const d of devices) if(d.kind==='audiooutput' && d.deviceId && !['default','communications'].includes(d.deviceId))
      list.append(new Option(d.label||'输出设备 '+(++n),d.deviceId))
    list.value=typeof audio.sinkId==='string'?audio.sinkId:''
    list.disabled=typeof audio.setSinkId!=='function'||list.options.length===1
    list.onchange=async()=>{
      try {
        await audio.setSinkId!(list.value)
        route(list.value,list.selectedOptions[0].textContent||'')
      } catch {message('无法切换设备，请使用系统输出设置。');void outputs()}
    }
  }
  function show() {
    const pane=sheet('effects','音效与输出',`
      <div class="formLine"><label for="level">余韵音量</label><output id="loudness"></output></div>
      <input type="range" id="level" class="range" min="0" max="100" aria-label="独立音量">
      <label class="formLine">ReplayGain<select id="gainMode">
        <option value="off">关闭</option><option value="track">单曲</option>
        <option value="album">专辑优先</option></select></label>
      <p class="fine" id="gainReadout"></p>
      <div class="formLine"><h3>五段均衡器</h3><button id="flat">恢复平直</button></div>
      <div class="eqFields"></div>
      <div id="routeControls"><label class="formLine">播放设备<select id="outputDevice" aria-label="输出设备"></select></label></div>
      <p id="deviceName" class="fine"></p>
      <label class="check"><input id="separate" type="checkbox">为此设备单独记住音量和均衡器</label>
      <p class="fine">专辑标签缺失时使用单曲值。为防突增，峰值未知时不放大，均衡器提升会预留余量。</p>`)
    const wrap=pane.body.querySelector('.eqFields')!
    bands.forEach((hz,i)=>{
      const row=document.createElement('label')
      row.innerHTML='<span>'+hz+' Hz</span><input type="range" id="eq'+i+'" min="-12" max="12" step="1"><output id="value'+i+'"></output>'
      wrap.append(row)
      input('eq'+i).setAttribute('aria-label',hz+' Hz')
      input('eq'+i).oninput=()=>{settings.eq[i]=Number(input('eq'+i).value);apply();persist()}
    })
    byId('flat').onclick=()=>{settings.eq=initial.eq.map(()=>0);apply();persist()}
    input('level').oninput=()=>{settings.volume=Number(input('level').value);apply();persist()}
    input('separate').onchange=()=>{
      separate=input('separate').checked
      if(separate)persist()
      else {
        try{localStorage.removeItem('reprise.device.'+device)}catch{}
        route(device,deviceName)
      }
    }
    select('gainMode').onchange=()=>{
      settings.rg=select('gainMode').value as Sound['rg'];apply();persist()
    }
    if(android)byId('routeControls').hidden=true
    if(android||windows)pane.body.append(action('选择系统输出设备','headphones',()=>sendHost('output'),'outputSettings'))
    if(!android)void outputs()
    apply()
  }
  window.addEventListener('reprise-eq',show)
  window.addEventListener('reprise-settings',()=>route(device,deviceName))
  navigator.mediaDevices?.addEventListener('devicechange',()=>void outputs())
  onHost(command=>{
    if (command.startsWith('route:')) {
      const id=command.slice(6,126)
      if (device!==id)route(id,id)
    }
  })
  apply()
  return {set:(d:Details)=>{info=d;apply()},persist}
}
