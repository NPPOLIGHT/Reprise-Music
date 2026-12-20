"""Android editor touch and orientation regression in a mock WebView."""
from hashlib import sha256
from pathlib import Path
import json
import sys
from urllib.parse import urlsplit
from playwright.sync_api import sync_playwright, expect
from browser import fixture

ROOT = Path(__file__).resolve().parents[1]
VERSION = json.loads((ROOT/'package.json').read_text(encoding='utf8'))['version']
SOURCE = ROOT/(sys.argv[1] if len(sys.argv)>1 else f'dist/{VERSION}/Reprise.html')


def check(browser):
    page = browser.new_page(is_mobile=True, has_touch=True, viewport=dict(width=390, height=800),
                            user_agent='Mozilla/5.0 (Linux; Android 14) Chrome/142.0 Mobile')
    errors = []
    page.on('pageerror', lambda error: errors.append(str(error)))
    page.set_default_timeout(5500)

    def route(request):
        path = urlsplit(request.request.url).path
        if path == '/reprise.html':
            request.fulfill(path=SOURCE, content_type='text/html')
        elif path == '/library':
            request.fulfill(json=[])
        else:
            request.abort()

    page.route('**/*', route)
    page.goto('https://appassets.androidplatform.net/reprise.html')
    page.evaluate("""()=>{
      const channel=new MessageChannel()
      window.orient=[]
      channel.port1.onmessage=({data})=>{
        if(data.startsWith('window:precision:'))orient.push(data.split(':')[2])
      }
      window.postMessage('reprise-audio','*',[channel.port2])
    }""")
    loc = page.locator
    data = fixture()
    key = 'reprise.v1.' + sha256(data).hexdigest()
    saved = json.dumps(dict(selected='旧方案', shift=130, presets=[
        dict(name='旧方案', rate=8000, selection=dict(a=16000, b=72000, fade=12000, limit=3))]))
    page.evaluate('([k,s])=>localStorage.setItem(k,s)', [key, saved])
    loc('#files').set_input_files(dict(name='标记.wav', mimeType='audio/wav', buffer=data))
    expect(loc('#title')).to_have_text('标记')
    loc('#dock[aria-busy=false]').wait_for()
    loc('#expand').tap()
    loc('#customize').tap()
    expect(loc('#a')).to_have_value('00:02.000')
    expect(loc('#b')).to_have_value('00:09.000')
    expect(loc('#fadeMs')).to_have_value('1500')
    expect(loc('#repeatCount')).to_have_value('3')
    loc('#precision').tap()
    page.wait_for_function("orient.join(',')==='on'")
    cdp = page.context.new_cdp_session(page)

    def drag(marker, offsets, cancel=False):
        r = loc(marker).bounding_box()
        for i, dx in enumerate([0]+offsets):
            cdp.send('Input.dispatchTouchEvent', dict(type='touchStart' if i == 0 else 'touchMove',
                touchPoints=[dict(id=1, x=r['x']+r['width']*.5+dx, y=r['y']+r['height']*.5)]))
        cdp.send('Input.dispatchTouchEvent', dict(type='touchCancel' if cancel else 'touchEnd', touchPoints=[]))

    for theme, width, height in [('lines', 320, 568), ('classic', 568, 240), ('paper', 640, 285),
                                 ('night', 812, 350), ('prism', 844, 373)]:
        page.evaluate('t=>document.documentElement.dataset.theme=t', theme)
        page.set_viewport_size(dict(width=width, height=height))
        page.wait_for_timeout(155)
        report = page.evaluate("""()=>{
            const dialog=document.getElementById('custom')
            const targets='#precision,#precisionSteps button,#markA,#markB,#editPlay,#a,#b,.stepper button'
            const blocked=[...dialog.querySelectorAll(targets)].filter(el=>{
                const r=el.getBoundingClientRect()
                const hit=document.elementFromPoint(r.x+r.width/2,r.y+r.height/2)
                return !el.contains(hit)||r.width<40||r.height<28||r.left<0||r.right>innerWidth
            }).map(el=>el.outerHTML.slice(0,96))
            const hidden='.recipe,.fade,.previewTiming,.bottom,.editTop,#editArt'
            const extra=[...dialog.querySelectorAll(hidden)].filter(el=>el.offsetWidth)
            return {blocked,extras:extra.length,dx:dialog.scrollWidth-dialog.clientWidth,
                    dy:dialog.scrollHeight-dialog.clientHeight}
        }""")
        assert not report['blocked'] and not report['extras'], (theme, report)
        assert report['dx'] <= 1 and report['dy'] <= 1, (theme, report)

    drag('#markA span', [-130], cancel=True)
    expect(loc('#a')).to_have_value('00:02.000')
    expect(loc('#fadeMs')).to_have_value('1500')
    drag('#markA span', [-130, 0])
    expect(loc('#a')).to_have_value('00:02.000')
    expect(loc('#fadeMs')).to_have_value('1500')
    drag('#markB span', [45])
    assert loc('#b').input_value().startswith('00:09.70'), loc('#b').input_value()
    manual=loc('#b').input_value()
    buttons=loc('#nearbyPoints [data-frame]')
    expect(buttons).to_have_count(3)
    expect(loc('[data-near=b]')).to_have_attribute('aria-pressed','true')
    for width,height in [(320,568),(568,240),(844,373)]:
        page.set_viewport_size(dict(width=width,height=height))
        page.wait_for_timeout(120)
        assert page.evaluate("""()=>{
            const root=document.getElementById('custom')
            return root.scrollHeight<=root.clientHeight+1 && root.scrollWidth<=root.clientWidth+1 &&
               Array.from(document.querySelectorAll('#nearby button')).every(el=>{
                 const r=el.getBoundingClientRect()
                 return r.height>=36 && (el.disabled || el.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2)))
               })
        }"""), (width,height)
    for i in [0,2]:
        buttons.nth(i).tap()
        expect(buttons.nth(i)).to_have_attribute('aria-pressed','true')
        expect(loc('#a')).to_have_value('00:02.000')
        expect(loc('#b')).not_to_have_value(manual)
        expect(loc('#fadeMs')).to_have_value('1500')
        expect(loc('#repeatCount')).to_have_value('3')
        expect(loc('#editPlay')).to_have_attribute('aria-label','暂停')
    loc('#nearbyPoints button').last.tap()
    expect(loc('#b')).to_have_value(manual)
    assert page.evaluate('k=>localStorage.getItem(k)',key)==saved
    loc('[data-near=b]').tap()
    loc('[data-near=a]').tap()
    expect(buttons).to_have_count(3)
    expect(loc('[data-near=a]')).to_have_attribute('aria-pressed','true')
    buttons.first.tap()
    expect(loc('#b')).to_have_value(manual)
    expect(loc('#a')).not_to_have_value('00:02.000')
    loc('#nearbyPoints button').last.tap()
    expect(loc('#a')).to_have_value('00:02.000')
    expect(loc('#editPlay')).to_have_attribute('aria-label', '暂停')
    loc('#editPlay').tap()
    loc('[data-ms="1"]').tap()
    loc('[data-step="a+"]').tap()
    expect(loc('#a')).to_have_value('00:02.001')
    loc('[data-ms="100"]').tap()
    loc('[data-step="a-"]').tap()
    expect(loc('#a')).to_have_value('00:01.901')
    # Simulate a landscape IME shrinking the native WebView around the field.
    loc('#b').tap()
    page.set_viewport_size(dict(width=844, height=115))
    page.wait_for_function("document.getElementById('b').getBoundingClientRect().bottom<=innerHeight")
    loc('#b').fill('8.765')
    loc('#b').press('Enter')
    page.set_viewport_size(dict(width=844, height=373))
    expect(loc('#b')).to_have_value('00:08.765')
    assert page.evaluate('window.repriseBack()')
    page.wait_for_function("orient.join(',')==='on,off'")
    page.set_viewport_size(dict(width=375, height=812))
    expect(loc('#custom')).to_be_visible()
    expect(loc('#a')).to_have_value('00:01.901')
    expect(loc('#b')).to_have_value('00:08.765')
    expect(loc('[data-step="a+"]')).to_have_attribute('aria-label','起点推后 10 毫秒')
    loc('#cancel').tap()
    assert page.evaluate('k=>localStorage.getItem(k)', key) == saved

    # Already landscape still exposes all settings until explicitly expanded.
    page.set_viewport_size(dict(width=812, height=350))
    loc('#customize').tap()
    expect(loc('#a')).to_have_value('00:02.000')
    expect(loc('#b')).to_have_value('00:09.000')
    expect(loc('#fadeMs')).to_have_value('1500')
    expect(loc('#previewRange')).to_be_visible()
    loc('#precision').tap()
    loc('#precision').tap()
    loc('#precision').tap()
    page.keyboard.press('Escape')
    expect(loc('#custom')).to_be_visible()
    loc('#precision').tap()
    page.evaluate("document.getElementById('closeEdit').click()")
    expect(loc('#custom')).to_be_hidden()
    page.wait_for_function("orient.join(',')==='on,off,on,off,on,off,on,off'")
    assert page.evaluate('k=>localStorage.getItem(k)', key) == saved
    assert not errors, errors
    print('Mobile precision editor passed five themes, drags, 1/100 ms, native requests and original profile')

if __name__ == '__main__':
    with sync_playwright() as pw:
        browser = pw.chromium.launch(channel='msedge', headless=True, args=['--mute-audio'])
        check(browser)
        browser.close()
