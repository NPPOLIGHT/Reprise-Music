"""Compare the old range repaint cadence with compositor-sampled star tracks.

Run with the new HTML as the first argument and optionally the RC3 HTML
as the second. These are browser samples, not physical display measurements.
"""
import json
import sys
from pathlib import Path
from playwright.sync_api import sync_playwright
from local_fixture import main_menu, seed

ROOT = Path(__file__).resolve().parents[1]
version = json.loads((ROOT/'package.json').read_text('utf8'))['version']
page = ROOT/(sys.argv[1] if len(sys.argv)>1 else f'dist/{version}/Reprise.html')

SAMPLE = """async () => {
  const input=document.querySelector('#progress')
  const strip=input.parentElement.querySelector('.rimWindow>i')
  const rim=document.querySelector('#play .rimWindow>i')
  const start=performance.now()
  let ticks=0, changes=0, prior, drift=0, last, rate=0
  await new Promise(done=>requestAnimationFrame(function frame(now) {
    const clock=rim.getAnimations()[0]
    const key=strip?getComputedStyle(strip).transform:input.style.getPropertyValue('--ribbon-phase')
    if(prior!==undefined && key!==prior)changes++
    if(strip) {
      const anim=strip.getAnimations()[0]
      rate=Math.max(rate,anim.playbackRate)
      const delta=Math.abs(clock.currentTime-anim.currentTime)%36000
      drift=Math.max(drift,Math.min(delta,36000-delta))
    }
    prior=key
    if(last!==undefined)ticks++
    last=now
    if(now-start<1100)requestAnimationFrame(frame)
    else done()
  }))
  const elapsed=(last-start)/1000
  return {ticks,changes,display:Math.round(ticks/elapsed),flow:Math.round(changes/elapsed),
    maxDriftMs:Math.round(drift),rate,legacy:input.style.getPropertyValue('--ribbon-phase')!==''}
}"""

def check(browser, path, previous=False):
    p=browser.new_page(viewport=dict(width=390,height=820),has_touch=True,is_mobile=True,device_scale_factor=2)
    errors=[]
    p.set_default_timeout(8000)
    p.on('pageerror',lambda error:errors.append(str(error)))
    p.goto(path.resolve().as_uri())
    seed(p)
    p.locator('#play .rimWindow>i').wait_for()
    for live in [False,True]:
        if live:
            p.locator('#play').tap()
            p.locator('#expand').tap()
        p.wait_for_timeout(950 if live else 300)
        result=p.evaluate(SAMPLE)
        print('RC3' if previous else 'new', 'live detail' if live else 'idle mini', result, flush=True)
        if not previous:
            assert result['ticks']>10 and result['changes']>=.9*result['ticks']
            assert not result['legacy'] and result['maxDriftMs']<=40
            assert result['rate']>1 if live else result['rate']==1
    if previous:
        p.close()
        return

    def track(selector):
        field=p.locator(selector)
        field.scroll_into_view_if_needed()
        p.wait_for_function("""selector=>{
          const field=document.querySelector(selector)
          const slot=field?.parentElement
          return slot?.dataset.rim==='slide' && slot.querySelector('.rimWindow>i')?.getAnimations().length===1
        }""",arg=selector)
        assert field.evaluate("""field=>{
          const mask=field.parentElement.querySelector('.rimWindow')
          const a=field.getBoundingClientRect(), b=mask.getBoundingClientRect()
          const sky=getComputedStyle(mask.firstElementChild)
          const root=getComputedStyle(document.documentElement)
          return field.type==='range' && a.width>20 && b.height>0 && b.height<a.height &&
            Math.abs(a.x-b.x)<.5 && Math.abs(a.width-b.width)<.5 &&
            Math.abs(a.top+a.height/2-b.top-b.height/2)<.5 &&
            getComputedStyle(mask).pointerEvents==='none' && mask.ariaHidden==='true' &&
            ['--near-stars','--far-stars'].every(k=>sky.backgroundImage.includes(root.getPropertyValue(k).trim())) &&
            !getComputedStyle(field).getPropertyValue('--ribbon').includes('blob:')
        }"""), selector

    track('#progress')
    p.locator('#play').tap()
    p.locator('#customize').tap()
    track('#fade')
    p.locator('#cancel').tap()
    p.wait_for_timeout(600)
    disc=p.locator('#discArt').bounding_box()
    p.touchscreen.tap(disc['x']+disc['width']/2,disc['y']+disc['height']/2)
    p.locator('#editSongCover').tap()
    track('#coverEditor input[type=range]')
    p.keyboard.press('Escape')
    if p.locator('#songArtwork').is_visible():
        p.keyboard.press('Escape')
    p.locator('#collapse').tap()
    main_menu(p)
    p.locator('#appearance').tap()
    for name in ['edgeWidth','dust','background','motion']:
        track('#'+name)
    assert not p.locator('#dock .railSlot .rimWindow').count()
    for theme in ['night','paper','lines','classic']:
        p.locator('#theme').select_option(theme)
        assert not p.locator('.railSlot .rimWindow').count()
    p.locator('#theme').select_option('prism')
    track('#edgeWidth')
    p.keyboard.press('Escape')
    main_menu(p)
    p.locator('#showEffects').tap()
    track('#level')
    p.locator('#outputsList button[data-current=true]').tap()
    assert p.locator('.eqBand').count()==10
    assert not p.locator('.eqFields .railSlot').count()
    p.locator('#backOutputs').tap()
    track('#level')
    p.keyboard.press('Escape')
    p.set_viewport_size(dict(width=1320,height=830))
    track('#volume')
    volume=p.locator('#volume')
    volume.press('Home')
    volume.press('ArrowRight')
    assert volume.input_value()=='1'
    r=volume.bounding_box()
    p.mouse.move(r['x']+6,r['y']+r['height']/2)
    p.mouse.down()
    p.mouse.move(r['x']+.82*r['width'],r['y']+r['height']/2,steps=8)
    p.mouse.up()
    assert volume.get_attribute("max")=="200" and 160<=int(volume.input_value())<=196

    for key,off,on in [('power','low','normal'),('motion','0','100')]:
        p.evaluate("([k,v])=>document.documentElement.dataset[k]=v",[key,off])
        assert not p.locator('.railSlot .rimWindow').count()
        assert volume.evaluate("e=>getComputedStyle(e).getPropertyValue('--ribbon').includes('blob:')")
        p.evaluate("([k,v])=>document.documentElement.dataset[k]=v",[key,on])
        track('#volume')
    p.emulate_media(reduced_motion='reduce')
    p.locator('.railSlot .rimWindow').first.wait_for(state='detached')
    p.emulate_media(reduced_motion='no-preference')
    track('#progress')
    p.evaluate("""()=>{Object.defineProperty(document,'hidden',{value:true,configurable:true})
        document.dispatchEvent(new Event('visibilitychange'))}""")
    assert not p.locator('.railSlot .rimWindow').count()
    p.evaluate("""()=>{delete document.hidden
        document.dispatchEvent(new Event('visibilitychange'))}""")
    track('#progress')
    assert not errors,errors
    p.close()

if __name__=='__main__':
    with sync_playwright() as pw:
        browser=pw.chromium.launch(channel='msedge',headless=True,args=['--mute-audio'])
        if len(sys.argv)>2:
            check(browser, ROOT/sys.argv[2], previous=True)
        check(browser, page)
        browser.close()
