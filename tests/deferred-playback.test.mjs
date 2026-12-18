import {createHash} from 'node:crypto'
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {TailPatch,analysisBuffer} from '../src/loop.ts'
import {loadTrack} from '../src/loader.ts'
import {PcmCache} from '../src/playback-cache.ts'
import {PagedAudio} from '../src/stream.ts'

class Pcm {
  constructor({sampleRate=48000,numberOfChannels=2,length=48000}={}) {
    Object.assign(this,{sampleRate,numberOfChannels,length,duration:length/sampleRate})
    this.channels=Array.from({length:numberOfChannels},(_,ch)=>
      Float32Array.from({length},(_,i)=>.6*Math.sin((ch+1)*i*.13)))
  }
  getChannelData(ch){return this.channels[ch]}
  copyFromChannel(dst,ch,offset=0){dst.set(this.channels[ch].subarray(offset,offset+dst.length))}
  copyToChannel(src,ch,offset=0){this.channels[ch].set(src,offset)}
}

test('review reads the clean tail without changing the active voice',t=>{
  globalThis.AudioBuffer=Pcm
  t.after(()=>{delete globalThis.AudioBuffer})
  const data=new Pcm()
  const dry=data.channels.map(ch=>ch.slice())
  const patch=new TailPatch()
  assert.equal(analysisBuffer(data),data)
  patch.apply(data,{a:8000,b:42000,fade:2000})
  const live=data.channels.map(ch=>ch.slice())
  assert.notDeepEqual(live,dry)
  assert.deepEqual(analysisBuffer(data).channels,dry)
  assert.deepEqual(data.channels,live)
  patch.restore()
  assert.equal(analysisBuffer(data),data)
  assert.deepEqual(data.channels,dry)
})

function track(tagged=false) {
  const pcm=readFileSync(new URL('../assets/tide.mp3',import.meta.url))
  const fields=Buffer.concat(['LOOPSTART\0'+'8000','LOOPEND\0'+'42000'].map(text=>{
    const payload=Buffer.from('\0'+text,'latin1')
    return Buffer.concat([Buffer.from('TXXX'),Buffer.from([0,0,0,payload.length,0,0]),payload])
  }))
  assert.ok(fields.length<128)
  const buffer=tagged?Buffer.concat([Buffer.from('ID3'),Buffer.from([3,0,0,0,0,0,fields.length]),fields,pcm]):pcm
  const id=createHash('sha256').update(buffer).digest('hex')
  return {id,key:'reprise.v1.'+id,file:new File([buffer],'demo.mp3',{type:'audio/mpeg'}),
    kind:'MP3',name:'Song',artist:'Band',album:'Album',seconds:1,rate:48000}
}

const ctx={sampleRate:48000,decodeAudioData:async()=>new Pcm()}
test('ordinary playback is ready before tags and two callers share the same review',async()=>{
  const entry=track()
  const signal=new AbortController().signal
  const song=await loadTrack(entry,ctx,signal,true,false)
  assert.equal(song.info.title,'Song')
  assert.equal(song.info.artist,'Band')
  assert.equal(song.info.album,'Album')
  assert.equal(song.review,undefined)
  assert.ok(song.details)
  const run=song.analyseOnDemand()
  assert.equal(run,song.analyseOnDemand())
  assert.equal(run,song.review)
  await run
  assert.equal(song.review,undefined)
  assert.equal(song.analyseOnDemand,undefined)
  assert.equal(song.fallback.source,'full')
  const reopened=await loadTrack(entry,ctx,signal,true,true)
  assert.equal(reopened.data,song.data)
  assert.equal(reopened.peaks,song.peaks)
  assert.equal(reopened.analyseOnDemand,undefined)
  await reopened.details
})

test('a late file marker takes priority, a cancelled load cannot publish it',async()=>{
  const entry=track(true)
  const controller=new AbortController()
  const old=await loadTrack(entry,ctx,controller.signal,true,true)
  assert.ok(old.review)
  controller.abort()
  await old.review
  assert.deepEqual(old.choices,[])
  assert.equal(old.note,undefined)
  const song=await loadTrack(entry,ctx,new AbortController().signal,true,true)
  assert.ok(song.review)
  await song.review
  assert.deepEqual(song.choices,[{a:8000,b:42000,fade:0,kind:'tag',strong:true}])
  assert.equal(song.fallback,undefined)
})

test('a temporary review reserves space from the PCM LRU and releases it once',()=>{
  const entry={data:{length:100,numberOfChannels:1}}
  const cache=new PcmCache(1200)
  for(const id of ['a','b','c'])cache.put(id,entry)
  assert.equal(cache.reserve(1201),undefined)
  assert.equal(cache.get('a'),entry)
  const release=cache.reserve(800)
  assert.equal(cache.get('b'),undefined)
  assert.equal(cache.get('c'),undefined)
  assert.equal(cache.get('a'),entry)
  cache.put('d',entry)
  assert.equal(cache.get('a'),undefined)
  release()
  release()
  assert.equal(cache.reserve(1201),undefined)
  for(const id of ['e','f'])cache.put(id,entry)
  assert.equal(cache.get('d'),entry)
})

test('FLAC review checks the first page and reuses the exact packet grouping',async t=>{
  const data=new Pcm()
  const {length,sampleRate,numberOfChannels,duration}=data
  const block=4608
  const bytes=new Uint8Array(42)
  const view=new DataView(bytes.buffer)
  view.setUint32(0,0x664c6143)
  view.setUint16(8,block)
  view.setUint16(10,block)
  view.setUint32(22,length)
  const slice=(offset,frames)=>{
    const part=new Pcm({length:frames})
    for(let ch=0;ch<numberOfChannels;ch++)data.copyFromChannel(part.getChannelData(ch),ch,offset)
    return part
  }
  const first=slice(0,3200)
  const stream=Object.assign(Object.create(PagedAudio.prototype),{
    sampleRate,length,numberOfChannels,duration,first:0,
    peaks:new Float32Array(2100),
    reviewSource:{size:bytes.length,read:async(a,b)=>bytes.slice(a,b)},
    page:async index=>{assert.equal(index,0);return first},
    sink:{async *buffers(){
      for(let i=0;i<length;i+=block)
        yield {timestamp:i/sampleRate,buffer:slice(i,Math.min(block,length-i))}
    }}
  })
  globalThis.AudioBuffer=Pcm
  globalThis.OfflineAudioContext=class {
    async decodeAudioData(){return data}
  }
  t.after(()=>{delete globalThis.AudioBuffer;delete globalThis.OfflineAudioContext})
  const signal=new AbortController().signal
  const pcm=await stream.decodeReview(signal)
  assert.equal(pcm.block,block)
  assert.equal(pcm.buffer,data)
  const before=await stream.overview(signal)
  const peaks=stream.peaks.slice()
  stream.peaks.fill(0)
  const after=await stream.overview(signal,pcm)
  assert.deepEqual(after,before)
  assert.deepEqual(stream.peaks,peaks)
  const start=block-85,count=1000
  assert.deepEqual((await stream.read(start,count,pcm)).channels,slice(start,count).channels)
  first.channels[1][3199]=1
  assert.equal(await stream.decodeReview(signal),undefined)
  await assert.rejects(stream.decodeReview(AbortSignal.abort()),{name:'AbortError'})
})
