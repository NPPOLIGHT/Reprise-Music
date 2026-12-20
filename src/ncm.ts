import {aesEcbDecrypt,buildKeyBox,CORE_KEY,decryptData,MODIFY_KEY} from 'ncmdump-js'
import type {AudioSource} from './file-access.ts'
import type {Details} from './tracks.ts'

const utf8=new TextDecoder()
const label="163 key(Don't modify):"
const clean=(s:unknown)=>typeof s==='string'?s.trim().slice(0,1024)||undefined:undefined

// Only take local display fields. In particular, an albumPic URL is never fetched.
export function cloudTags(text:string):Details|undefined {
  if(!text.startsWith(label) || text.length>256*1024)return
  try {
    const bytes=Uint8Array.from(atob(text.slice(label.length)),ch=>ch.charCodeAt(0))
    if(!bytes.length || bytes.length%16)return
    const data=utf8.decode(aesEcbDecrypt(MODIFY_KEY,bytes))
    if(!data.startsWith('music:'))return
    const obj=JSON.parse(data.slice(6))
    const names=Array.isArray(obj?.artist)?obj.artist.slice(0,48)
      .map((x:unknown)=>Array.isArray(x)?clean(x[0]):undefined).filter(Boolean):[]
    return {
      title:clean(obj.musicName),artist:names.join(' / ')||undefined,album:clean(obj.album),
      release:/^[1-9]\d{0,18}$/.test(String(obj.albumId))?'netease:'+obj.albumId:undefined,
      duration:Number.isFinite(obj.duration)&&obj.duration>0?obj.duration/1000:undefined
    }
  } catch { return } // Broken optional tags do not invalidate the audio.
}

export class InvalidNcm extends Error {
  constructor(){super('这份 NCM 文件不完整或格式暂不支持，请在网易云音乐中检查原文件。')}
}
export type NcmInput=AudioSource & {
  kind:'FLAC'|'MP3'|'M4A'; tags:Details
  artwork:(signal?:AbortSignal)=>Promise<Blob|undefined>
}

function sniff(bytes:Uint8Array) {
  const magic=utf8.decode(bytes.subarray(0,4))
  if(magic==='fLaC') return 'FLAC'
  // The brand identifies the container only. Inspect its sound tracks
  // separately, never trusting an optional NCM tag for the codec.
  if(utf8.decode(bytes.subarray(4,8))==='ftyp')return 'M4A'
  if(magic.startsWith('ID3') || (bytes[0]===255 && (bytes[1]&0xe6)===0xe2 &&
    (bytes[1]&0x18)!==8 && (bytes[2]&0xf0)!==0xf0 && (bytes[2]&12)!==12))return 'MP3'
  throw new InvalidNcm()
}

export async function openNcm(file:AudioSource,signal?:AbortSignal,audioOnly=false):Promise<NcmInput> {
  signal?.throwIfAborted()
  // A normal 4 KiB read may overlap the optional image. On playback,
  // first read just the smallest valid key header and follow its lengths.
  const first=await file.read(0,Math.min(file.size,audioOnly?50:4096),signal)
  if(first.length<48 || utf8.decode(first.subarray(0,8))!=='CTENFDAM')throw new InvalidNcm()
  const u32=(b:Uint8Array,i:number)=>new DataView(b.buffer,b.byteOffset,b.byteLength).getUint32(i,true)
  const n=u32(first,10)
  if(n<32 || n>2048 || n%16 || 18+n>file.size)throw new InvalidNcm()
  const header=18+n<=first.length?first:await file.read(0,18+n,signal)
  const key=aesEcbDecrypt(CORE_KEY,header.slice(14,14+n).map(v=>v^100))
  if(key.length<=17 || utf8.decode(key.subarray(0,17))!=='neteasecloudmusic')throw new InvalidNcm()

  const metaLength=u32(header,14+n)
  const artOffset=18+n+metaLength+13
  if(metaLength>1024*1024 || artOffset>file.size)throw new InvalidNcm()
  const head=artOffset<=first.length?first:await file.read(0,artOffset,signal)
  const slot=u32(head,artOffset-8),used=u32(head,artOffset-4)
  // The reserved slot determines the audio offset. A bad picture length
  // inside a valid slot does not invalidate independently verified audio.
  const start=artOffset+(slot||used)
  const size=file.size-start
  if(size<16)throw new InvalidNcm()
  const tags=metaLength && metaLength<=256*1024
    ? cloudTags(utf8.decode(head.subarray(18+n,18+n+metaLength).map(v=>v^99))) : undefined
  const artwork=async(s?:AbortSignal)=>{
    if(used<4 || used>8_000_000 || (slot && used>slot))return
    const data=await file.read(artOffset,artOffset+used,s)
    const type=data[0]===255 && data[1]===216?'image/jpeg':
      u32(data,0)===0x474e5089?'image/png':
      data.length>=12 && utf8.decode(data.subarray(8,12))==='WEBP'?'image/webp':''
    return type?new Blob([data],{type}):undefined
  }

  // Ask the library for one period. The absolute audio offset (not file offset)
  // keeps concurrent, out-of-order reads and seeks on the same byte boundary.
  const mask=new Uint8Array(256)
  decryptData(buildKeyBox(key.subarray(17)),mask)
  const read:AudioSource['read']=async(from,to,s)=>{
    s?.throwIfAborted()
    if(!Number.isSafeInteger(from)||!Number.isSafeInteger(to)||from<0||to<from||to>size)
      throw new RangeError('音频读取超出范围')
    const buf=await file.read(start+from,start+to,s)
    s?.throwIfAborted()
    for(let i=0;i<buf.length;i++)buf[i]^=mask[(from+i)&255]
    return buf
  }
  const kind=sniff(await read(0,16,signal))
  return {size,kind,read,artwork,tags:tags??{}}
}
