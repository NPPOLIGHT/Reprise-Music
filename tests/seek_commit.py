"""Check real Chromium range events, transport scheduling, and the Android media bridge."""
from android_art import ANDROID, HOST, SOURCE
from local_fixture import seed
from mobile_gestures import UA
from playwright.sync_api import sync_playwright


def check(browser):
    page = browser.new_page(viewport=dict(width=390, height=844), has_touch=True,
                            is_mobile=True, user_agent=UA)
    page.set_default_timeout(6000)
    errors = []
    page.on('pageerror', lambda e: errors.append(str(e)))
    page.route('**/*', lambda r: r.fulfill(path=SOURCE.resolve(), content_type='text/html')
               if r.request.url.endswith('.html') else r.fulfill(json=[]))
    page.goto(ANDROID + '/reprise.html')
    page.evaluate(HOST)
    seed(page)
    page.wait_for_function('()=>mock.state?.duration>22000')
    page.locator('#expand').tap()
    page.locator('#detail').wait_for()
    page.wait_for_timeout(320)
    page.evaluate("""()=>{
        // Observe the offsets passed to Web Audio without changing the samples.
        const start=AudioBufferSourceNode.prototype.start
        window.offsets=[]
        AudioBufferSourceNode.prototype.start=function(...args){
            offsets.push(args[1]??0)
            return start.apply(this,args)
        }
        window.positions=()=>mock.events.filter(e=>!e.art).map(e=>e.position)
    }""")
    bar = page.locator('#progress')
    play = page.locator('#play')
    cdp = page.context.new_cdp_session(page)

    def jump():
        page.evaluate("mock.host.postMessage('seek:22000')")
        page.wait_for_function('()=>mock.state?.position===22000')
        page.evaluate('()=>{mock.events.length=0;offsets.length=0}')

    def touch(kind, ratio=None):
        r = bar.bounding_box()
        points = [] if ratio is None else [
            dict(id=1, x=r['x']+r['width']*ratio, y=r['y']+r['height']*.5)]
        cdp.send('Input.dispatchTouchEvent', dict(type='touch'+kind, touchPoints=points))

    def drag_start(cancel=False):
        touch('Start', .69)
        for value in [.53, .31, .13, .05, 0]:
            touch('Move', value)
        # A long drag previews the target without rescheduling on every move.
        page.wait_for_function("()=>document.querySelector('#progress').value==='0'")
        assert not page.evaluate('positions().length || offsets.length')
        touch('Cancel' if cancel else 'End')
        page.wait_for_timeout(120)

    for mode in ('cancel', 'release', 'lost-change', 'keyboard'):
        jump()
        if mode == 'keyboard':
            bar.press('Home')
            page.wait_for_timeout(120)
        else:
            if mode == 'lost-change':
                bar.evaluate("""el=>el.addEventListener('change', e=>e.stopImmediatePropagation(),
                                                         {capture:true,once:true})""")
            drag_start(mode == 'cancel')
        assert bar.input_value() == '0' and page.locator('#elapsed').inner_text() == '00:00'
        updates = page.evaluate('positions()')
        assert updates == [0], (mode, updates)
        assert not page.evaluate('mock.state.playing || offsets.length')
        play.tap()
        page.wait_for_function('()=>mock.state?.playing && offsets.length>0')
        assert page.evaluate('offsets') == [0], (mode, page.evaluate('offsets'))
        page.wait_for_function("()=>document.querySelector('#progress').valueAsNumber>0")
        play.tap()
        page.wait_for_function('()=>!mock.state.playing')
        assert page.evaluate('mock.state.position<5000')

    # With playback running a normal release emits several native events.
    # Exactly one source should replace the old one, also when cancelled.
    play.tap()
    page.wait_for_function('()=>mock.state.playing')
    for cancel in (False, True):
        jump()
        drag_start(cancel)
        assert page.evaluate('mock.state.playing && offsets.length===1 && offsets[0]===0')
        page.wait_for_function("()=>document.querySelector('#progress').valueAsNumber>0")
    play.tap()
    page.wait_for_function('()=>!mock.state.playing')

    # Mouse and standalone change events still support nonzero seeks.
    jump()
    rect = bar.bounding_box()
    page.mouse.click(rect['x']+rect['width']*.5, rect['y']+rect['height']*.5)
    page.wait_for_function('()=>mock.state?.position>30000')
    assert page.evaluate('positions().length===1')
    bar.evaluate("el=>{el.value='250';el.dispatchEvent(new Event('change'))}")
    page.wait_for_function('()=>Math.abs(mock.state.position-mock.state.duration/4)<1')
    assert not errors, errors
    page.close()


if __name__ == '__main__':
    with sync_playwright() as pw:
        browser = pw.chromium.launch(channel='msedge', args=['--mute-audio'])
        try:
            check(browser)
            print('Seek and resume passed for cancelled, normal, interrupted, keyboard, mouse and live gestures.')
        finally:
            browser.close()
