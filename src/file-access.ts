import { windowsPart } from './windows-part.ts'
import { sha256 } from '@noble/hashes/sha2.js'
import { trackKey, type FileLoop } from './tracks.ts'
import type { Entry } from './loader.ts'

export const BLOCK=1024*1024
export function filename(e:Entry) { return e.filename ?? e.file?.name ?? e.name+'.'+(e.kind??'mp3').toLowerCase() }
export function isDigest(k:unknown):k is string {
  return typeof k==='string' && /^reprise\.v1\.([0-9a-f]{64}|tide|glass|metro)$/.test(k)
}

function sourceId(entry:Entry) {
  if (!entry.localRef || !/^[0-9a-f]{64}$/.test(entry.localRef) ||
      !['https://reprise.invalid','https://appassets.androidplatform.net'].includes(location.origin))
    throw new Error('请重新添加文件或重新连接文件夹。')
  return entry.localRef
}

// Cancel sibling requests on failure. Some file providers ignore abort
// while waiting for a response, so settle our caller independently as well.
export async function boundedRead<T>(signal:AbortSignal|undefined,read:(s:AbortSignal)=>Promise<T>,timeout=15000) {
  signal?.throwIfAborted()
  const owner=new AbortController()
  let fail!:(error:unknown)=>void
  const cancelled=new Promise<never>((_,reject)=>{fail=reject})
  const abort=()=>fail(signal?.reason)
  signal?.addEventListener('abort',abort,{once:true})
  const timer=setTimeout(()=>fail(new Error('读取音频超时，请检查设备连接后重试。')),timeout)
  try {
    return await Promise.race([read(owner.signal),cancelled])
  } catch(error) {
    owner.abort()
    throw error
  } finally {
    clearTimeout(timer)
    signal?.removeEventListener('abort',abort)
  }
}

export async function readRange(e:Entry,start:number,end:number,signal?:AbortSignal):Promise<Uint8Array<ArrayBuffer>> {
  signal?.throwIfAborted()
  const size=e.file?.size??e.size??0
  if (start<0||end>size||end<start||!Number.isSafeInteger(start)||!Number.isSafeInteger(end))
    throw new Error('文件长度已改变，请刷新曲库。')
  if (e.file) {
    const bytes=new Uint8Array(await boundedRead(signal,()=>e.file!.slice(start,end).arrayBuffer()))
    signal?.throwIfAborted()
    if(bytes.length!==end-start) throw new Error('文件长度已改变，请刷新曲库。')
    return bytes
  }
  const id=sourceId(e)
  const part=async(pos:number,signal:AbortSignal)=>{
    const count=Math.min(BLOCK,end-pos)
    const bytes=await windowsPart(id,pos,count,signal)
    if(bytes)return bytes
    signal.throwIfAborted()
    const res=await fetch('/part/'+id+'?offset='+pos+'&count='+count,{signal,cache:'no-store'})
    if (!res.ok) throw new Error('无法读取文件。请重新连接设备或授权文件夹。')
    const chunk=new Uint8Array(await res.arrayBuffer())
    if (chunk.length!==count) throw new Error('音频已变化，刷新曲库后再播放。')
    return chunk
  }
  // A single bridge response already owns its ArrayBuffer. Do not allocate
  // and copy another buffer for each header window or streamed audio block.
  if(end>start && end-start<=BLOCK) {
    const bytes=await boundedRead(signal,s=>part(start,s))
    signal?.throwIfAborted()
    return bytes
  }
  const result=new Uint8Array(end-start)
  // Small bounded batches reduce WebView2 round trips on FLAC seeks. SAF
  // providers can be sequential streams, so do not fan out reads on Android.
  const batch=location.origin==='https://reprise.invalid'?3:1
  for(let pos=start;pos<end;pos+=batch*BLOCK) {
    signal?.throwIfAborted()
    const chunks=await boundedRead(signal,s=>{
      const jobs=[]
      for(let i=0;i<batch && pos+i*BLOCK<end;i++)jobs.push(part(pos+i*BLOCK,s))
      return Promise.all(jobs)
    })
    signal?.throwIfAborted()
    chunks.forEach((chunk,i)=>result.set(chunk,pos+i*BLOCK-start))
  }
  return result
}

// A decoder can see a different byte range than the physical file. Fingerprints
// and sidecars always use the original Entry, never this playback-only view.
export type AudioSource={
  size:number;kind:string;file?:File
  read:(start:number,end:number,signal?:AbortSignal)=>Promise<Uint8Array<ArrayBuffer>>
}

export function fileSource(e:Entry):AudioSource {
  return {size:e.file?.size??e.size??0,kind:e.kind??'',file:e.file,
    read:(start,end,signal)=>readRange(e,start,end,signal)}
}

