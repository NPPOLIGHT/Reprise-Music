import {test} from 'node:test'
import assert from 'node:assert/strict'
import {PlayOrder,move} from '../src/order.ts'
import {region,positionAt,turnsAt,totalFrames} from '../src/loop.ts'
import {active,validateProfile,mergeProfiles,profile} from '../src/profiles.ts'
import {daylight} from '../src/daily.ts'
import {parseLines,lineIndex} from '../src/lyrics.ts'
import {masterVolume,profiles,builtIn} from '../src/output-profiles.ts'
import {detailedCurve} from '../src/equalizer.ts'
import {splitPlayback} from '../src/listening.ts'
import {rollUp,statsCsv} from '../src/stat-view.ts'
import {segmentAt} from '../src/stream.ts'
import {unchanged,portableEntries} from '../src/catalog.ts'
import {parseM3u,m3uText,readBundle,commitBundle,preview} from '../src/transfer.ts'

const song='reprise.v1.'+'7'.repeat(64)
const names=['a','b','c','d']
const available=new Set(names)
const one={name:'主段',rate:44100,selection:{a:44100,b:441000,fade:2205,limit:3}}
const first={selected:'主段',presets:[one],shift:260}
const second={selected:'主段',presets:[{...one,selection:{...one.selection,a:22050}}],shift:0}
const bundle={schema:'reprise/2',songs:{[song]:second},settings:{theme:'prism'},likes:[song],lists:[{name:'循环',ids:[song]}]}

