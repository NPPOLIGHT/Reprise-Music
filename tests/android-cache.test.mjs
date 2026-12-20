import {test} from 'node:test'
import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {demoWrapper} from './album-fixtures.mjs'

test('Android reuses bounded NCM metadata and verifies file access on PCM hits',async t=>{
  globalThis.location=new URL('https://appassets.androidplatform.net')
  t.after(()=>{delete globalThis.location})
  const {recentDetails}=await import('../src/media.ts')
  const {loadTrack}=await import('../src/loader.ts')
  const picture=Buffer.alloc(96*1024)
  picture.set([255,216,255])
  const raw=demoWrapper(0,picture)
  const id=createHash('sha256').update(raw).digest('hex')
  const entry={id,localRef:id,key:'reprise.v1.'+id,modified:5,size:raw.length,kind:'NCM',codec:'MP3'}
  let granted=true
  const calls=[]
  t.mock.method(globalThis,'fetch',async path=>{
    const url=new URL(path,location)
    assert.equal(url.pathname,'/part/'+id)
    const pos=Number(url.searchParams.get('offset')),n=Number(url.searchParams.get('count'))
    calls.push(n)
    return granted?new Response(raw.subarray(pos,pos+n)):new Response(null,{status:404})
  })
  const signal=new AbortController().signal
  const data={sampleRate:48000,length:48000,numberOfChannels:1,duration:1,getChannelData:()=>new Float32Array(48000)}
  const ctx={sampleRate:48000,decodeAudioData:async()=>data}
  const first=await loadTrack(entry,ctx,signal,true)
  await Promise.all([first.details,first.artwork])
  const bytes=calls.reduce((a,b)=>a+b,0)
  const num=calls.length
  assert.equal(first.info.cover.size,picture.length)
  assert.equal(calls.filter(n=>n===picture.length).length,1)
  assert.equal(recentDetails(entry).cover,first.info.cover)
  assert.equal(recentDetails({...entry,modified:6}),undefined)
  assert.equal(recentDetails({...entry,size:raw.length+1}),undefined)
  assert.equal(recentDetails({...entry,coverRef:id+':0'}),undefined)
  assert.equal(recentDetails({...entry,missing:true}),undefined)
  calls.length=0
  const replay=await loadTrack(entry,ctx,signal,true)
  assert.equal(replay.data,first.data)
  assert.equal(replay.info.cover,first.info.cover)
  assert.deepEqual(calls,[1])
  t.diagnostic('NCM fixture including tags and cover, cold '+num+' requests / '+bytes+' bytes, PCM hit 1 request / 1 byte')
  granted=false
  await assert.rejects(loadTrack(entry,ctx,signal,true),/无法读取文件/)
  granted=true
  const now=Date.now()
  t.mock.method(Date,'now',()=>now+121000)
  assert.equal(recentDetails(entry),undefined)
})
