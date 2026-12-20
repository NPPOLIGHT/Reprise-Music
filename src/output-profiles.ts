import {bands,validCurve} from './equalizer.ts'
import {android} from './native.ts'
import {message} from './ui.ts'

export const builtIn='本机扬声器'
export const systemOutput='系统默认输出'
const prefix='reprise.device.'
const seedKey='reprise.sound.initial.v1', recent='reprise.outputs.v1'
const empty=bands.map(()=>0)

export function masterVolume() {
  try {
    const old=localStorage.getItem('reprise.volume')
    // Only RC17 Android wrote this key. Adopt its slider once, including
    // mute, then respect subsequent slider edits and settings imports.
    const direct=localStorage.getItem('reprise.direct.volume.v1')
    const prior='reprise.volume.before18'
    if(direct && /^\d{1,3}$/.test(direct) && Number(direct)<=100 && localStorage.getItem(prior)===null) {
      try {
        localStorage.setItem(prior,old??'')
        localStorage.setItem('reprise.volume',direct)
      } catch {message('无法保存原有音量，仅本次有效。')}
      return Number(direct)
    }
    if(old && Number.isFinite(Number(old)))return Math.min(100,Math.max(0,Number(old)))
  } catch {}
  return 75
}

function read(key:string,fallback:number[]) {
  try {
    const raw=JSON.parse(localStorage.getItem(key||'reprise.eq')??'null')
    const eq=key?raw?.eq:raw
    if(validCurve(eq))return eq
  } catch {}
  return fallback.slice()
}

export type RouteHint='headphones'|'external'

// A2DP can be a speaker or a headset. Use the hardware report first,
// never an old EQ or spatial enhancement setting.
function isHeadset(id:string,name:string,hint?:RouteHint) {
  if(id===builtIn)return false
  if(hint)return hint==='headphones'
  if(/^输出 (?:3|4|22) · /.test(id))return true
  if(/音响|音箱|扬声器|外放|speakers?|sound[ -]?bar/i.test(name))return false
  return /耳机|耳麦|耳塞|headphones?|headsets?|earphones?|buds\b|pods\b/i.test(name)
}

export function profiles() {
  const hints=new Map<string,RouteHint>()
  const headphones=(id:string)=>isHeadset(id,names.get(id)??id,hints.get(id))
  const cache=new Map<string,{eq:number[]}>()
  const names=new Map<string,string>()
  try {
    const records=JSON.parse(localStorage.getItem(recent)??'[]')
    if(Array.isArray(records))for(const item of records.slice(0,32)) {
      if(Array.isArray(item) && item.length===2 &&
        item.every(v=>typeof v==='string' && v.length>0 && v.length<=256))names.set(item[0],item[1])
    }
  } catch {}
  let scanned=false
  function discover() {
    if(scanned || !android)return
    scanned=true
    try {
      // Existing Android profile keys already contain the device label.
      for(let i=0,n=localStorage.length;i<n;i++) {
        const key=localStorage.key(i)??''
        if(key.startsWith(prefix)){
          const name=key.slice(prefix.length)
          if(/^(蓝牙 · |输出 \d+ · )/.test(name) && name.length<=120)names.set(name,name)
        }
      }
    } catch {}
  }
  function remember(id:string,name:string,hint?:RouteHint) {
    if(!id || (names.get(id)===name && hints.get(id)===hint))return false
    if(hint)hints.set(id,hint)
    else hints.delete(id)
    if(names.get(id)!==name) {
      names.set(id,name)
      try {localStorage.setItem(recent,JSON.stringify([...names].slice(-32)))} catch {}
    }
    return true
  }
  function get(id:string) {
    let sound=cache.get(id)
    if(!sound) {
      const defaults=read('',empty)
      sound={eq:id?read(prefix+id,read(seedKey,defaults)):defaults}
      cache.set(id,sound)
    }
    return sound
  }
  function save(id:string) {
    const {eq}=get(id)
    try {
      if(id) {
        // Preserve unrelated fields written by previous builds.
        let previous
        try {previous=JSON.parse(localStorage.getItem(prefix+id)??'null')} catch {}
        localStorage.setItem(prefix+id,JSON.stringify({...previous,eq}))
      } else {
        // A change to the default HTML output must not propagate to
        // newly discovered devices that inherited the old curve.
        if(!localStorage.getItem(seedKey))localStorage.setItem(seedKey,JSON.stringify({eq:read('',empty)}))
        localStorage.setItem('reprise.eq',JSON.stringify(eq))
      }
    } catch {message('无法保存设备均衡器，仅本次有效。')}
  }
  function forget(id:string) {
    if(!id || id===builtIn || id===systemOutput || !names.has(id))return false
    const remaining=[...names].filter(([key])=>key!==id).slice(-32)
    try {
      localStorage.setItem(recent,JSON.stringify(remaining))
      localStorage.removeItem(prefix+id)
    } catch {
      message('无法移除设备，请检查本地存储。')
      return false
    }
    hints.delete(id)
    cache.delete(id)
    names.delete(id)
    return true
  }
  return {get,save,headphones,remember,names,discover,forget,reload:()=>cache.clear()}
}
