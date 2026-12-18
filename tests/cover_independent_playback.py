"""Block the cover path while generated fixtures start in an isolated Edge page."""
from hashlib import sha256
from io import BytesIO
from pathlib import Path
import struct
import subprocess
import tempfile
from playwright.sync_api import sync_playwright
import soundfile

ROOT=Path(__file__).resolve().parents[1]

def node(code,data=b''):
    return subprocess.run(['node','--input-type=module','-e',code],cwd=ROOT,
        input=data,capture_output=True,check=True).stdout

def bundle():
    return node("""
      import {build} from 'esbuild'
      const b=await build({stdin:{contents:"export {loadTrack} from './src/loader.ts';export {scheduleStream} from './src/stream.ts'",
        resolveDir:process.cwd()},bundle:true,globalName:'Repro',write:false,target:'chrome105'})
      process.stdout.write(b.outputFiles[0].text)
    """).decode('utf8')

def fixtures():
    # Short original audio keeps the automatic path in the no-motif case.
    samples,rate=soundfile.read(ROOT/'assets/tide.mp3',frames=72000)
    for kind in ['MP3','FLAC','WAV','long']:
        long=kind=='long'
        if long:
            samples,rate=soundfile.read(ROOT/'assets/tide.mp3',frames=rate*48)
            kind='FLAC'
        sink=BytesIO()
        soundfile.write(sink,samples,rate,format=kind)
        if not long:
            yield kind,sink.getvalue(),0,0,False,'block'
            if kind=='MP3':
                yield kind,sink.getvalue(),0,0,False,'reject'
            if kind=='WAV':
                yield kind,sink.getvalue(),0,0,False,'timeout'
        if kind=='WAV':
            continue
        raw=node("""
          import {demoWrapper} from './tests/album-fixtures.mjs'
          import {readFileSync} from 'node:fs'
          const art=Buffer.alloc(2*1024**2)
          art.set([255,216,255])
          process.stdout.write(demoWrapper(0,art,{data:readFileSync(0)}))
        """,sink.getvalue())
        n=struct.unpack_from('<I',raw,10)[0]
        start=18+n+struct.unpack_from('<I',raw,14+n)[0]+13
        used=struct.unpack_from('<I',raw,start-4)[0]
        yield 'NCM',raw,start,start+used,False,'paged' if long else 'block'
        if long:
            continue
        broken=bytearray(raw)
        struct.pack_into('<I',broken,start-4,0xffffffff)
        yield 'NCM',bytes(broken),start,start+used,True,'block'

