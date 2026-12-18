"""Exercise real media-key handlers and toolbar clicks while the decoder is busy."""
import json
from pathlib import Path
import sys

from playwright.sync_api import expect, sync_playwright

ROOT = Path(__file__).resolve().parents[1]
VERSION = json.loads((ROOT/'package.json').read_text('utf8'))['version']
PROBE = """
window.actions={}
navigator.mediaSession.setActionHandler=(key,fn)=>actions[key]=fn
window.writes=0
const save=Storage.prototype.setItem
Storage.prototype.setItem=function(name,value){
  if(name==='reprise.session')writes++
  return save.call(this,name,value)
}
const make=AudioContext.prototype.createAnalyser
AudioContext.prototype.createAnalyser=function(){return window.meter=make.call(this)}
window.signal=()=>{
  const samples=new Float32Array(meter.fftSize)
  meter.getFloatTimeDomainData(samples)
  return samples.some(v=>Math.abs(v)>.00001)
}
window.delayNext=()=>{
  window.release=undefined
  const proto=BaseAudioContext.prototype,decode=proto.decodeAudioData
  proto.decodeAudioData=function(...args){
    proto.decodeAudioData=decode
    return new Promise(resolve=>{window.release=()=>resolve(decode.apply(this,args))})
  }
}
"""


def run(browser, source, case):
    compact=case=='touch'
    page=browser.new_page(viewport={'width':390,'height':844} if compact else {'width':1280,'height':800},
                          has_touch=compact)
    page.set_default_timeout(6000)
    errors=[]
    page.on('pageerror',lambda e:errors.append(str(e)))
    page.add_init_script(PROBE)
    page.goto(source.resolve().as_uri())
    page.wait_for_selector('#dock[aria-busy=false]')
    page.wait_for_function("()=>meter.context.state==='suspended'")
    if compact:
        page.locator('#expand').tap()
    page.evaluate('()=>{writes=0}')
    if case=='late-resume':
        page.evaluate("""()=>{
          const resume=AudioContext.prototype.resume
          AudioContext.prototype.resume=function(){
            return new Promise(r=>{window.finish=()=>r(resume.call(this))})
          }
          actions.play()
          actions.pause()
          finish()
        }""")
        expected=0
    else:
        if case=='timer':
            page.locator('#timer').click()
            page.locator('#minutes').fill('0')
            page.locator('#seconds').fill('1')
            page.locator('#arm').click()
        page.evaluate('()=>{delayNext();actions.nexttrack()}')
        page.wait_for_function("()=>typeof release==='function'")
        expect(page.locator('#dock')).to_have_attribute('aria-busy','true')
        expected=1
        if case=='skip':
            page.locator('#next').click()
            expected=2
        elif case=='pause':
            page.evaluate('actions.pause()')
        elif case=='stop':
            page.evaluate('actions.stop()')
        elif case=='timer':
            page.wait_for_function("()=>!document.querySelector('#timer').classList.contains('armed')")
        elif case=='touch':
            page.locator('#play').tap()
        elif case=='toggle':
            page.locator('#play').click()
            expect(page.locator('#play')).to_have_attribute('aria-label','播放')
            page.locator('#play').click()
        page.evaluate('release()')

    page.wait_for_selector('#dock[aria-busy=false]')
    page.wait_for_timeout(550)
    active=case in ('skip','toggle')
    expect(page.locator('#title')).to_have_text(['潮汐之外','玻璃花房','凌晨快车'][expected])
    expect(page.locator('#play')).to_have_attribute('aria-label','暂停' if active else '播放')
    if active:
        page.wait_for_function('()=>signal()')
    else:
        page.wait_for_function("()=>meter.context.state==='suspended'")
        assert not page.evaluate("document.body.classList.contains('playing')")
    session=page.evaluate("JSON.parse(localStorage.getItem('reprise.session'))")
    assert session['song']==session['ids'][expected],session
    if case=='skip':
        assert session['past']==[session['ids'][0]],session
        assert page.evaluate('writes')==1
    assert not errors,errors
    print(case,'OK')
    page.close()


if __name__=='__main__':
    source=Path(sys.argv[1]) if len(sys.argv)>1 else ROOT/'dist'/VERSION/'Reprise.html'
    with sync_playwright() as pw:
        browser=pw.chromium.launch(channel='msedge',args=['--mute-audio'])
        for case in ('pause','stop','late-resume','skip','toggle','touch','timer'):
            run(browser,source,case)
        browser.close()
