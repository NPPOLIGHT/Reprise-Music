import {createHash} from 'node:crypto'
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {demoWrapper} from './album-fixtures.mjs'
import {BLOCK,preload} from '../src/file-access.ts'
import {openNcm} from '../src/ncm.ts'

test('head and tail share original bytes, every NCM read owns its plaintext',async()=>{
  const sample=readFileSync(new URL('../assets/tide.mp3',import.meta.url))
  const data=Buffer.concat([sample,Buffer.alloc(2*BLOCK,17)])
  const raw=demoWrapper(0,undefined,{data})
  const ranges=[]
  const source=await preload({kind:'NCM',size:raw.length,read:async(a,b)=>{
    ranges.push([a,b])
    return new Uint8Array(raw.subarray(a,b))
  }})
  assert.deepEqual(ranges,[[0,BLOCK],[raw.length-65536,raw.length]])
  const wrapped=await openNcm(source)
  for(const [a,b] of [[0,100],[0,100],[data.length-43,data.length],[0,data.length]]) {
    const chunk=await wrapped.read(a,b)
    assert.deepEqual(Buffer.from(chunk),data.subarray(a,b))
    chunk.fill(0)
  }
  assert.deepEqual(ranges.slice(2),[[BLOCK,raw.length-65536]])
  await assert.rejects(source.read(0,4,AbortSignal.abort()),{name:'AbortError'})
  await assert.rejects(source.read(0,raw.length+1),RangeError)
})

test('Windows playback checks grants on warm PCM and invalidates changed tag versions',async t=>{
  globalThis.location=new URL('https://reprise.invalid')
  t.after(()=>{delete globalThis.location})
  const {inspectFile,recentDetails,embeddedCover}=await import('../src/media.ts')
  const {loadTrack}=await import('../src/loader.ts')
  const sample=readFileSync(new URL('../assets/tide.mp3',import.meta.url))
  const ref=createHash('sha256').update(sample).digest('hex')
  const entry={id:ref,localRef:ref,key:'reprise.v1.'+ref,modified:12,size:sample.length,kind:'MP3'}
  let connected=true
  const calls=[]
  t.mock.method(globalThis,'fetch',async path=>{
    const params=new URL(path,location).searchParams
    const at=+params.get('offset'),n=+params.get('count')
    calls.push(n)
    return connected?new Response(sample.subarray(at,at+n)):new Response(null,{status:404})
  })
  const signal=new AbortController().signal
  await inspectFile(entry,false,signal)
  assert.equal(recentDetails(entry),undefined)
  await embeddedCover(entry,signal)
  assert.ok(calls.every(n=>n<BLOCK))
  assert.ok(recentDetails(entry)?.sourceRate)
  assert.equal(recentDetails({...entry,coverRef:'changed'}),undefined)
  assert.equal(recentDetails({...entry,modified:13}),undefined)
  assert.equal(recentDetails({...entry,missing:true}),undefined)
  const data={sampleRate:48000,length:48000,numberOfChannels:1,duration:1,getChannelData:()=>new Float32Array(48000)}
  const ctx={sampleRate:48000,decodeAudioData:async()=>data}
  assert.equal((await loadTrack(entry,ctx,signal)).data,data)
  calls.length=0
  assert.equal((await loadTrack(entry,ctx,signal)).data,data)
  assert.deepEqual(calls,[1])
  connected=false
  await assert.rejects(loadTrack(entry,ctx,signal),/无法读取文件/)
})
