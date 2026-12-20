"""Global volume remains at or below unity, independent of AudioWorklet support."""
from pathlib import Path
from playwright.sync_api import sync_playwright,expect
import sys, json
from local_fixture import seed
with sync_playwright() as pw:
 b=pw.chromium.launch(channel='msedge',args=['--mute-audio'])
 root=Path(__file__).resolve().parents[1]
 version=json.loads((root/'package.json').read_text('utf8'))['version']
 f=(root/(sys.argv[1] if len(sys.argv)>1 else f'dist/{version}/Reprise.html')).resolve()
 for mode in ['active','missing','rejected']:
  p=b.new_page(viewport={'width':1280,'height':820})
  p.set_default_timeout(6000)
  errors=[]
  p.on('pageerror',lambda e:errors.append(str(e)))
  p.add_init_script("""window.limiter=[]
   const connect=AudioNode.prototype.connect
   AudioNode.prototype.connect=function(dest,...args){
     if(window.AudioWorkletNode && this instanceof AudioWorkletNode && this.parameters.has('attack'))limiter.push(this)
     return connect.call(this,dest,...args)
   }
   if(localStorage.getItem('reprise.volume')===null)localStorage.setItem('reprise.volume','175')
   """+{'active':'','missing':"Object.defineProperty(AudioContext.prototype,'audioWorklet',{value:undefined})",'rejected':"Worklet.prototype.addModule=()=>Promise.reject(Error('unsupported'))"}[mode])
  p.goto(f.as_uri())
  g=p.locator
  seed(p)
  g('#play').click()
  g('body.playing').wait_for()
  vol=g('#volume')
  expect(vol).to_have_attribute('max','100')
  expect(vol).to_have_value('100')
  vol.press('End')
  expect(vol).to_have_value('100')
  g('#mute').click()
  expect(vol).to_have_value('0')
  g('#mute').click()
  expect(vol).to_have_value('100')
  g('#showEffects').click()
  expect(g('#volumeFallback,#volumeScale')).to_have_count(0)
  expect(g('#loudness')).to_have_text('100%')
  expect(g('#level')).to_have_attribute('max','100')
  g('#level').fill('42')
  expect(vol).to_have_value('42')
  expect(g('#loudness')).to_have_text('42%')
  assert p.evaluate('limiter.length')==0
  p.reload()
  g('#dock[aria-busy=false]').wait_for()
  expect(vol).to_have_value('42')
  print(mode,'unity ceiling, mute and volume persistence passed')
  assert not errors,errors
  p.close()
 b.close()
