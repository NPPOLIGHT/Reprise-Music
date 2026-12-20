"""Sample-exact direct playback and a simulated Android message port (no device)."""
from pathlib import Path
import subprocess

from playwright.sync_api import sync_playwright


ROOT = Path(__file__).resolve().parents[1]
BUILD = """
import {build} from 'esbuild'
const contents = [
  'export {directSource,scheduleDirect} from "./src/direct.ts"',
  'export {nativePort,receive} from "./src/native.ts"',
  'export {directMode} from "./src/direct-pref.ts"',
  'export {PagedAudio} from "./src/stream.ts"',
  'export {seamSamples} from "./src/loop.ts"',
].join('\\n')
const files = await build({stdin:{contents,resolveDir:process.cwd()},format:'iife',
  globalName:'api',write:false,bundle:true,platform:'browser',target:'chrome105'})
process.stdout.write(files.outputFiles[0].text)
"""

TEST = r"""async () => {
  const {directSource,scheduleDirect,nativePort,receive,directMode,PagedAudio,seamSamples}=api
  const check=(ok,msg)=>{if(!ok) throw Error(msg)}
  const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms))
  async function until(fn,label){
    for(let i=0;i<250;i++){if(fn())return;await sleep(4)}
    throw Error('timeout: '+label)
  }
  let cases=0, frames=0
  function track(rate,channels) {
    const block=4093, length=rate*3+79
    const buf=new AudioBuffer({length,numberOfChannels:channels,sampleRate:rate})
    const original=Array.from({length:channels},(_,ch)=>{
      const data=Float32Array.from({length},(_,i)=>.37*Math.sin(i*(.019+ch*.011))+.002*(i%61)-ch*.1)
      buf.copyToChannel(data,ch)
      return data
    })
    // Use production multi-page read and seam, but keep the decoder deterministic.
    const cached=new Map()
    const pages={block,length,sampleRate:rate,numberOfChannels:channels,
      seam:PagedAudio.prototype.seam, read:PagedAudio.prototype.read,
      async page(index){
        const start=block*index
        check(Number.isInteger(index)&&start>=0&&start<length,'page '+index)
        if(!cached.has(index)){
          const b=new AudioBuffer({length:Math.min(block,length-start),numberOfChannels:channels,sampleRate:rate})
          original.forEach((x,ch)=>b.copyToChannel(x.subarray(start,start+b.length),ch))
          cached.set(index,b)
        }
        return cached.get(index)
      }}
    // Both pre-roll windows straddle pages. The whole fade exceeds one page.
    const loop={a:Math.ceil(rate*.65/block)*block+51,b:Math.ceil(rate*2.1/block)*block+93,fade:block+503}
    function unchanged() {
      for(const [index,b] of [[0,buf],...cached])original.forEach((x,ch)=>{
        check(b.getChannelData(ch).every((v,i)=>v===x[index*block+i]),'mutated source')
      })
    }
    return {rate,channels,buf,original,pages,loop,length,unchanged}
  }

  // Reference expands the desired sequence directly. Do not reuse segmentAt,
  // positionAt or totalFrames, so off-by-one errors are observable.
  function reference(t,start,r,preview,n) {
    const {rate,original:x}=t
    const seam=r && r.fade>=2 && seamSamples(x.map(a=>a.slice(r.b-r.fade,r.b)),
      x.map(a=>a.slice(r.a-r.fade,r.a)),x.map(a=>a.slice(r.a,r.a+2)),rate)
    const y=new Float32Array(n*2)
    let pos=start,left=r?(r.limit??Infinity):0
    for(let i=0;i<n;i++,pos++){
      if(left && pos===r.b){pos=r.a;left--}
      const fade=seam && left && pos>=r.b-r.fade
      const src=fade?seam:x,k=fade?pos-r.b+r.fade:pos
      const gain=Math.min(1,i/Math.round(rate*.006),
        preview===undefined?1:(n-i-1)/Math.round(rate*.02))
      y[2*i]=src[0][k]*gain
      y[2*i+1]=(src[1]??src[0])[k]*gain
    }
    return y
  }
  function compare(data,want,at,label) {
    for(let i=0;i<data.length;i++){
      const pos=at*2+i
      if(data[i]!==want[pos])throw Error(label+' frame '+Math.floor(pos/2)+' ch '+pos%2+
        ' actual '+data[i]+' expected '+want[pos])
    }
    frames+=data.length/2
  }

  for(const rate of [44100,48000,96000])for(const channels of [1,2]){
    const t=track(rate,channels),r=t.loop
    for(const source of [t.buf,t.pages]){
      for(const [name,start,loop,preview] of [
        ['once',37],['tiny',t.length-1],['release',9,{...r,limit:0}],
        ['finite',r.a-9,{...r,limit:2}],['hard',0,{...r,fade:0,limit:1}],
        ['repeat',r.b-r.fade+19,r],['whole',0,{a:0,b:t.length,fade:0}],
        ['audition',r.b-913,r,913+Math.floor(rate*.2)]
      ]){
        const label=[rate,channels,source===t.buf?'buffer':'pages',name].join('/')
        const total=preview??(t.length-start+(loop?(loop.limit??Infinity)*(loop.b-loop.a):0))
        const n=Math.min(total,rate*7+91)
        const want=reference(t,start,loop,preview,n)
        const src=directSource(source,start,loop,preview)
        check(src.length===total,label+' length')
        let at=0,k=0
        while(at<n){
          const size=[1,829,4097,12288,7021][k++%5]
          const data=await src.packet(total===Infinity?Math.min(n-at,size):size)
          check(data?.length===2*Math.min(n-at,size),label+' packet')
          compare(data,want,at,label)
          at+=data.length/2
          check(src.written===at,label+' count')
        }
        if(total!==Infinity)check(await src.packet(2)===undefined,label+' EOF')
        src.close()
        check(await src.packet(1)===undefined,label+' closed')
        cases++
      }
    }
    t.unchanged()
  }

  // Replacing a pending unlimited plan is safe until the splice is reserved.
  const t=track(48000,2),r=t.loop
  const newer={...r,a:r.a+137,b:r.b-3021}
  const changing=directSource(t.pages,0,r)
  const first=await changing.packet(777)
  check(changing.adopt(newer),'early adoption')
  const n=newer.b+555
  const want=reference(t,0,newer,undefined,n)
  compare(first,want,0,'prefix')
  for(let at=777;at<n;at+=8191)
    compare(await changing.packet(Math.min(8191,n-at)),want,at,'adopted splice')
  check(!changing.adopt(r),'late splice change')
  changing.close()
  for(const src of [directSource(t.buf,0,{...r,limit:2}),directSource(t.buf,0,r,1234)]){
    check(!src.adopt(newer),'finite/preview adoption')
    src.close()
  }

  check(!directMode(),'unexpected direct capability')
  receive('pcm:available')
  check(directMode(),'missing capability')
  const wire=[]
  nativePort({postMessage:m=>wire.push(m)})
  function voice(source,offset=0,loop,preview){
    const v={vol:.65,done:0,errors:[],fallback:[]}
    v.handle=scheduleDirect(source,offset,loop,preview,()=>v.vol,()=>v.done++,
      e=>v.errors.push(e),at=>v.fallback.push(at))
    const id=wire.at(-1).split(':')[2]
    check(wire.at(-1)==='pcm:open:'+id+':'+source.sampleRate+':0.65','open')
    v.msg=(op,n)=>receive('pcm:'+op+':'+id+(n===undefined?'':':'+n))
    v.out=op=>wire.filter(x=>x==='pcm:'+op+':'+id||x.startsWith('pcm:'+op+':'+id+':'))
    return v
  }
  // Decode the actual wire packets and grant credit only via played frames.
  for(const rate of [44100,48000,96000]){
    const u=track(rate,rate===44100?1:2),loop={...u.loop,limit:1},start=155
    const len=u.length-start+loop.b-loop.a
    const expected=reference(u,start,loop,undefined,len)
    const v=voice(u.pages,start,loop)
    check(!v.out('data').length,'sent before ready')
    v.msg('ready')
    const block=Math.min(12288,Math.ceil(rate/5))
    let sent=0,head=0,index=0
    while(sent<len){
      const credit=Math.min(len,Math.ceil((head+rate*1.55)/block)*block)
      await until(()=>v.out('data').length>=Math.ceil(credit/block),'credit')
      const packets=v.out('data')
      for(;index<packets.length;index++){
        const bytes=Uint8Array.from(atob(packets[index].split(':')[3]),x=>x.charCodeAt(0))
        check(bytes.length>0&&bytes.length<=12288*8&&bytes.length%8===0,'wire bytes')
        compare(new Float32Array(bytes.buffer),expected,sent,'wire '+rate)
        sent+=bytes.length/8
      }
      check(sent===credit&&sent-head<=rate*1.8,'overrun')
      head=Math.min(sent,head+Math.floor(rate*.69))
      v.msg('head',head)
    }
    check(v.out('end').length===1&&!v.done,'premature completion')
    v.msg('done',len)
    v.msg('error',len)
    check(v.done===1&&!v.errors.length&&!v.fallback.length&&v.handle.elapsed()===len,'drain')
    u.unchanged()
  }

  let unblock
  const gate=new Promise(resolve=>unblock=resolve)
  const old=voice({...t.pages,page:async i=>{await gate;return t.pages.page(i)}})
  old.msg('ready')
  old.handle.stop()
  const current=voice(t.buf,0,r)
  old.msg('ready');old.msg('done',0);old.msg('error',0)
  unblock()
  current.msg('ready')
  await until(()=>current.out('data').length>=3,'new track')
  check(!old.out('data').length&&!old.done&&!old.fallback.length,'obsolete stream')
  current.vol=.31;current.handle.volume();current.handle.volume()
  check(current.out('gain').length===1&&current.out('gain')[0].endsWith(':0.31'),'gain')
  current.msg('head',4123)
  current.msg('head',5);current.msg('head',1e10);current.msg('head','NaN')
  check(current.handle.elapsed()>=4123&&current.handle.elapsed()<10000,'head regression')
  const meter=new Float32Array(64)
  current.handle.samples(meter)
  check(meter.some(x=>x!==0)&&meter.every(Number.isFinite),'meter')
  current.msg('error',4123)
  current.msg('error',4123)
  check(current.fallback.join()==='4123'&&current.out('stop').length===1,'fallback clock')
  const broken=voice({...t.pages,page:async()=>{throw Error('page unavailable')}})
  broken.msg('ready')
  await until(()=>broken.errors.length,'page error')
  check(!broken.out('data').length&&!broken.fallback.length&&broken.out('stop').length===1,'read failure')
  const short=voice(t.buf,t.length-1)
  short.msg('ready')
  await until(()=>short.out('end').length,'short EOF')
  short.msg('done',0)
  check(!short.done&&short.fallback.join()==='0','early done')
  // Cancel inside the asynchronous splice read; no page or frame may escape.
  let resume,called=false
  const stalled=directSource({...t.pages,seam:()=>new Promise(r=>resume=r),
    page:async i=>{called=true;return t.pages.page(i)}},r.b-100,r)
  const pending=stalled.packet(115)
  check(!stalled.adopt(newer),'replaced reserved splice')
  stalled.close()
  resume()
  check(await pending===undefined&&!called&&!stalled.written,'cancel splice')

  // Simulate a host that never replies without sleeping for the timeout.
  const realTimer=window.setTimeout
  let expire
  window.setTimeout=(fn,ms,...args)=>{
    if(ms>=1000){expire=fn;return 0}
    return realTimer(fn,ms,...args)
  }
  const absent=voice(t.buf)
  window.setTimeout=realTimer
  expire()
  absent.msg('ready')
  check(absent.fallback.join()==='0'&&!absent.out('data').length,'host timeout')

  // Chromium versions without typed-array base64 still need exact wire PCM.
  const base64=Object.getOwnPropertyDescriptor(Uint8Array.prototype,'toBase64')
  Object.defineProperty(Uint8Array.prototype,'toBase64',{value:undefined,configurable:true})
  try{
    const preview=5055,start=r.b-3000
    const audition=voice(t.pages,start,r,preview)
    audition.msg('ready')
    await until(()=>audition.out('end').length,'preview EOF')
    const bytes=Uint8Array.from(atob(audition.out('data')[0].split(':')[3]),ch=>ch.charCodeAt(0))
    check(bytes.length===preview*8,'preview length')
    compare(new Float32Array(bytes.buffer),reference(t,start,r,preview,preview),0,'legacy base64')
    audition.msg('done',preview)
    check(audition.done===1,'preview complete')
  }finally{
    if(base64)Object.defineProperty(Uint8Array.prototype,'toBase64',base64)
    else delete Uint8Array.prototype.toBase64
  }
  return {cases,frames}
}"""


def main():
    build = subprocess.run(['node', '--input-type=module', '-e', BUILD], cwd=ROOT,
                           capture_output=True, check=True)
    with sync_playwright() as pw:
        browser = pw.chromium.launch(channel='msedge', headless=True, args=['--mute-audio'])
        page = browser.new_page()
        page.route('**/*', lambda r: r.fulfill(body='<html></html>', content_type='text/html'))
        page.goto('https://appassets.androidplatform.net/reprise.html')
        page.add_script_tag(content=build.stdout.decode('utf8'))
        result = page.evaluate(TEST)
        browser.close()
    print('Direct PCM passed', result, 'including wire credit, adoption, cancellation and fallback')


if __name__ == '__main__':
    main()
