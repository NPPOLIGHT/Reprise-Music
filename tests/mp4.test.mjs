import {test} from 'node:test'
import assert from 'node:assert/strict'
import {BufferTarget,EncodedPacket,EncodedAudioPacketSource,EncodedVideoPacketSource,Output,Mp4OutputFormat} from 'mediabunny'
import {Catalog,playable,portableEntries,registered} from '../src/catalog.ts'
import {fileSource} from '../src/file-access.ts'
import {inspectMp4,mp4Label,VideoFile} from '../src/mp4.ts'
import {inspectFile} from '../src/media.ts'
import {demoWrapper} from './album-fixtures.mjs'

// Synthetic ISO-BMFF tracks test demuxing only. There is no real audio or
// video. Replace the writer's AAC descriptors with other sample entries.
async function container(...types) {
  const target=new BufferTarget()
  const out=new Output({format:new Mp4OutputFormat(),target})
  const sources=types.filter(t=>t!=='vide').map(()=>{
    const source=new EncodedAudioPacketSource('aac')
    out.addAudioTrack(source)
    return source
  })
  const video=types.includes('vide')?new EncodedVideoPacketSource('avc'):null
  if(video)out.addVideoTrack(video)
  await out.start()
  for(const source of sources)await source.add(new EncodedPacket(Buffer.from('av3a'), 'key',0,1024/44100),{
    decoderConfig:{codec:'mp4a.40.2',sampleRate:44100,numberOfChannels:2,description:new Uint8Array([0x12,0x10])}
  })
  await video?.add(new EncodedPacket(new Uint8Array([0,0,0,1,0x65]),'key',0,.04),{
    decoderConfig:{codec:'avc1.42001e',codedWidth:16,codedHeight:16,description:new Uint8Array([1,66,0,30,255,224,0])}
  })
  await out.finalize()
  const bytes=Buffer.from(target.buffer)
  let from=0
  for(const type of types.filter(t=>t!=='vide')) {
    const pos=bytes.indexOf('mp4a',from)
    const esds=bytes.indexOf('esds',pos)
    assert.ok(pos>=0 && esds>pos)
    if(type!=='mp4a') {
      bytes.write(type,pos)
      bytes.write('free',esds)
    }
    if(type==='av3a')bytes.writeUInt16BE(12,pos+20)
    from=esds+4
  }
  return bytes
}
const entry=(data,name)=>portableEntries([new File([data],name,{lastModified:1})])[0]

test('NCM, M4A and MP4 expose sound-track IDs, AV3A and the compatible AAC track',async()=>{
  const bytes=await container('av3a','mp4a')
  const wrapped=demoWrapper(0,undefined,{data:bytes,tags:{format:'flac'}})
  for(const file of [entry(wrapped,'A.NCM'),entry(bytes,'B.m4a'),entry(bytes,'C.mp4')]) {
    const {mp4,source,info,codec}=await inspectFile(file,false)
    assert.equal(mp4.vivid,true)
    assert.equal(mp4Label(mp4),'臻音全景声 · AV3A')
    assert.deepEqual(mp4.tracks.map(t=>[t.id,t.codec,t.format,t.channels,t.rate]),[
      [1,'av3a',undefined,12,44100],[2,'mp4a','aac',2,44100]
    ])
    assert.equal(info.channels,12)
    assert.equal(info.sourceRate,44100)
    assert.ok(info.duration>0)
    assert.equal(source.kind,file.kind==='MP4'?'MP4':'M4A')
    if(file.kind==='NCM') {
      assert.equal(codec,'M4A')
      assert.equal(info.title,'潮汐之外')
    }
    const loaded=await inspectFile({...file,codec,mp4},true,undefined,true)
    assert.equal(loaded.mp4,mp4)
    assert.deepEqual(Buffer.from(await loaded.source.read(450,650)),bytes.subarray(450,650))
  }
})

test('AAC, ALAC and E-AC-3 do not become Audio Vivid from text in mdat or an NCM tag',async()=>{
  for(const [codec,label] of [['mp4a','AAC'],['alac','ALAC'],['ec-3','E-AC-3']]) {
    const data=await container(codec)
    assert.ok(data.includes('av3a'))
    const file=entry(demoWrapper(0,undefined,{data,tags:{format:'av3a'}}),'sample.ncm')
    const {mp4}=await inspectFile(file,false)
    assert.equal(mp4.vivid,false)
    assert.equal(mp4Label(mp4),label)
  }
})

test('unknown MP4 audio is skipped, revoked and aborted reads remain distinct',async()=>{
  const file=entry(await container('zzzz'),'sample.m4a')
  const source=fileSource(file)
  const mp4=await inspectMp4(source)
  assert.equal(playable({...file,mp4}),false)
  await assert.rejects(inspectMp4(source,AbortSignal.abort()),{name:'AbortError'})
  await assert.rejects(inspectMp4({...source,read:async()=>{throw new Error('disconnected')}}),/disconnected/)
})

test('MP4 is explicit only and a video track disqualifies even an MP4 with sound',async()=>{
  const file=entry(await container('mp4a','vide'),'movie.MP4')
  await assert.rejects(inspectFile(file,false),VideoFile)
  Object.defineProperty(file.file,'webkitRelativePath',{value:'Music/movie.MP4'})
  assert.equal(portableEntries([file.file]).length,0)
  const item={name:'movie.mp4',id:'a'.repeat(64),size:123}
  assert.equal(registered([item]).length,1)
  assert.equal(registered([{...item,root:'Music'}]).length,0)
})

test('upgrade re-probes unknown NCM and M4A once, preserving keys and other audio',async()=>{
  const data=await container('av3a')
  const items=[entry(demoWrapper(0,undefined,{data}),'unknown.ncm'),entry(data,'music.m4a'),
    entry(Buffer.alloc(48),'indexed.ncm'),entry(Buffer.alloc(48),'song.flac')]
  // Exercise the real index loop without browser storage in the Node runner.
  const entries=new Map(items.map((e,i)=>[e.id,{...e,key:'digest'+i,tagVersion:2,codec:i===2?'FLAC':undefined}]))
  const catalog=Object.assign(Object.create(Catalog.prototype),{entries,hidden:new Set()})
  const {report,selected}=await catalog.index(items,'folder')
  assert.equal(report.updated,2)
  assert.equal(report.unchanged,2)
  assert.deepEqual(selected.map(e=>e.key),items.map((_,i)=>'digest'+i))
  assert.deepEqual(selected.map(e=>!!e.mp4?.vivid),[true,true,false,false])
  const again=await catalog.index(items,'folder')
  assert.equal(again.report.unchanged,4)
  const movie=entry(await container('mp4a','vide'),'movie.mp4')
  const skipped=await catalog.index([movie],'add')
  assert.equal(skipped.report.failed,1)
  assert.equal(catalog.all.length,4)
})