RUN="""async ({kind,id,a,b,damaged,mode})=>{
  const ctx=new AudioContext({sampleRate:48000})
  await ctx.resume()
  const controller=new AbortController()
  const file=document.querySelector('input').files[0]
  const entry={id,localRef:id,name:'fixture',size:file.size,kind,coverRef:'test'}
  const sleep=ms=>new Promise(r=>setTimeout(r,ms))
  const paged=mode==='paged'
  if(paged)Object.assign(entry,{seconds:48,codec:'FLAC',rate:48000,key:'reprise.v1.'+id})
  let blocked=0,release
  const gate=new Promise(done=>release=done)
  const wait=async signal=>{
    blocked++
    if(mode==='reject')throw new Error('bad artwork')
    if(mode==='timeout'){await gate;return}
    await Promise.race([gate,new Promise(done=>signal?.addEventListener('abort',done,{once:true}))])
    signal?.throwIfAborted()
  }
  window.fetch=async(path,options)=>{
    const url=new URL(path,location)
    if(url.pathname.startsWith('/digest/'))return new Response(id)
    if(url.pathname.startsWith('/cover/')){
      await wait(options?.signal)
      return new Response(new Uint8Array([255,216,255,217]),{headers:{'Content-Type':'image/jpeg'}})
    }
    if(!url.pathname.startsWith('/part/'))throw new Error('unexpected network access')
    const from=Number(url.searchParams.get('offset')),to=from+Number(url.searchParams.get('count'))
    if(b && from<b && to>a)await wait(options?.signal)
    return new Response(file.slice(from,to))
  }
  let start=false,review=false,error='',track,scheduled
  const gain=ctx.createGain(),analyser=ctx.createAnalyser()
  gain.connect(analyser).connect(ctx.destination)
  const run=(async()=>{
    track=await Repro.loadTrack(entry,ctx,controller.signal,true,!paged)
    if(paged){
      scheduled=Repro.scheduleStream(ctx,track.data,gain,0,undefined,undefined,()=>{},e=>error=String(e))
    }else{
      const voice=ctx.createBufferSource()
      voice.buffer=track.data
      voice.connect(gain)
      voice.start()
    }
    start=true
    await track.review
    review=paged?!track.fallback:!!track.fallback
  })().catch(e=>error=String(e))
  await Promise.race([run,sleep(2200)])
  let audible=false
  for(let i=0;i<(paged?240:40);i++) {
    await sleep(25)
    const x=new Float32Array(analyser.fftSize)
    analyser.getFloatTimeDomainData(x)
    if(x.some(v=>Math.abs(v)>.001))audible=true
    if(blocked && audible && (!paged || (scheduled?.elapsed(ctx.currentTime)>206400 && x.some(v=>Math.abs(v)>.001))))break
  }
  const elapsed=scheduled?.elapsed(ctx.currentTime)
  if(paged){
    const x=new Float32Array(analyser.fftSize)
    analyser.getFloatTimeDomainData(x)
    audible=audible && x.some(v=>Math.abs(v)>.001)
  }
  const result={kind,damaged,mode,blocked,start,audible,review,error,elapsed}
  if(mode==='timeout'){
    const expired=await Promise.race([track?.artwork?.then(()=>true),sleep(7000)])
    result.expired=!!expired
  }
  scheduled?.stop(ctx.currentTime)
  if(mode==='block' && start && review && !damaged && kind==='NCM'){
    // Cancel the old request before allowing its image bytes to return.
    controller.abort()
  }
  release()
  await run
  await track?.artwork
  await sleep(10)
  result.cover=!!track?.info.cover
  controller.abort()
  track?.data.dispose?.()
  await ctx.close()
  return result
}"""

def main():
    with sync_playwright() as pw:
        browser=pw.chromium.launch(channel='msedge',headless=True,args=['--mute-audio'])
        p=browser.new_page()
        errors=[]
        p.on('pageerror',lambda e:errors.append(str(e)))
        p.route('**/*',lambda r:r.fulfill(content_type='text/html',body='<input type=file>'))
        p.goto('https://reprise.invalid')
        p.add_script_tag(content=bundle())
        rows=[]
        for kind,raw,a,b,damaged,mode in fixtures():
            # Let Edge open a file directly. Transporting multi-MiB fixtures
            # as a single base64 argument can fail inside Playwright's atob.
            with tempfile.NamedTemporaryFile(suffix='.'+kind.lower(),delete=False) as tmp:
                tmp.write(raw)
            try:
                p.locator('input').set_input_files(tmp.name)
                row=p.evaluate(RUN,dict(kind=kind,id=sha256(raw).hexdigest(),a=a,b=b,damaged=damaged,mode=mode))
                rows.append(row)
            finally:
                p.locator('input').set_input_files([])
                Path(tmp.name).unlink()
        browser.close()
        for row in rows:
            print(row)
        assert not errors,errors
        assert all(r['blocked'] and r['start'] and r['audible'] and r['review'] and not r['error'] for r in rows)
        assert all(r['cover']==(r['kind']!='NCM' or r['damaged']) for r in rows if r['mode']=='block')
        assert all(not r['cover'] for r in rows if r['mode'] in ('reject','timeout'))
        assert all(r['expired'] for r in rows if r['mode']=='timeout')
        assert all(r['elapsed']>206400 and r['cover'] for r in rows if r['mode']=='paged')

if __name__=='__main__':
    main()
