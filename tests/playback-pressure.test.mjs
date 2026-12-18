import {test} from 'node:test'
import assert from 'node:assert/strict'
import {setImmediate as turn} from 'node:timers/promises'
import {BLOCK,readRange} from '../src/file-access.ts'
import {loadTrack} from '../src/loader.ts'
import {PagedAudio,scheduleStream,isBuffering} from '../src/stream.ts'

function host(t) {
  globalThis.location=new URL('https://reprise.invalid')
  t.after(()=>{delete globalThis.location})
  return {localRef:'a'.repeat(64),size:3*BLOCK}
}

test('switching tracks stops waiting even if a file provider ignores abort',async t=>{
  const e=host(t)
  const ctrl=new AbortController()
  let started=0
  t.mock.method(globalThis,'fetch',()=>{started++;return new Promise(()=>{})})
  const result=readRange(e,0,e.size,ctrl.signal).catch(e=>e.name)
  await turn()
  assert.equal(started,3)
  ctrl.abort()
  assert.equal(await Promise.race([result,turn().then(()=>'pending')]),'AbortError')
})

test('a failed block cancels the rest of its batch',async t=>{
  const e=host(t)
  let inflight=0
  t.mock.method(globalThis,'fetch',async(path,{signal})=>{
    if(path.includes('offset=0&'))return new Response(null,{status:410})
    inflight++
    return new Promise((_,reject)=>signal.addEventListener('abort',()=>{
      inflight--
      reject(signal.reason)
    },{once:true}))
  })
  await assert.rejects(readRange(e,0,e.size,new AbortController().signal),/无法读取文件/)
  assert.equal(inflight,0)
})

test('a late failed page cannot evict a replacement after a rapid seek',async()=>{
  let reject,decodes=0
  const stream=Object.assign(Object.create(PagedAudio.prototype),{
    length:12,block:4,limit:1,reads:new Map(),
    decode:()=>++decodes===1?new Promise((_,fail)=>{reject=fail}):Promise.resolve({decodes})
  })
  const first=stream.page(0)
  await stream.page(1)
  const latest=await stream.page(0)
  reject(new Error('old seek'))
  await assert.rejects(first,/old seek/)
  assert.equal(await stream.page(0),latest)
  assert.equal(decodes,3)
})

test('a stopped loop does not issue another read after the pending return page',async()=>{
  const indices=[]
  let release
  const stream={sampleRate:1000,block:4000,length:12000,
    page(index){indices.push(index);return new Promise(done=>{release=done})}}
  const scheduled=scheduleStream({currentTime:0},stream,{},9000,{a:1000,b:10000,fade:0},undefined,()=>{},assert.fail)
  assert.equal(isBuffering(),true)
  scheduled.stop(0)
  release({})
  await turn()
  assert.equal(isBuffering(),false)
  assert.deepEqual(indices,[0])
})

test('rapid song changes discard superseded full decodes before allocation',async()=>{
  let release,active=0,max=0,started=0
  const gate=new Promise(done=>{release=done})
  const ctx={sampleRate:48000,async decodeAudioData(){
    started++
    max=Math.max(max,++active)
    await gate
    active--
    return {duration:1,sampleRate:48000,length:48000,numberOfChannels:1,
      getChannelData:()=>new Float32Array(48000)}
  }}
  const runs=[]
  for(let i=0;i<12;i++){
    const ctrl=new AbortController()
    const key='reprise.v1.'+String(i).padStart(64,'0')
    const file=new File([new Uint8Array(48)],'fake.mp3',{type:'audio/mpeg'})
    const song=loadTrack({id:key,key,kind:'MP3',file},ctx,ctrl.signal,true).catch(e=>e.name)
    runs.push(song)
    await turn()
    if(i<11)ctrl.abort()
  }
  release()
  const results=await Promise.all(runs)
  assert.ok(results.slice(0,-1).every(item=>item==='AbortError'))
  assert.equal(results.at(-1).data.duration,1)
  assert.ok(max<=2,'concurrent decodes: '+max)
  assert.ok(started<=3,'started decodes: '+started)
})

test('a hidden short loop retires completed runs without UI polling',async t=>{
  let tick
  globalThis.window={setTimeout:fn=>{tick=fn;return 0}}
  t.after(()=>{delete globalThis.window})
  const ctx={sampleRate:1000,currentTime:0,createBufferSource:()=>({
    connect(){},disconnect(){},start(){},stop(){this.onended?.()}
  })}
  const output={gain:{setValueAtTime(){},linearRampToValueAtTime(){}}}
  const stream={sampleRate:1000,block:4000,length:12000,page:async()=>({})}
  const scheduled=scheduleStream(ctx,stream,output,0,{a:0,b:250,fade:0},undefined,()=>{},assert.fail)
  await turn()
  for(let i=0;i<120;i++){
    ctx.currentTime+=1
    await tick()
  }
  // Count outstanding runs reclaimed when the UI returns, not wall time.
  const shift=Array.prototype.shift
  let retired=0,played
  try {
    Array.prototype.shift=function(){retired++;return shift.call(this)}
    played=scheduled.elapsed(ctx.currentTime)
  } finally {Array.prototype.shift=shift}
  scheduled.stop(ctx.currentTime)
  assert.equal(played,119955)
  assert.ok(retired<150,'runs still waiting for the UI: '+retired)
})

test('a completely stalled batch reaches a bounded failure',async t=>{
  const e=host(t)
  let timer
  t.mock.method(globalThis,'setTimeout',fn=>{timer=fn;return 0})
  t.mock.method(globalThis,'fetch',()=>new Promise(()=>{}))
  const result=readRange(e,0,1)
  await turn()
  assert.ok(timer)
  timer()
  await assert.rejects(result,/超时/)
})