test('finite exits keep the first pass, N actual returns, then the entire outro',()=>{
  const loop={a:3000,b:8000,limit:3,fade:250}
  assert.equal(totalFrames(0,9500,loop),24500)
  assert.equal(positionAt(0,8000,loop),3000)
  assert.equal(positionAt(0,18000,loop),3000)
  assert.equal(positionAt(0,23000,loop),8000)
  assert.equal(turnsAt(24500,loop),3)
  const spans=splitPlayback({title:'曲目',artist:'歌手',id:song},{rate:1000,offset:0,loop,from:0,to:24500,endMs:Date.now()})
  assert.equal(spans.reduce((a,b)=>a+b.returns,0),3)
  for(const size of [7,191,1024,32768]) {
    let cursor=0,seam=0
    while(cursor<24500){
      const segment=segmentAt(0,cursor,9500,size,loop)
      assert.equal(segment.start,positionAt(0,cursor,loop))
      assert.ok(segment.frames>0)
      cursor+=segment.frames
      if(segment.seam)seam+=segment.frames
    }
    assert.equal(cursor,24500)
    assert.equal(seam,750)
  }
})
test('paused finite playback can resume during its final pass',()=>{
  const loop={a:500,b:1200,fade:80,limit:0}
  assert.equal(positionAt(1070,800,loop),1870)
  assert.equal(turnsAt(1870,loop),0)
  assert.equal(segmentAt(1000,150,2000,500,loop).seam,false)
  assert.equal(region(0,3000,{sampleRate:9000,length:4000},100).fade,0)
})
test('named presets retain timestamps when crossing rates',()=>{
  assert.deepEqual(active(first,{sampleRate:48000,length:640000}),{a:48000,b:480000,fade:2400,limit:3})
  const both=mergeProfiles(first,second)
  assert.equal(both.presets.length,2)
  assert.equal(both.selected,first.selected)
  assert.equal(both.shift,first.shift)
  assert.equal(mergeProfiles(first,first).presets.length,1)
  assert.equal(mergeProfiles(second,first).shift,260)
  assert.deepEqual(mergeProfiles(both,second),both)
  assert.throws(()=>validateProfile({...first,presets:[one,one]}))
  assert.throws(()=>validateProfile({...first,presets:[{...one,selection:{...one.selection,limit:1001}}]}))
})
test('migration rejects unsafe fields, previews conflicts, preserves old records and rolls back failures',()=>{
  const cache=new Map([[song,JSON.stringify({rate:one.rate,selection:one.selection,mode:'body'})]])
  globalThis.localStorage={getItem:k=>cache.get(k)??null,setItem:(k,v)=>cache.set(k,v),removeItem:k=>cache.delete(k)}
  assert.equal(profile(song).presets[0].name,'主体')
  cache.set(song,JSON.stringify(first))
  const parsed=readBundle(JSON.stringify(bundle))
  const result=preview(parsed,[{name:'song',key:song}],[{name:'循环',ids:[]}])
  assert.equal(result.matches,1);assert.equal(result.conflicts.length,2)
  const older=cache.get(song)
  const set=localStorage.setItem
  let reject=true
  localStorage.setItem=(k,v)=>{if(k==='reprise.playlists.v2'&&reject){reject=false;throw new Error('quota')};set(k,v)}
  assert.throws(()=>commitBundle(parsed,'replace',true,[]))
  assert.equal(cache.get(song),older)
  commitBundle(parsed,'keep',false,[])
  assert.equal(cache.get(song),older)
  commitBundle(parsed,'merge',true,[])
  assert.equal(profile(song).presets.length,2)
  commitBundle(parsed,'replace',false,[])
  assert.equal(profile(song).presets[0].selection.a,22050)
  assert.throws(()=>readBundle(JSON.stringify({...bundle,settings:{'reprise.record':'off'}})))
  assert.throws(()=>readBundle(JSON.stringify({...bundle,lists:[{name:'a',ids:['https://example.org/e.mp3']}]})))
  delete globalThis.localStorage
})
test('per-item migration decisions override the bulk setting without losing local playlists',()=>{
  const other=song.replaceAll('7','9')
  const cache=new Map([[song,JSON.stringify(first)],[other,JSON.stringify(second)],
    ['reprise.playlists.v2',JSON.stringify([{name:'循环',ids:[other]}])]])
  globalThis.localStorage={getItem:k=>cache.get(k)??null,setItem:(k,v)=>cache.set(k,v),removeItem:k=>cache.delete(k)}
  try {
    const parsed=readBundle(JSON.stringify({...bundle,songs:{[song]:second,[other]:first}}))
    const picks=new Map([[song,'merge'],['list:循环','replace']])
    commitBundle(parsed,'keep',false,[],picks)
    assert.equal(profile(song).presets.length,2)
    assert.deepEqual(profile(other),second)
    assert.deepEqual(JSON.parse(cache.get('reprise.playlists.v2')),bundle.lists)
    commitBundle(parsed,'keep',false,[],picks)
    assert.equal(profile(song).presets.length,2)
  } finally {delete globalThis.localStorage}
})
test('play next has priority, previous follows actual shuffle history, offline items are skipped',()=>{
  const q=new PlayOrder()
  q.set(names)
  const b=q.route('a',1,true,available,()=>.76)
  const c=q.route(b,1,true,available,()=>.6)
  assert.equal(q.route(c,-1,true,available),b)
  assert.equal(q.route(b,-1,true,available),'a')
  assert.equal(q.route('a',1,true,available),b)
  q.putNext(b,['b','c'])
  assert.equal(q.route(b,1,true,available),'b')
  assert.equal(q.route('b',1,true,available),'c')
  const clone=new PlayOrder();clone.restore(q.snapshot())
  assert.deepEqual(clone.snapshot(),q.snapshot())
  clone.set(names)
  assert.equal(clone.route('a',1,false,new Set(['a','c'])),'c')
  assert.deepEqual(move(names,3,0),['d','a','b','c'])
})
test('M3U8 handles UTF8, Windows paths, moved files and rejects external streams or ambiguous basenames',()=>{
  const list=[{id:'r',key:song,filename:'未央.mp3',name:'未央',path:'测试/未央.mp3'},
    {id:'s',key:song.replaceAll('7','8'),filename:'未央.mp3',name:'未央',path:'别处/未央.mp3'}]
  assert.equal(parseM3u('未央.mp3\nhttps://else/未央.mp3',list).ids.length,0)
  assert.deepEqual(parseM3u('\uFEFF#EXTM3U\n测试\\未央.mp3',list).ids,[song])
  const text=m3uText(list)
  assert.deepEqual(parseM3u(text,[{...list[0],filename:'XX.mp3',path:'moved/XX.mp3'}]).ids,[song])
})
test('matching sidecars and detection of unchanged versions',()=>{
  const audio=new File(['audio'],'Part01.FLAC',{lastModified:10})
  const lrc=new File(['text'],'part01.lrc')
  const e=portableEntries([lrc,audio])[0]
  assert.equal(e.lyricFile,lrc);assert.equal(unchanged(e,e),false)
  const cached={...e,key:song}
  assert.equal(unchanged(cached,e),true)
  assert.equal(unchanged(cached,{...e,modified:11}),false)
  assert.equal(unchanged(cached,{...e,size:321}),false)
})
test('multiple LRC timestamps, metadata and per-song offset, and returning to A',()=>{
  const rows=parseLines('[offset:150]\n[00:01.20][00:06.50]回到这里\n[00:03.15]中间段')
  assert.equal(rows.length,3)
  assert.equal(rows[0].ms,1050)
  assert.equal(lineIndex(rows,1100,100),-1)
  assert.equal(lineIndex(rows,3100),1)
  assert.equal(lineIndex(rows,1100),0)
  assert.equal(parseLines('第一句\n第二句').length,2)
})
test('the old direct slider migrates once, including mute, without reviving a boosted output',()=>{
  const cache=new Map()
  globalThis.localStorage={getItem:k=>cache.get(k)??null,setItem:(k,v)=>cache.set(k,v)}
  try {
    assert.equal(masterVolume(),75)
    cache.set('reprise.volume','178')
    assert.equal(masterVolume(),100)
    for(const value of ['0','43','100']) {
      cache.clear()
      cache.set('reprise.volume','178')
      cache.set('reprise.direct.volume.v1',value)
      assert.equal(masterVolume(),Number(value))
      assert.equal(cache.get('reprise.volume'),value)
      cache.set('reprise.volume','67')
      assert.equal(masterVolume(),67)
      assert.equal(cache.get('reprise.direct.volume.v1'),value)
    }
    cache.clear()
    cache.set('reprise.direct.volume.v1','broken')
    cache.set('reprise.volume','-1')
    assert.equal(masterVolume(),0)
  } finally {delete globalThis.localStorage}
})
test('manual EQ is independent per output and old enhancement switches never select the renderer',()=>{
  const headphones='蓝牙 · 设备 A',speaker='蓝牙 · 设备 B'
  const cache=new Map([
    ['reprise.eq',JSON.stringify([1,2,3,4,5])],
    ['reprise.device.'+headphones,JSON.stringify({eq:[2,0,1,-1,3],rg:'album',volume:170})],
    ['reprise.vivid.output.v1.'+speaker,'3'],
    ['reprise.enhance.v1.'+speaker,'1'],
    ['reprise.headphone.v1.'+speaker,'1']
  ])
  globalThis.localStorage={getItem:k=>cache.get(k)??null,setItem:(k,v)=>cache.set(k,v)}
  try {
    const prefs=profiles()
    prefs.remember(headphones,headphones,'headphones')
    prefs.remember(speaker,speaker,'external')
    assert.equal(prefs.headphones(headphones),true)
    assert.equal(prefs.headphones(speaker),false)
    assert.equal(prefs.headphones(builtIn),false)
    const curve=detailedCurve(prefs.get(headphones).eq)
    assert.deepEqual(curve,[0,2,0,0,0,1,0,-1,0,3])
    curve[4]=-2.5
    prefs.get(headphones).eq=curve
    prefs.save(headphones)
    prefs.get('').eq=Array(10).fill(0)
    prefs.save('')
    prefs.reload()
    assert.deepEqual(prefs.get(headphones).eq,curve)
    assert.deepEqual(prefs.get(speaker).eq,[1,2,3,4,5])
    assert.deepEqual(prefs.get('').eq,Array(10).fill(0))
    assert.deepEqual(JSON.parse(cache.get('reprise.device.'+headphones)),{eq:curve,rg:'album',volume:170})
    assert.equal(masterVolume(),75)
  } finally {delete globalThis.localStorage}
})
test('day/night switching with a cross-midnight window and CSV escaping',()=>{
  assert.equal(daylight('08:00','18:00',new Date(2026,3,1,7)),false)
  assert.equal(daylight('21:00','09:00',new Date(2026,3,1,2)),true)
  const a={id:'a',title:'=SUM(1)',artist:'A',album:'A1',ms:2200,returns:2,day:'2026-01-02'}
  const b={...a,id:'b',album:'A2'}
  assert.equal(rollUp([a,b],'album').length,2)
  assert.equal(rollUp([a,b],'artist')[0].ms,4400)
  assert.ok(statsCsv([a]).includes("'=SUM(1)"))
})
