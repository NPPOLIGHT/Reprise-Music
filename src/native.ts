import type { Entry } from './loader.ts'
import { message } from './ui.ts'

// Requests stay inside the packaged host. The portable HTML never performs
// a network fetch. Identifiers refer only to files chosen in the system picker.
export const windows=globalThis.location?.origin==='https://reprise.invalid'
export const android=globalThis.location?.origin==='https://appassets.androidplatform.net'
export const hosted=windows||android
const idPattern=/^[a-f0-9]{64}$/
export type Registered={id:string;name:string;size:number;modified?:number;root?:string;path?:string;lyrics?:boolean;cover?:string}
type WebView={postMessage:(s:string)=>void;addEventListener:(name:string,fn:(e:MessageEvent)=>void)=>void}
const bridge=(globalThis as unknown as {chrome?:{webview?:WebView}}).chrome?.webview

export function pickFiles(input:HTMLInputElement) {
  if (windows && bridge) bridge.postMessage('open')
  else input.click()
}
export function watchImports(add:(items:Registered[])=>void) {
  if (windows) bridge?.addEventListener('message',e=>{
    if (Array.isArray(e.data)) add(e.data)
    else if(typeof e.data==='string') receive(e.data)
  })
  if (android) window.addEventListener('reprise-files',e=>add((e as CustomEvent).detail))
}
export function forget(entry:Entry) {
  const id=entry.localRef
  if (!id || !idPattern.test(id)) return
  if (windows) bridge?.postMessage('forget:'+id)
  else if (android) sendHost('forget:'+id)
}
export async function libraryFiles():Promise<Registered[]> {
  if (!hosted) return []
  try {
    const files=await (await fetch('/library',{cache:'no-store'})).json()
    return Array.isArray(files)?files.filter(f=>idPattern.test(f.id)):[]
  } catch {
    throw new Error('未能读取原生曲库，已保留本机索引。')
  }
}

let mobilePort:MessagePort|undefined
const backlog:string[]=[]
const callbacks=new Set<(command:string)=>void>()
export function nativePort(port:MessagePort) {
  mobilePort=port
  for(const command of backlog.splice(0)) port.postMessage(command)
}
export function sendHost(command:string) {
  if (windows) bridge?.postMessage(command)
  if (android) {
    if (mobilePort) mobilePort.postMessage(command)
    else if (backlog.length<20) backlog.push(command)
  }
}
export function onHost(handler:(command:string)=>void) {callbacks.add(handler)}
export function receive(command:string) {
  if (command.startsWith('notice:')) message(command.slice(7))
  else for(const handler of callbacks) handler(command)
}

export function exportText(name:string,text:string) {
  const mime=name.endsWith('.json')?'application/json':name.endsWith('.csv')?'text/csv':'audio/x-mpegurl'
  const blob=new Blob([text],{type:mime+';charset=utf-8'})
  if (blob.size>12*1024*1024) { message('请缩小导出范围至 12 MiB 以内。');return }
  if (hosted) {sendHost('save:'+JSON.stringify({name,text}));return}
  const a=document.createElement('a')
  a.download=name
  a.href=URL.createObjectURL(blob)
  a.click()
  setTimeout(()=>URL.revokeObjectURL(a.href),30000)
}

export function readTextFile(accept:string,label:string,handler:(text:string,file:File)=>void|Promise<void>) {
  const picker=document.createElement('input')
  picker.type='file'
  picker.accept=accept
  picker.setAttribute('aria-label',label)
  picker.hidden=true
  document.body.append(picker)
  picker.onchange=async()=>{
    try {
      const file=picker.files?.[0]
      if(!file) return
      if(file.size>12*1024*1024) throw new Error('文件超过 12 MiB。')
      const text=decodeText(await file.arrayBuffer())
      await handler(text,file)
    } catch (e) { message(e instanceof Error?e.message:'文件读取失败。') }
    finally {picker.remove()}
  }
  picker.oncancel=()=>picker.remove()
  picker.click()
}
export function decodeText(raw:ArrayBuffer) {
  const bytes=new Uint8Array(raw)
  if(bytes[0]===255 && bytes[1]===254) return new TextDecoder('utf-16le').decode(raw)
  if(bytes[0]===254 && bytes[1]===255) return new TextDecoder('utf-16be').decode(raw)
  try {return new TextDecoder('utf-8',{fatal:true}).decode(raw)}
  catch {return new TextDecoder('gb18030').decode(raw)}
}

export async function sidecar(entry:Entry,signal?:AbortSignal) {
  if(entry.coverFile && entry.coverFile.size<=8_000_000)return entry.coverFile
  if(!entry.coverRef || !entry.localRef || !hosted || !idPattern.test(entry.localRef))return
  const res=await fetch('/cover/'+entry.localRef,{cache:'no-store',signal})
  if(res.ok) {
    const blob=await res.blob()
    if(blob.size>0&&blob.size<=8_000_000)return blob
  }
}

export async function lyricsOf(entry:Entry) {
  if (entry.lyricFile && entry.lyricFile.size<2*1024**2) return decodeText(await entry.lyricFile.arrayBuffer())
  if(entry.lyricRef && entry.localRef && hosted && idPattern.test(entry.localRef)) {
    const res=await fetch('/lyric/'+entry.localRef,{cache:'no-store'})
    if(res.ok) return decodeText(await res.arrayBuffer())
  }
  return ''
}
