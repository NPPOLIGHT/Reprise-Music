import test from 'node:test'
import assert from 'node:assert/strict'
import {windowsPart} from '../src/windows-part.ts'
import {readRange} from '../src/file-access.ts'

const id='a'.repeat(64)
const block=1048576
function install(t) {
  const calls=[],released=[],events={}
  const host={
    addEventListener(type,handler){events[type]=handler},
    postMessage(request){calls.push(request)},
    releaseBuffer(buffer){released.push(buffer)}
  }
  const pool=new Uint8Array(2*block)
  const announce=(slots=2)=>events.sharedbufferreceived({
    additionalData:{repriseSlots:slots},getBuffer:()=>pool.buffer
  })
  const reply=(key,slot,bytes)=>{
    if(bytes)pool.set(bytes,slot*block)
    events.message({data:'partReady:'+key+':'+slot+':'+(bytes?.length??2)})
  }
  const setup={location:{origin:'https://reprise.invalid'},chrome:{webview:host},repriseParts:true,
    addEventListener:(name,handler)=>{events[name]=handler}}
  for(const [key,value] of Object.entries(setup)) {
    const old=Object.getOwnPropertyDescriptor(globalThis,key)
    Object.defineProperty(globalThis,key,{value,configurable:true,writable:true})
    t.after(()=>{if(old)Object.defineProperty(globalThis,key,old);else delete globalThis[key]})
  }
  return {host,calls,events,released,reply,pool,announce}
}

test('Windows audio slots isolate parallel, cancelled and delayed replies',async t=>{
  const {calls,reply,released,events,host,pool,announce}=install(t)
  globalThis.repriseParts=false
  assert.equal(await windowsPart(id,0,3),undefined)
  globalThis.repriseParts=true
  location.origin='https://appassets.androidplatform.net'
  assert.equal(await windowsPart(id,0,3),undefined)
  location.origin='https://reprise.invalid'
  assert.equal(calls.length,0)
  const warmup=windowsPart(id,1,3)
  assert.deepEqual(calls,['parts:init','part:1:'+id+':1:3:-1'])
  events.message({data:'partText:1:AP8C'})
  assert.deepEqual([...await warmup],[0,255,2])
  announce()
  const first=windowsPart(id,7,2), second=windowsPart(id,9,3),overflow=windowsPart(id,0,1)
  assert.equal(calls[2],'part:2:'+id+':7:2:0')
  assert.equal(calls[3],'part:3:'+id+':9:3:1')
  assert.equal(calls[4],'part:4:'+id+':0:1:-1')
  reply(3,1,[55,12,42])
  reply(2,0,[7,8])
  events.message({data:'partText:4:AQ=='})
  assert.deepEqual([...await first],[7,8])
  assert.deepEqual([...await overflow],[1])
  const mutable=await second
  mutable[0]=77
  assert.equal(pool[block],55)
  const controller=new AbortController()
  const stale=windowsPart(id,0,2,controller.signal)
  controller.abort()
  await assert.rejects(stale,{name:'AbortError'})
  const next=windowsPart(id,0,2)
  reply(5,0)
  reply(6,0,[1,2])
  assert.deepEqual([...await next],[1,2])
  const missing=windowsPart(id,0,3)
  events.message({data:'partError:7'})
  assert.equal(await missing,undefined)
  const wrongSize=windowsPart(id,8,3)
  reply(8,0,[1,2])
  assert.equal(await wrongSize,undefined)
  const wrongSlot=windowsPart(id,8,2)
  reply(9,1,[1,2])
  assert.equal(await wrongSlot,undefined)
  assert.equal(released.length,0)
  events.pagehide()
  assert.deepEqual(released,[pool.buffer])
  host.postMessage=()=>{throw Error('unsupported')}
  t.mock.method(globalThis,'fetch',async url=>{
    assert.equal(url,'/part/'+id+'?offset=1&count=2')
    return new Response(Uint8Array.of(5,6))
  })
  assert.deepEqual([...await readRange({size:4,localRef:id},1,3)],[5,6])
})
