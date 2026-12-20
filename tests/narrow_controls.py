"""Check touch targets in the five mobile layouts using local test recordings."""
from pathlib import Path
import json
import sys
from playwright.sync_api import sync_playwright
from local_fixture import seed

ROOT=Path(__file__).resolve().parents[1]
version=json.loads((ROOT/'package.json').read_text('utf8'))['version']
page=ROOT/(sys.argv[1] if len(sys.argv)>1 else f'dist/{version}/Reprise.html')

with sync_playwright() as pw:
    browser=pw.chromium.launch(channel='msedge',headless=True,args=['--mute-audio'])
    p=browser.new_page(is_mobile=True,has_touch=True,viewport={'width':320,'height':640})
    errors=[]
    p.on('pageerror',lambda e:errors.append(str(e)))
    p.set_default_timeout(6000)
    p.goto(page.resolve().as_uri())
    seed(p)
    p.locator('#dock[aria-busy=false]').wait_for()
    def target(selector,count=1):
        boxes=p.locator(selector).evaluate_all("""nodes=>nodes.map(el=>{
            const r=el.getBoundingClientRect()
            const hit=el.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2))
            return [r.width,r.height,hit]
        })""")
        assert len(boxes)==count and all(w>=24 and h>=24 and hit for w,h,hit in boxes),(selector,boxes)
    for theme in ('classic','paper','lines','night','prism'):
        p.evaluate('theme=>document.documentElement.dataset.theme=theme',theme)
        target('#progress')
        r=p.locator('#progress').bounding_box()
        # Tap the newly reachable area above the narrow visual rail.
        p.touchscreen.tap(round(r['width']*.37),round(r['y']+2))
        p.wait_for_timeout(80)
        assert 300<int(p.locator('#progress').input_value())<445,theme
        p.locator('#expand').tap()
        assert p.locator('#currentLine').is_hidden(),theme
        target('#infinite')
        target('#progress')
        p.locator('#customize').tap()
        p.locator('#custom[open]').wait_for()
        p.wait_for_timeout(250)
        target('#custom .stepper button',4)
        assert p.evaluate("""()=>[...document.querySelectorAll('#custom .stepper input')]
          .every(e=>e.scrollWidth<=e.clientWidth+1)"""),theme
        p.locator('#cancel').tap()
        p.locator('#collapse').tap()
        # The compact timeline becomes a target after the dismissal animation.
        p.locator('#detail').wait_for(state='hidden')
    # Simulate the visibility signal delivered by a backgrounded WebView.
    phase=lambda:p.locator('#play').evaluate("el=>el.querySelector('.rimWindow>i')?.getAnimations()[0]?.currentTime??0")
    p.wait_for_timeout(300)
    p.evaluate("""()=>{Object.defineProperty(document,'hidden',{value:true,configurable:true})
        document.dispatchEvent(new Event('visibilitychange'))}""")
    frozen=phase()
    p.wait_for_timeout(300)
    assert frozen==phase()
    p.evaluate("""()=>{delete document.hidden
        document.dispatchEvent(new Event('visibilitychange'))}""")
    p.wait_for_timeout(320)
    assert frozen!=phase()
    assert not errors,errors
    print('Five 320px themes, mini-player seek, expanded controls, loop steppers and hidden rim passed')
    browser.close()
