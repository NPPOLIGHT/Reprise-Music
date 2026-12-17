import {test} from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {parseNcm} from 'ncmdump-js'
import {demoWrapper} from './album-fixtures.mjs'
import {fileSource,fingerprint} from '../src/file-access.ts'
import {inspectFile} from '../src/media.ts'
import {openNcm,InvalidNcm} from '../src/ncm.ts'
import {indexAlbums} from '../src/albums.ts'
import {playable,portableEntries} from '../src/catalog.ts'
import {wavText} from '../src/tracks.ts'

const entry=bytes=>portableEntries([new File([bytes],'01.NCM')])[0]
test('NCM playback is seekable at arbitrary offsets and identity stays on the original file',async()=>{
  const bytes=demoWrapper(0,Buffer.from([255,216,5,9,15,255,217]))
  const file=entry(bytes)
  const original=readFileSync(new URL('../assets/tide.mp3',import.meta.url))
  const raw=fileSource(file)
  const ranges=[]
  const opened=await openNcm({...raw,read:(a,b,s)=>{ranges.push([a,b]);return raw.read(a,b,s)}})
  assert.equal(opened.kind,'MP3')
  assert.equal(opened.size,original.length)
  assert.ok(ranges.every(([a,b])=>b-a<=4096))
  const rangesToTest=[[17,802],[255,773],[256,513],[0,2],[0,0],[original.length-401,original.length]]
  await Promise.all(rangesToTest.map(async ([a,b])=>{
    assert.deepEqual(Buffer.from(await opened.read(a,b)),original.subarray(a,b))
  }))
  assert.deepEqual(Buffer.from(await opened.read(0,opened.size)),Buffer.from(parseNcm(bytes).audio))
  await assert.rejects(opened.read(-1,12),RangeError)
  await assert.rejects(opened.read(0,opened.size+1),RangeError)
  await assert.rejects(opened.read(0,4,AbortSignal.abort()),{name:'AbortError'})
  await assert.rejects(openNcm(raw,AbortSignal.abort()),{name:'AbortError'})
  assert.equal((await opened.artwork()).size,7)
  const {codec,info}=await inspectFile(file,true)
  assert.equal(info.album,'暮色航线')
  assert.equal(info.artist,'余韵')
  assert.equal(info.release,'netease:12345678')
  assert.ok(info.duration>60)
  assert.equal(playable({...file,codec}),true)
  assert.notEqual(await fingerprint(file),await fingerprint(entry(original)))
  assert.deepEqual(Buffer.from(await file.file.arrayBuffer()),bytes)
})
test('optional damaged tags and missing art do not block audio, malformed wrappers stay unplayable',async()=>{
  const bytes=demoWrapper(1,undefined,{broken:true})
  const input=await openNcm(fileSource(entry(bytes)))
  assert.equal(input.kind,'MP3')
  assert.equal(await input.artwork(),undefined)
  assert.deepEqual(input.tags,{})
  for(const b of [bytes.subarray(0,6),bytes.subarray(0,64),bytes.subarray(0,96),new Uint8Array(512),
      demoWrapper(2,undefined,{data:Buffer.alloc(128)})]){
    await assert.rejects(openNcm(fileSource(entry(b))),InvalidNcm)
  }
  const bad=bytes.slice(0,512)
  bad.writeUInt32LE(0xffffffff,10)
  await assert.rejects(openNcm(fileSource(entry(bad))),InvalidNcm)
})
test('local albums preserve disc ordering and prevent false same-title or unknown merges',()=>{
  const row={album:'相册',artist:'甲',name:'曲名'}
  const rows=[{...row,id:'a',release:'r',discNumber:2,trackNumber:1},
    {...row,id:'b',release:'r',artist:'乙',trackNumber:3},
    {...row,id:'c',trackNumber:1},{...row,id:'d',artist:'丙'},
    {id:'e',name:'独立录音'},{id:'f',name:'录音',album:'未知专辑'}]
  const albums=indexAlbums(rows)
  assert.equal(albums.groups.size,4)
  assert.deepEqual(albums.of(rows[0]).tracks.map(t=>t.id),['c','b','a'])
  assert.deepEqual(rows.map(t=>t.id),['a','b','c','d','e','f'])
  assert.equal(albums.of(rows[4]).title,'独立录音')
  assert.notEqual(albums.of(rows[4]),albums.of(rows[5]))
  const collisions=indexAlbums([...rows,{...row,id:'g',release:'s'}])
  assert.equal(collisions.of(rows[2]).tracks.length,1)
})
test('legacy WAV labels and same-name picture sidecars work without rewriting music tags',()=>{
  assert.equal(wavText(Buffer.from('松本文紀').toString('latin1')),'松本文紀')
  assert.equal(wavText('Björk'),'Björk')
  assert.equal(wavText('晴天'),'晴天')
  const image=new File(['art'],'Paper.JPEG')
  const files=portableEntries([new File(['a'],'Paper.ncm'),image,new File(['b'],'River.mp3')])
  assert.equal(files.length,2)
  assert.equal(files[0].coverFile,image)
  assert.equal(files[1].coverFile,undefined)
})
