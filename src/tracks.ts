import { cloudTags } from './ncm.ts'
import { parseBlob, selectCover } from 'music-metadata'
import { convert, type Format, type Mode, type Region } from './loop.ts'

export type FileLoop = {a:number; b:number; rate:number}
export type AlbumTags = {
  albumArtist?:string;trackNumber?:number;discNumber?:number;year?:number;release?:string
}
export type Details = AlbumTags & {
  title?:string; artist?:string; album?:string; cover?:Blob; duration?:number
  encoding?:string; sourceRate?:number; marker?:FileLoop; channels?:number
  gain?:{track?:number;album?:number;peak?:number;albumPeak?:number}
  lyrics?:string; synced?:{ms:number;text:string}[]
}

export function vorbisLoop(tags: {id:string;value:unknown}[],rate:number): FileLoop|undefined {
  const fields = new Map<string,number>()
  for (const {id,value} of tags) {
    const key = id.toUpperCase().replace(/^TXXX:/,'').replace(/[_ -]/g,'')
    if (!['LOOPSTART','LOOPEND','LOOPLENGTH'].includes(key)) continue
    if (typeof value!=='number' && typeof value!=='string') continue
    const text = String(value).trim()
    if (!/^\d+$/.test(text)) continue
    const n = Number(text)
    if (Number.isSafeInteger(n)) fields.set(key,n)
  }
  const a = fields.get('LOOPSTART')
  if (a===undefined || !rate) return
  const b = fields.get('LOOPEND') ?? (a + (fields.get('LOOPLENGTH') ?? 0))
  if (Number.isSafeInteger(b) && b>a) return {a,b,rate}
}

// RIFF stores an inclusive last frame. Internally all B points are exclusive.
// Walk only chunk headers; do not search arbitrary PCM for the string "smpl".
export function wavLoop(input:ArrayBuffer): FileLoop|undefined {
  const v = new DataView(input)
  const code = (i:number) => v.getUint32(i,false)
  const u32 = (i:number) => v.getUint32(i,true)
  if (v.byteLength<12 || code(0)!==0x52494646 || code(8)!==0x57415645) return
  const end = Math.min(u32(4)+8, v.byteLength)
  let rate = 0, loop: {a:number;b:number}|undefined
  for (let p=12; p+8<=end;) {
    const size=u32(p+4), head=p+8
    if (head+size>end) return
    if (code(p)===0x666d7420 && size>=16) rate=u32(head+4)
    if (code(p)===0x736d706c && size>=60 && !loop) {
      const count=Math.min(u32(head+28),Math.floor((size-36)/24))
      for (let k=0;k<count;k++) {
        const i=head+36+24*k
        if (u32(i+4)!==0) continue
        const a=u32(i+8), b=u32(i+12)+1
        if (b>a) { loop={a,b}; break }
      }
    }
    p = head + size + (size & 1)
  }
  if (rate && loop) return {...loop,rate}
}

export function markerRegion(tag:FileLoop|undefined, f:Format) {
  if (tag) return convert({a:tag.a,b:tag.b,fade:0},tag.rate,f)
}

// RIFF INFO does not always declare a character set. Only reinterpret legacy
// single-byte text with strong evidence of CJK, never valid Unicode tags.
export function wavText(s?:string) {
  if(!s || /[^\x00-\xff]/.test(s) || !/[\x80-\xff]{4}/.test(s))return s
  const bytes=Uint8Array.from(s,c=>c.charCodeAt(0))
  for(const encoding of ['utf-8','gb18030'])try {
    const decoded=new TextDecoder(encoding,{fatal:true}).decode(bytes)
    if(/[\u3040-\u30ff\u3400-\u9fff]{2}/.test(decoded))return decoded
  }catch{}
  return s
}

export async function metadata(file:Blob, buffer?:ArrayBuffer, details=!!buffer,artwork=details): Promise<Details> {
  const wav = buffer ? wavLoop(buffer) : undefined
  try {
    const meta = await parseBlob(file,{duration:false,skipPostHeaders:!details,skipCovers:!artwork})
    const {artist,title,picture} = meta.common
    const {duration,codec,sampleRate} = meta.format
    const art=selectCover(picture)
    let cover:Blob|undefined
    if (art && art.data.byteLength<8_000_000 && /^image\/(jpeg|jpg|png|webp)$/i.test(art.format))
      cover=new Blob([new Uint8Array(art.data)],{type:art.format})
    const tags = Object.values(meta.native).flat()
    const t=meta.common
    const timed=t.lyrics?.find(l=>l.syncText?.length && l.timeStampFormat===2)
    const lyrics=t.lyrics?.find(l=>l.text)?.text
    const synced=timed?.syncText.filter(s=>typeof s.timestamp==='number').map(s=>({ms:s.timestamp!,text:s.text}))
    const gain={track:t.replayGainTrackGain?.dB,album:t.replayGainAlbumGain?.dB,
      peak:t.replayGainTrackPeak?.ratio,albumPeak:t.replayGainAlbumPeak?.ratio}
    const marker=t.description?.find(v=>v.startsWith('163 key(')) ??
      t.comments?.find(v=>v.text?.startsWith('163 key('))?.text
    const cloud=marker?cloudTags(marker):undefined
    const text=(v?:string)=>(meta.format.container==='WAVE'||file.type==='audio/wav'?wavText(v):v)?.trim()||undefined
    const album=text(t.album)
    const albumArtist=text(t.albumArtist)
    const release=t.mbReleaseId?'mb:'+t.mbReleaseId:cloud?.release
    return {artist:text(artist)??cloud?.artist,title:text(title)??cloud?.title,album:album??cloud?.album,
      albumArtist:t.compilation?'群星':albumArtist!==album?albumArtist:undefined,release,
      trackNumber:t.trackNumber,discNumber:t.discNumber,year:t.year,
      cover,duration:duration??cloud?.duration,encoding:codec,sourceRate:sampleRate,
      channels:meta.format.numberOfChannels,gain,lyrics,synced,
      marker:wav ?? vorbisLoop(tags,sampleRate ?? 0)}
  } catch {
    // Incomplete metadata alone must not prevent a decodable track playing.
    return {marker:wav}
  }
}

export async function trackKey(data:ArrayBuffer) {
  if (!globalThis.crypto?.subtle) return ''
  const hash = await crypto.subtle.digest('SHA-256',data)
  return 'reprise.v1.'+Array.from(new Uint8Array(hash),v=>v.toString(16).padStart(2,'0')).join('')
}

export function remember(key:string,mode: Mode,selection: Region,f: Format):boolean {
  if (!key) return false
  try {
    localStorage.setItem(key,JSON.stringify({mode,selection,rate:f.sampleRate}))
    return true
  } catch { return false }
}
export function recall(key:string, format: Format): {mode:Mode; selection:Region}|undefined {
  try {
    if (!key) return
    const p = JSON.parse(localStorage.getItem(key) ?? 'null')
    if (!p || !['body','whole','once'].includes(p.mode)) return
    const selection=convert(p.selection,p.rate,format)
    if (selection) return {mode:p.mode,selection}
  } catch { /* missing or damaged preferences */ }
}
