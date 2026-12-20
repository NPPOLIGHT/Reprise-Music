"""Offline render the actual paged path, including crossed seam and page boundaries."""
from pathlib import Path
import subprocess
from playwright.sync_api import sync_playwright

ROOT=Path(__file__).resolve().parents[1]
def run():
    code=subprocess.check_output(['node','--input-type=module','-e',"""
    import {build} from 'esbuild'
    const b=await build({entryPoints:['src/stream.ts'],bundle:true,write:false,globalName:'stream'})
    process.stdout.write(b.outputFiles[0].text)"""],cwd=ROOT).decode()
    with sync_playwright() as pw:
        browser=pw.chromium.launch(channel='msedge',args=['--mute-audio'])
        page=browser.new_page()
        page.add_script_tag(content=code)
        for case in [(44100,48000,12000),(44100,48000,17000),(96000,48000,30000),
                     (192000,48000,54000),(48000,44100,9000),(48000,96000,9000),(48000,48000,18000)]:
            result=page.evaluate("""async ([sr,rate,hz])=>{
              const quiet=hz>rate/2
              // A deliberately non-aligned seek. The loop is an integer
              // number of cycles but unrelated to chunk lengths.
              const offset=1337,loop={a:sr+137,b:sr*2.5+137,fade:0}
              const block=32768,length=sr*4,frames=sr*5
              const lead=Math.ceil(.045*rate)
              const ctx=new OfflineAudioContext(2,rate*5+lead,rate)
              const table=new Map()
              const source={sampleRate:sr,length,numberOfChannels:2,block,page:async i=>{
                if(table.has(i))return table.get(i)
                const count=Math.min(block,length-i*block)
                const data=new AudioBuffer({sampleRate:sr,length:count,numberOfChannels:2})
                for(let ch=0;ch<2;ch++)data.copyToChannel(Float32Array.from({length:count},
                  (_,k)=>.7*Math.sin((i*block+k)*2*Math.PI*hz/sr+ch*.6)),ch)
                table.set(i,data)
                return data
              }}
              let complete,failed
              const ready=new Promise((resolve,reject)=>{complete=resolve;failed=reject})
              const create=ctx.createBufferSource.bind(ctx)
              ctx.createBufferSource=()=>{
                const node=create(),stop=node.stop.bind(node)
                node.stop=(t)=>{stop(t);if(t>=5+.04499)complete()}
                return node
              }
              const gain=ctx.createGain();gain.connect(ctx.destination)
              const t=performance.now()
              const voice=stream.scheduleStream(ctx,source,gain,offset,loop,frames,()=>{},failed)
              await Promise.race([ready,new Promise((_,reject)=>setTimeout(()=>reject(Error('no audio')),5000))])
              const ms=performance.now()-t
              const output=await ctx.startRendering()
              let residual=0,peak=0,worst=0,attenuation=0
              for(let ch=0;ch<2;ch++) {
                const y=output.getChannelData(ch)
                let aa=0,bb=0,ab=0
                for(let i=rate/10;i<rate*4.95;i++){
                   const a=y[lead+i],b=.7*Math.sin((offset/sr+i/rate)*2*Math.PI*hz+ch*.6)
                   peak=Math.max(peak,Math.abs(a))
                   aa+=a*a;bb+=b*b;ab+=a*b
                }
                const scale=quiet?0:ab/bb
                if(!quiet)attenuation=Math.max(attenuation,Math.abs(1-scale))
                residual=Math.max(residual,(quiet?aa:aa-ab*ab/bb)/(4.85*rate))
                for(let i=rate/10;i<rate*4.95;i++) {
                  const b=.7*Math.sin((offset/sr+i/rate)*2*Math.PI*hz+ch*.6)
                  worst=Math.max(worst,Math.abs(y[lead+i]-scale*b))
                }
              }
              return {attenuation,db:10*Math.log10(Math.max(residual,1e-18)),peak,worst,ms,frames:voice.elapsed(20)}
            }""",case)
            print(case,result,flush=True)
            assert result['frames']==case[0]*5 and result['db']<-61 and result['worst']<.003
            assert result['peak']<.002 if case[2]>case[1]/2 else result['attenuation']<.02 and result['peak']<.71
        browser.close()

if __name__=='__main__':
    run()
