import {CustomSource,Input,MP4} from 'mediabunny'
import type {AudioSource} from './file-access.ts'

// codec is the actual stsd FourCC. format is the demuxer's optional
// interpretation (e.g. mp4a + esds -> aac). The two are not interchangeable.
export type Mp4Track={id:number;codec:string;format?:string;channels:number;rate:number;duration?:number}
export type Mp4Info={tracks:Mp4Track[];vivid:boolean}

export class VideoFile extends Error {
  constructor(){super('这份 MP4 带有视频轨，已跳过。请选择纯音频文件。')}
}

export function mp4Label(mp4?:Mp4Info) {
  if(mp4?.vivid)return '臻音全景声 · AV3A'
  const first=mp4?.tracks[0]
  if(!first)return 'M4A'
  const name=first.format||first.codec
  return name==='eac3'?'E-AC-3':name==='ac3'?'AC-3':name==='mp4a'?'M4A':name.toUpperCase()
}

// The standalone package defines this flag in the same script. Source
// tools can still inspect AV3A files without instantiating the decoder.
declare const VIVID_WASM:string
const bundled=typeof VIVID_WASM==='undefined'||VIVID_WASM.length>0
export const unsupportedMp4=(mp4?:Mp4Info)=>!!mp4 && !mp4.tracks.some(t=>
  t.codec!=='enca' && (t.codec==='av3a'?bundled:t.format||t.codec==='alac'||t.codec==='mp4a'))

// The same seekable source works for clear files and NCM's inner byte range.
// Don't scan mdat for strings, decode audio or compute packet statistics just
// to index a song. Inspect all sound tracks so a compatible alternate survives.
export async function inspectMp4(source:AudioSource,signal?:AbortSignal):Promise<Mp4Info> {
  signal?.throwIfAborted()
  let readFailed=false
  const input=new Input({formats:[MP4],source:new CustomSource({
    getSize:()=>source.size,
    prefetchProfile:'fileSystem',maxCacheSize:1024*1024,
    read:async(from,to)=>{
      if(to-from>16*1024*1024)throw new Error('音轨索引过大。')
      try {return await source.read(from,to,signal)}
      catch(error){readFailed=true;throw error}
    }
  })})
  try {
    if((await input.getVideoTracks()).length)throw new VideoFile()
    const tracks:Mp4Track[]=[]
    for(const t of await input.getAudioTracks()) {
      signal?.throwIfAborted()
      const internal=await t.getInternalCodecId()
      if(typeof internal!=='string')continue
      const codec=internal.toLowerCase()
      const duration=await t.getDurationFromMetadata()
      tracks.push({id:t.id,codec,format:await t.getCodec()??undefined,
        channels:await t.getNumberOfChannels(),rate:await t.getSampleRate(),
        duration:duration && Number.isFinite(duration) && duration>0?duration:undefined})
    }
    signal?.throwIfAborted()
    return {tracks,vivid:tracks.some(t=>t.codec==='av3a')}
  } catch(error) {
    signal?.throwIfAborted()
    // A revoked grant or lost drive is an I/O failure, not an unknown codec.
    if(readFailed||error instanceof VideoFile)throw error
    return {tracks:[],vivid:false}
  } finally {input.dispose()}
}
