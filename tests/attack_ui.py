"""Legacy attack settings must not add a processor or a second volume control."""
from playwright.sync_api import expect, sync_playwright
from android_art import ANDROID, HOST, SOURCE
from local_fixture import main_menu, seed

TRACE = """
  const connect=AudioNode.prototype.connect
  window.attacks=[]
  AudioNode.prototype.connect=function(dest,...args){
    if(this instanceof AudioWorkletNode && this.parameters.has('attack'))attacks.push(this)
    return connect.call(this,dest,...args)
  }
"""

def check(browser, missing=False):
    page = browser.new_page(viewport=dict(width=320, height=740), has_touch=True, is_mobile=True)
    page.set_default_timeout(7000)
    errors = []
    page.on('pageerror', lambda e: errors.append(str(e)))
    page.add_init_script(TRACE)
    if missing:
        page.add_init_script("Object.defineProperty(AudioContext.prototype,'audioWorklet',{value:undefined})")
    g = page.locator
    active = g('#outputsList button[data-current=true]')
    toggle = g('#normalize')
    headset, speaker = '蓝牙 · Wireless Headset', '本机扬声器'
    page.add_init_script("""
        if(!localStorage.getItem('reprise.volume')){
          localStorage.setItem('reprise.attack.v1.本机扬声器','1')
          localStorage.setItem('reprise.enhance.v1.本机扬声器','1')
          localStorage.setItem('reprise.volume','196')
          localStorage.setItem('reprise.direct.volume.v1','37')
        }
    """)

    def serve(request):
        if request.request.url == ANDROID+'/reprise.html':
            request.fulfill(path=SOURCE.resolve(), content_type='text/html')
        elif request.request.url == ANDROID+'/library':
            request.fulfill(json=[])
        else:
            request.abort()

    def route(name):
        page.evaluate('s=>mock.host.postMessage(s)', 'route:'+name)
        expect(active).to_contain_text(name)

    def start():
        page.goto(ANDROID+'/reprise.html')
        page.evaluate(HOST)
        seed(page)
        g('#play').tap()
        g('body.playing').wait_for()
        main_menu(page)
        g('#showEffects').tap()
        expect(toggle).to_have_accessible_name('音量均衡')
        expect(g('#effects input[type=checkbox]')).to_have_count(1)
        expect(g('#level')).to_have_attribute('max', '100')
        expect(g('#volume')).to_have_attribute('max', '100')

    def verify(on, level):
        expect(toggle).to_be_checked(checked=on)
        expect(g('#level')).to_have_value(str(level))
        expect(g('#volume')).to_have_value(str(level))
        expect(g('body.playing')).to_have_count(1)
        assert page.evaluate('attacks.length') == 0

    page.route('**/*', serve)
    start()
    verify(False, 37)
    for skin in ['prism', 'classic', 'paper', 'night', 'lines']:
        page.evaluate('s=>document.documentElement.dataset.theme=s', skin)
        assert toggle.evaluate("""el=>[el,el.closest('.panelBody'),el.labels[0]]
            .every(x=>x.clientWidth>0 && x.scrollWidth<=x.clientWidth+1)"""), skin
    g('#level').fill('55')
    toggle.check()
    verify(True, 55)
    expect(g('#normalizationStatus')).not_to_have_text('')
    for name in [speaker, headset]:
        route(name)
        verify(True, 55)
        active.tap()
        expect(g('#effects input[type=checkbox],#gainMode,#attackChoice,#spatialChoice')).to_have_count(0)
        expect(g('.eqFields input')).to_have_count(10)
        g('#backOutputs').tap()
    start()
    verify(True, 55)
    toggle.uncheck()
    verify(False, 55)
    assert page.evaluate("localStorage.getItem('reprise.attack.v1.本机扬声器')") == '1'
    assert page.evaluate("localStorage.getItem('reprise.enhance.v1.本机扬声器')") == '1'
    assert not errors, errors
    page.close()


if __name__ == '__main__':
    with sync_playwright() as pw:
        edge = pw.chromium.launch(channel='msedge', args=['--mute-audio'])
        check(edge)
        check(edge, missing=True)
        edge.close()
        print('Single normalization control, legacy migration, route changes, reload, five themes and fallback passed')
