type Reply={additionalData?:{repriseSlots?:number};getBuffer:()=>ArrayBuffer}
type Host={
  postMessage:(message:string)=>void
  releaseBuffer?:(buffer:ArrayBuffer)=>void
  addEventListener:{
    (name:'sharedbufferreceived',handler:(e:Reply)=>void):void
    (name:'message',handler:(e:MessageEvent)=>void):void
  }
}
type Request={slot:number;count:number;finish:(bytes?:Uint8Array<ArrayBuffer>)=>void}

const env=globalThis as unknown as {repriseParts?:boolean;chrome?:{webview?:Host}}
const block=1048576
const pending=new Map<number,Request>()
let pool:ArrayBuffer|undefined
let owners:number[]=[]
let ticket=0,installed=false,disabled=false

function available() {
  if(env.repriseParts && globalThis.location?.origin==='https://reprise.invalid')return env.chrome?.webview
}

function listen(host:Host) {
  host.addEventListener('message',e=>{
    if(typeof e.data!=='string' || !e.data.startsWith('part'))return
    const [type,id,value,length]=e.data.split(':')
    const request=pending.get(Number(id))
    if(!request)return
    const {slot,count,finish}=request
    if(type==='partError')return finish()
    try {
      if(type==='partReady') {
        if(!pool || slot<0 || slot!==Number(value) || count!==Number(length))return finish()
        // Never expose read-only bytes to a decoder or in-place NCM transform.
        finish(new Uint8Array(pool,slot*block,count).slice())
      } else if(type==='partText' && slot<0) {
        const raw=atob(value)
        if(raw.length!==count)return finish()
        const bytes=new Uint8Array(count)
        for(let i=0;i<count;i++)bytes[i]=raw.charCodeAt(i)
        finish(bytes)
      }
    } catch {finish()}
  })
  installed=true
  if(!host.releaseBuffer)return
  host.addEventListener('sharedbufferreceived',e=>{
    const slots=e.additionalData?.repriseSlots
    if(typeof slots!=='number')return
    const buffer=e.getBuffer()
    if(pool || !Number.isInteger(slots) || slots<1 || slots>24 || buffer.byteLength!==slots*block) {
      host.releaseBuffer?.(buffer)
      return
    }
    pool=buffer
    owners=new Array(slots).fill(0)
    globalThis.addEventListener?.('pagehide',()=>{
      pool=undefined
      owners=[]
      host.releaseBuffer?.(buffer)
    },{once:true})
  })
  host.postMessage('parts:init')
}

// Negotiate before loading the library, while the page is still quiet.
// Ordinary messages carry the bytes until the shared mapping becomes ready.
const initial=available()
if(initial)try {listen(initial)} catch {disabled=!installed}

export async function windowsPart(id:string,offset:number,count:number,signal?:AbortSignal):
  Promise<Uint8Array<ArrayBuffer>|undefined> {
  const host=available()
  if(!host || disabled || pending.size>=24)return
  signal?.throwIfAborted()
  if(!installed) {
    try {listen(host)} catch {if(!installed){disabled=true;return}}
  }
  return new Promise((resolve,reject)=>{
    const key=++ticket,slot=owners.indexOf(0)
    if(slot>=0)owners[slot]=key
    const timeout=setTimeout(()=>finish(),3000)
    const abort=()=>{clear();reject(signal!.reason)}
    function clear() {
      clearTimeout(timeout)
      signal?.removeEventListener('abort',abort)
      pending.delete(key)
      if(slot>=0 && owners[slot]===key)owners[slot]=0
    }
    function finish(bytes?:Uint8Array<ArrayBuffer>) {
      clear()
      resolve(bytes)
    }
    pending.set(key,{slot,count,finish})
    signal?.addEventListener('abort',abort,{once:true})
    try {host.postMessage('part:'+key+':'+id+':'+offset+':'+count+':'+slot)}
    catch {finish()}
  })
}
