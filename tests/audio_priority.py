"""Start while an old audio-device suspend is still in flight. Offline fixtures only."""
import sys
from pathlib import Path
from tempfile import TemporaryDirectory
from playwright.sync_api import expect, sync_playwright
from playback_cache import ROOT, VERSION, fixtures

PROBE = """
const make=AudioContext.prototype.createAnalyser
AudioContext.prototype.createAnalyser=function(){return window.meter=make.call(this)}
const suspend=AudioContext.prototype.suspend
AudioContext.prototype.suspend=function(){
  if(!window.delaySuspend)return suspend.call(this)
  window.delaySuspend=false
  return new Promise((resolve,reject)=>{
    window.completeSuspend=()=>suspend.call(this).then(resolve,reject)
  })
}
window.level=()=>{
  const pcm=new Float32Array(meter.fftSize)
  meter.getFloatTimeDomainData(pcm)
  return pcm.some(x=>Math.abs(x)>.00001)
}
"""

def test(page,paths):
    page.wait_for_selector('#dock[aria-busy=false]')
    page.locator('#files').set_input_files(paths)
    songs=page.locator('#songs .songButton')
    expect(songs).to_have_count(2)
    songs.first.click()
    page.wait_for_function('()=>level()')
    page.evaluate('window.delaySuspend=true')
    page.locator('#play').click()
    page.wait_for_function('()=>typeof window.completeSuspend==="function"')
    songs.last.click()
    page.wait_for_selector('#songs li:last-child.current')
    page.evaluate('window.completeSuspend()')
    page.wait_for_timeout(350)
    state=page.evaluate('[meter.context.state,document.body.classList.contains("playing")]')
    assert state==['running',True],state
    page.wait_for_function('()=>level()', timeout=3500)
    expect(page.locator('#elapsed')).not_to_have_text('00:00',timeout=3200)

    # An unavailable image encoder must not block the audio or editor.
    page.evaluate("""()=>{
      HTMLCanvasElement.prototype.toDataURL=()=>{throw Error('unavailable canvas')}
      window.createImageBitmap=()=>new Promise(()=>{})
    }""")
    songs.first.click()
    page.wait_for_selector('#songs li:first-child.current',timeout=3000)
    page.wait_for_timeout(180)
    page.wait_for_function('()=>level()',timeout=3000)
    compact=not page.locator('#customize').is_visible()
    if compact:
        page.locator('#expand').click()
    page.locator('#customize').click()
    expect(page.locator('#custom')).to_be_visible()
    page.locator('#cancel').click()
    if compact:
        page.locator('#collapse').click()
    for i in [1,0,1,0,1]:
        songs.nth(i).evaluate('(b)=>b.click()')
    page.wait_for_selector('#songs li:last-child.current')
    page.wait_for_timeout(300)
    page.wait_for_function('()=>level()',timeout=3000)
    expect(page.locator('#elapsed')).not_to_have_text('00:00',timeout=3200)
    page.locator('#play').click()
    page.wait_for_function('()=>meter.context.state==="suspended"',timeout=3000)

if __name__=='__main__':
    path=Path(sys.argv[1]) if len(sys.argv)>1 else ROOT/'dist'/VERSION/'Reprise.html'
    # Edge may corrupt multi-MiB inline Playwright payloads in atob().
    # Keep both source files alive through delayed reads and rapid replay.
    with TemporaryDirectory(prefix='reprise-audio-') as directory, sync_playwright() as pw:
        paths=[]
        for item in fixtures():
            file=Path(directory)/item['name']
            file.write_bytes(item['buffer'])
            assert file.read_bytes()==item['buffer']
            paths.append(file)
        browser=pw.chromium.launch(channel='msedge',args=['--mute-audio'])
        for size in [(1280,800),(412,890)]:
            page=browser.new_page(viewport=dict(zip(('width','height'),size)))
            errors=[]
            page.on('pageerror',lambda e:errors.append(str(e)))
            page.add_init_script(PROBE)
            page.goto(path.resolve().as_uri())
            test(page,paths)
            assert not errors,errors
            print(size,'late suspend, PCM, unavailable artwork, rapid replay, idle OK')
            page.close()
        browser.close()
