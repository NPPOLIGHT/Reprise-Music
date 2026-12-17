import {test} from 'node:test'
import assert from 'node:assert/strict'
import {MotionEnvelope} from '../src/easing.ts'
import {externalOnly,playable,portableEntries} from '../src/catalog.ts'
import {m3uText,parseM3u} from '../src/transfer.ts'

test('the envelope rises and settles smoothly on 30, 60 and 120 Hz screens',()=>{
  const samples=[]
  for (const fps of [30,60,120]) {
    const motion=new MotionEnvelope()
    let last=0
    for (let n=0;n<fps;n++){
      const mix=motion.advance(true,1/fps,.4,.1,.2)
      if (n===fps/5-1)samples.push(mix)
      assert.ok(mix>=last && mix-last<.25)
      last=mix
    }
    assert.ok(last>.99 && motion.speed>2)
    const before=motion.speed,angle=motion.rotation
    last=motion.advance(false,1/fps,0,0,0)
    assert.ok(last>.9 && motion.speed>1 && motion.speed<before)
    for(let i=0;i<fps*2;i++){
      const mix=motion.advance(false,1/fps,0,0,0)
      assert.ok(mix<=last && last-mix<.25)
      last=mix
    }
    assert.equal(last,0)
    assert.equal(motion.speed,1)
    assert.ok(motion.rotation>angle)
  }
  assert.ok(Math.max(...samples)-Math.min(...samples)<1e-8)
})

test('a rapid reversal continues from the visible frame and a beat speeds the rim up',()=>{
  const motion=new MotionEnvelope()
  for(let i=0;i<15;i++)motion.advance(true,1/30,.2,0,0)
  const low=motion.speed
  for(let i=0;i<6;i++)motion.advance(true,1/30,.6,.96,.8)
  assert.ok(motion.speed>low+3)
  let half=0
  for(let i=0;i<4;i++)half=motion.advance(false,1/30,0,0,0)
  assert.ok(half>.4 && half<.8)
  const again=motion.advance(true,1/30,.2,.1,.1)
  assert.ok(again>half && again<1)
  motion.reset()
  assert.equal(motion.amount,0)
  assert.equal(motion.speed,1)
})

test('M3U8 retains an unrecognised NCM, indexed NCM tracks remain playable',()=>{
  const entries=portableEntries([new File(['sample'],'one.flac'),new File(['test'],'two.NCM'),new File(['sample'],'three.mp3')])
  entries.forEach((e,i)=>e.key='reprise.v1.'+String(i).repeat(64))
  assert.equal(entries.length,3)
  assert.equal(externalOnly(entries[1]),true)
  assert.deepEqual(entries.filter(playable).map(e=>e.filename),['one.flac','three.mp3'])
  assert.deepEqual(parseM3u(m3uText(entries),entries).ids,entries.map(e=>e.key))
  entries[1].codec='FLAC'
  assert.equal(playable(entries[1]),true)
  assert.deepEqual(entries.filter(playable),entries)
  assert.equal(playable({...entries[2],missing:true}),false)
})
