"""Check cold analysis, output parity and cancellation in a real dedicated worker."""
from io import BytesIO
from pathlib import Path
import hashlib
import json
import subprocess

import numpy as np
from playwright.sync_api import sync_playwright
import soundfile as sf

ROOT=Path(__file__).resolve().parents[1]


def bundle():
    script="""import {build} from 'esbuild'
    const bundle=async entry=>(await build({
      entryPoints:['src/'+entry+'.ts'],format:'iife',globalName:'player',
      minify:true,write:false,bundle:true,platform:'browser',target:'chrome105'
    })).outputFiles[0].text
    const [worker,app]=await Promise.all(['worker','loader'].map(bundle))
    process.stdout.write('const ANALYSIS_WORKER='+JSON.stringify(worker)+';'+app)
    """
    return subprocess.run(['node','--input-type=module','-e',script],
                          cwd=ROOT,capture_output=True,check=True).stdout.decode('utf8')


def song(kind):
    sr=48000
    rng=np.random.default_rng(136)
    t=np.arange(sr*60)/sr
    idx=(t*2).astype(int)
    phase=2*np.pi*rng.uniform(225,520,120)[idx]*(t%.5)
    left=(.25*np.sin(phase)+rng.uniform(-.03,.03,len(t)))*np.exp(-4*(t%.5))
    stereo=np.stack([left,left*.65+np.roll(left,7)*.25],axis=1)
    stereo[32*sr:56*sr]=stereo[8*sr:32*sr]
    buf=BytesIO()
    sf.write(buf,stereo,sr,format=kind.upper())
    return dict(name='test.'+kind,mimeType='audio/'+kind,buffer=buf.getvalue())


PROBE="""async ({kind,abort})=>{
  const file=document.querySelector('input').files[0], controller=new AbortController()
  const ctx=new OfflineAudioContext(1,1,48000)
  const entry={id:'1',kind,seconds:60,file,rate:48000,name:file.name}
  let workers=0,stops=0,checks=0,transfers=0,spin=0
  const post=Worker.prototype.postMessage,stop=Worker.prototype.terminate
  Worker.prototype.terminate=function(){stops++;return stop.call(this)}
  Worker.prototype.postMessage=function(data,...args) {
    if(data.samples)workers++
    const result=post.call(this,data,...args)
    if(data.match) {
      checks++
      if(data.windows.every(c=>!c.byteLength))transfers++
      if(abort)controller.abort()
    }
    return result
  }
  const track=await player.loadTrack(entry,ctx,controller.signal,true,false)
  await Promise.all([track.details,track.artwork])
  if(workers||track.review)throw Error('Analysis on ordinary playback')
  let start=performance.now(),last=start,max=0
  function sample() {
    const now=performance.now()
    max=Math.max(max,now-last)
    last=now;spin++
  }
  const timer=setInterval(sample,4)
  await track.analyseOnDemand()
  sample()
  clearInterval(timer)
  const ms=Math.round(performance.now()-start)
  const checksum=await crypto.subtle.digest('SHA-256',track.peaks)
  const info={peaks:[...new Uint8Array(checksum)],choices:track.choices,fallback:track.fallback}
  if('page' in track.data)track.data.dispose()
  return {workers,stops,checks,transfers,spin,max:Math.round(max),ms,info,note:track.note}
}"""


def probe(browser,code,kind,fixture,abort=False):
    page=browser.new_page()
    errors=[]
    page.on('pageerror',lambda error:errors.append(str(error)))
    page.route('**/*',lambda r:r.fulfill(body='<input type=file>',content_type='text/html'))
    page.goto('https://tests.invalid/')
    page.add_script_tag(content=code)
    # Keep each Playwright message below 500 KiB including base64 expansion.
    import base64
    page.evaluate("window.parts=[]")
    for start in range(0,len(fixture['buffer']),320_000):
        raw=fixture['buffer'][start:start+320_000]
        page.evaluate("s=>parts.push(Uint8Array.from(atob(s),c=>c.charCodeAt(0)))",base64.b64encode(raw).decode('ascii'))
    page.evaluate("""name=>{
      const dt=new DataTransfer()
      dt.items.add(new File(parts,name))
      document.querySelector('input').files=dt.files
      delete window.parts
    }""",fixture['name'])
    report=page.evaluate(PROBE,dict(kind=kind.upper(),abort=abort))
    page.close()
    assert not errors,errors
    info=report.pop('info')
    signature=hashlib.sha256(json.dumps(info,sort_keys=True).encode('ascii')).hexdigest()
    print(kind,'cancel' if abort else 'normal',report,len(info['choices']),signature,flush=True)
    return report,info


if __name__=='__main__':
    with sync_playwright() as pw:
        browser=pw.chromium.launch(channel='msedge',headless=True,args=['--mute-audio'])
        code=bundle()
        for kind in ('wav','flac'):
            fixture=song(kind)
            for abort in (False,True):
                report,info=probe(browser,code,kind,fixture,abort)
                assert report['workers']==report['stops']==1
                assert report['checks']==report['transfers']>0 and not report.get('note')
                if abort:
                    assert not info.get('fallback') and not info['choices'] and report['checks']==1
                else:
                    assert info['choices'][0]['strong']
                    assert report['checks']>=3 and report['spin']>=2
        browser.close()
