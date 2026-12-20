"""A current-row tap opens the player without seeking or replacing Play Next."""
import json
import re
from pathlib import Path
import sys
from local_fixture import seed
from urllib.parse import urlsplit
from playwright.sync_api import expect, sync_playwright

ROOT = Path(__file__).resolve().parents[1]
VERSION = json.loads((ROOT / 'package.json').read_text('utf8'))['version']
HTML = ROOT / (sys.argv[1] if len(sys.argv) > 1 else f'dist/{VERSION}/Reprise.html')


def exercise(browser, mobile):
    page = browser.new_page(is_mobile=mobile, has_touch=mobile,
                            viewport={'width': 375, 'height': 812} if mobile else
                                     {'width': 1240, 'height': 800})
    page.set_default_timeout(7000)
    errors = []
    page.on('pageerror', lambda e: errors.append(str(e)))
    if mobile:
        def route(request):
            path = urlsplit(request.request.url).path
            if path == '/reprise.html':
                request.fulfill(path=HTML, content_type='text/html')
            elif path == '/library':
                request.fulfill(json=[])
            else:
                request.abort()
        page.route('**/*', route)
        page.goto('https://appassets.androidplatform.net/reprise.html')
    else:
        page.goto(HTML.resolve().as_uri())
    seed(page)
    if mobile:
        page.evaluate("""()=>{
          const channel=new MessageChannel()
          window.host=channel.port1
          window.postMessage('reprise-audio','*',[channel.port2])
        }""")
        page.evaluate("host.postMessage('thermal:limit')")
        expect(page.locator('html')).to_have_attribute('data-power','low')
        assert page.evaluate("localStorage.getItem('reprise.saver')") is None
        page.evaluate("host.postMessage('thermal:normal')")
        expect(page.locator('html')).to_have_attribute('data-power','normal')

    def hit(selector):
        element = page.locator(selector)
        element.tap() if mobile else element.click()
    page.evaluate("document.documentElement.dataset.theme='lines'")
    hit('#songs .current .songButton')
    page.wait_for_selector('body.playing')
    page.evaluate("""()=>{
        const progress=document.querySelector('#progress')
        progress.valueAsNumber=350
        progress.dispatchEvent(new Event('input'))
        progress.dispatchEvent(new Event('change'))
    }""")
    page.wait_for_function("()=>document.querySelector('#progress').valueAsNumber>=350")
    hit('#songs li:nth-child(3) .rowMore')
    hit('#nextUp')
    expect(page.locator('#songMenu')).to_be_hidden()
    for entry in ['#songs .current .songButton','#tracks .current .item']:
        if entry.startswith('#tracks'):
            hit('#queue')
        position = int(page.locator('#progress').input_value())
        hit(entry)
        expect(page.locator('#detail')).to_be_visible()
        expect(page.locator('#drawer')).to_be_hidden()
        expect(page.locator('#discArt')).to_have_css('filter','none')
        expect(page.locator('body')).to_have_class(re.compile(r'\bplaying\b'))
        page.wait_for_function("prev=>document.querySelector('#progress').valueAsNumber>prev",
                               arg=position,timeout=2000)
        assert int(page.locator('#progress').input_value()) > position >= 350
        hit('#collapse')
    if mobile:
        hit('#expand')
    hit('#next')
    expect(page.locator('#title')).to_have_text('凌晨快车')
    assert not errors, errors
    page.close()


if __name__=='__main__':
    with sync_playwright() as pw:
        browser=pw.chromium.launch(channel='msedge',headless=True,args=['--mute-audio'])
        for mobile in [True,False]:
            exercise(browser,mobile)
        browser.close()
    print('Mobile and desktop same-row taps, queue preservation, full-colour artwork and thermal recovery passed')