// Fetch two windows of the supplied source in one WebView2 round trip.
// For playback this is the inner audio, after any NCM picture slot.
// Every caller owns its output and may mutate it.
export async function preload(source:AudioSource,signal?:AbortSignal):Promise<AudioSource> {
  const {size}=source
  const left=Math.min(size,BLOCK),right=Math.max(left,size-65536)
  const [head,tail]=await boundedRead(signal,s=>Promise.all([source.read(0,left,s),
    right<size?source.read(right,size,s):new Uint8Array()]))
  signal?.throwIfAborted()
  return {...source,read:async(start,end,s)=>{
    s?.throwIfAborted()
    if(!Number.isSafeInteger(start)||!Number.isSafeInteger(end)||start<0||end>size||start>end)
      throw new RangeError('文件读取超出范围')
    if(end<=left)return head.slice(start,end)
    if(start>=right)return tail.slice(start-right,end-right)
    if(start>=left && end<=right)return source.read(start,end,s)
    const output=new Uint8Array(end-start)
    if(start<left)output.set(head.subarray(start))
    const a=Math.max(left,start), b=Math.min(right,end)
    if(a<b)output.set(await source.read(a,b,s),a-start)
    if(end>right)output.set(tail.subarray(0,end-right),right-start)
    s?.throwIfAborted()
    return output
  }}
}

// music-metadata's BlobTokenizer needs only size/type and slice(...).arrayBuffer().
// Coalesce the many tiny reads of ID3/Vorbis headers without reading the song.
export function tagSource(e:AudioSource,signal?:AbortSignal):Blob {
  if (e.file) return e.file
  const mime:Record<string,string>={MP3:'audio/mpeg',FLAC:'audio/flac',WAV:'audio/wav',
    OGG:'audio/ogg',OGA:'audio/ogg',OPUS:'audio/ogg',M4A:'audio/mp4',AAC:'audio/aac'}
  const size=e.size??0
  let begin=-1,cache:Uint8Array<ArrayBuffer>=new Uint8Array()
  const slice=(start=0,end=size)=>({arrayBuffer:async()=>{
    if (start<begin || begin<0 || end>begin+cache.length) {
      if (end-start>12*BLOCK) throw new Error('跳过超大标签')
      begin=Math.max(0,Math.min(start,size-64*1024))
      cache=await e.read(begin,Math.min(size,Math.max(end,begin+64*1024)),signal)
    }
    return cache.slice(start-begin,end-begin).buffer
  }})
  return {size,type:mime[e.kind??'']??'',slice} as unknown as Blob
}

export async function fingerprint(e:Entry,signal?:AbortSignal) {
  if (e.demo) return 'reprise.v1.'+e.demo
  if (!e.file) {
    return boundedRead(signal,async s=>{
      const result=await fetch('/digest/'+sourceId(e),{signal:s,cache:'no-store'})
      const text=(await result.text()).trim()
      if (!result.ok || !/^[a-f0-9]{64}$/.test(text)) throw new Error('读取摘要失败，请检查文件权限。')
      return 'reprise.v1.'+text
    },120000)
  }
  if (e.file.size<16*BLOCK && globalThis.crypto?.subtle) return trackKey(await boundedRead(signal,()=>e.file!.arrayBuffer()))
  const hash=sha256.create()
  for(let offset=0;offset<e.file.size;offset+=BLOCK) {
    hash.update(await readRange(e,offset,Math.min(e.file.size,offset+BLOCK),signal))
  }
  return 'reprise.v1.'+Array.from(hash.digest(),n=>n.toString(16).padStart(2,'0')).join('')
}

// RIFF metadata sometimes follows several gigabytes of samples.
export async function largeWavLoop(e:Entry,signal?:AbortSignal,source=fileSource(e)):Promise<FileLoop|undefined> {
  if (e.kind!=='WAV') return
  const length=e.size??e.file?.size??0
  let rate=0, a=-1,b=-1
  for(let pos=12,i=0;pos+8<=length && i<2048;i++) {
    const bytes=await source.read(pos,Math.min(pos+68,length),signal)
    const view=new DataView(bytes.buffer)
    const id=view.getUint32(0),size=view.getUint32(4,true)
    if (pos+8+size>length) break
    if (id===0x666d7420 && size>=16) rate=view.getUint32(12,true)
    if (id===0x736d706c && size>=60 && view.getUint32(36,true)>0 && view.getUint32(48,true)===0) {
      a=view.getUint32(52,true);b=view.getUint32(56,true)+1
    }
    if (a>=0 && b>a && rate>0) return {a,b,rate}
    pos+=8+size+(size&1)
  }
}
