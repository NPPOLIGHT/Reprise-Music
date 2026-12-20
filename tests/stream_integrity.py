"""Compare real paged FLAC PCM and exercise delayed Web Audio callbacks in Edge."""
from pathlib import Path
import subprocess
from io import BytesIO
import hashlib
import numpy as np
import soundfile as sf
from playwright.sync_api import sync_playwright
script="""import {build} from 'esbuild'
const b=await build({entryPoints:['src/stream.ts'],format:'iife',globalName:'stream',write:false,bundle:true,platform:'browser',target:'chrome105'})
process.stdout.write(b.outputFiles[0].text)"""
code=subprocess.run(['node','--input-type=module','-e',script],cwd=Path(__file__).resolve().parents[1],capture_output=True,check=True).stdout.decode('utf8')
with sync_playwright() as pw:
 browser=pw.chromium.launch(channel='msedge',headless=True,args=['--mute-audio'])
 page=browser.new_page()
 page.route('**/*',lambda r:r.fulfill(body='<input type=file>',content_type='text/html'))
 page.goto('https://tests.invalid/')
 page.add_script_tag(content=code)
 for rate in (44100,48000,96000,88200,192000):
  length=rate*13+837
  x=np.arange(length,dtype=np.float64)/rate
  y=np.stack([.68*np.cos(2*np.pi*x*90)+.07,.03+.81*np.sin(2*np.pi*x*250)],axis=1)
  for bits in [16,24]:
   f=BytesIO()
   sf.write(f,y,rate,format='FLAC',subtype=f'PCM_{bits}')
   z,s=sf.read(BytesIO(f.getvalue()),dtype='float32')
   assert rate==s
   # WebCodecs maps signed integer extremes to +/-1. libsndfile divides both by 32768.
   if bits==16:z=np.where(z>=0,z*np.float32(32768/32767),z)
   expected=[hashlib.sha256(np.array(z[:,i],'float32').tobytes()).hexdigest() for i in [0,1]]
   page.locator('input').set_input_files(dict(name='probe.flac',mimeType='audio/flac',buffer=f.getvalue()))
   r=page.evaluate("""async()=>{
    const file=document.querySelector('input').files[0]
    const source={kind:'FLAC',file,size:file.size,read:async(a,b)=>new Uint8Array(await file.slice(a,b).arrayBuffer())}
    const pages=await stream.PagedAudio.open(source,new AbortController().signal)
    const {length,sampleRate,block}=pages
    const data=await pages.read(0,length)
    const actual=[],gaps=[]
    for(let ch=0;ch<2;ch++) {
     const y=data.getChannelData(ch)
     const h=await crypto.subtle.digest('SHA-256',y)
     actual.push(Array.from(new Uint8Array(h),n=>n.toString(16).padStart(2,'0')).join(''))
     gaps.push(y.reduce((v,x)=>v+(x===0),0))
    }
    pages.dispose()
    return {length,sampleRate,block,gaps,actual}
   }""")
   assert r['length']==length and r['sampleRate']==rate and r['actual']==expected, (rate,bits,r)
 print('10/10 FLAC sample hashes verified',flush=True)
 result=page.evaluate("""async()=> {
 const result=[]
 for(const [sr,rate] of [[44100,48000],[48000,44100],[48000,48000],[96000,48000],[32000,48000],[16000,44100],[48000,96000]])for(const block of [sr*4,32768])for(const seek of [0,1337,13]) {
   const length=sr*8
   const lead=Math.ceil((seek ? .045 : .015)*rate)
   const ctx=new OfflineAudioContext(1,length*rate/sr+lead+50,rate)
   const tone=i=>.48+.1*Math.sin(i*.07)
   const data={length,block,sampleRate:sr,page:async index=>{
     const count=Math.min(block,length-index*block)
     const buffer=new AudioBuffer({sampleRate:sr,length:count,numberOfChannels:1})
     buffer.copyToChannel(Float32Array.from({length:count},(_,i)=>tone(index*block+i)),0)
     return buffer
   }}
   const gain=ctx.createGain();gain.connect(ctx.destination)
   stream.scheduleStream(ctx,data,gain,seek,undefined,undefined,()=>{},err=>{throw err})
   await new Promise(done=>setTimeout(done,20))
   const pcm=(await ctx.startRendering()).getChannelData(0)
   let worst=0,wrong=0,gaps=0,where=0
   for(let i=Math.ceil(.01*rate);i<(length-seek)*rate/sr-2;i++) {
     const delta=Math.abs(pcm[i+lead]-tone(seek+i*sr/rate))
     if(delta>worst){worst=delta;where=i}
     if(delta>.001)wrong++
     if(pcm[i+lead]===0)gaps++
   }
   if(worst>.001)result.push([sr,rate,block,seek,wrong,gaps,Math.round(worst*10000)/1e4,where])
 }
 return result
}""")
 assert result==[],result
 print('42 cross-rate and cross-page checks passed',flush=True)
 drop,rise,elapsed,total=page.evaluate("""async()=>{
 const sr=48000
 const block=sr
 const ctx=new OfflineAudioContext(1,sr*3,sr)
 const unit=new AudioBuffer({length:block,sampleRate:sr,numberOfChannels:1})
 unit.getChannelData(0).fill(.6)
 let resume
 const blocked=new Promise(done=>resume=done)
 const data={block,sampleRate:sr,length:block*2,page:async i=>{if(i)await blocked;return unit}}
 const gain=ctx.createGain()
 gain.connect(ctx.destination)
 let failed
 const player=stream.scheduleStream(ctx,data,gain,0,undefined,undefined,()=>{},e=>failed=e)
 await new Promise(done=>setTimeout(done,10))
 const suspended=ctx.suspend(1.2)
 const rendering=ctx.startRendering()
 await suspended
 const elapsed=player.elapsed(ctx.currentTime)
 resume()
 await new Promise(done=>setTimeout(done,10))
 if(failed)throw failed
 await ctx.resume()
 const y=(await rendering).getChannelData(0)
 let drop=0,rise=0
 for(let i=sr*.98;i<sr*1.5;i++) {
   drop=Math.max(drop,y[i-1]-y[i])
   rise=Math.max(rise,y[i]-y[i-1])
 }
 return [drop,rise,elapsed,player.elapsed(ctx.currentTime)]
}""")
 assert (elapsed,total)==(48000,96000) and 0<rise<.0022 and 0<drop<.0022, (drop,rise,elapsed,total)
 print('Late page, maximum release and restart step',drop,rise,flush=True)
 browser.close()
