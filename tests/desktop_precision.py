"""Validate precision editing with a mouse and keyboard on a desktop WebView."""
from hashlib import sha256
import json

from playwright.sync_api import expect, sync_playwright
from browser import fixture
from mobile_precision import SOURCE


def check(page):
    errors = []
    page.on('pageerror', lambda e: errors.append(str(e)))
    page.set_default_timeout(7500)
    loc = page.locator
    assert page.evaluate('matchMedia("(pointer:fine)").matches')
    audio = fixture()
    key = 'reprise.v1.' + sha256(audio).hexdigest()
    saved = json.dumps(dict(selected='原方案', shift=130, presets=[
        dict(name='原方案', rate=8000, selection=dict(a=16000, b=72000, fade=12000, limit=3))]))
    page.evaluate('([k,v])=>localStorage.setItem(k,v)', [key, saved])
    loc('#files').set_input_files(dict(name='标记.wav', mimeType='audio/wav', buffer=audio))
    expect(loc('#title')).to_have_text('标记')
    loc('#dock[aria-busy=false]').wait_for()
    loc('#customize').click()
    expect(loc('#precision')).to_have_text('精细调节')
    loc('#precision').click()
    expect(loc('#precision')).to_have_text('返回编辑')
    expect(loc('#a')).to_have_value('00:02.000')
    expect(loc('#b')).to_have_value('00:09.000')
    box = loc('#markB span').bounding_box()
    x, y = box['x']+box['width']/2, box['y']+box['height']/2
    page.mouse.move(x, y)
    page.mouse.down()
    page.mouse.move(x+loc('#wave').bounding_box()['width']*.058, y, steps=7)
    page.mouse.up()
    manual = loc('#b').input_value()
    assert manual.startswith('00:09.6') or manual.startswith('00:09.70'), manual
    points = loc('#nearbyPoints [data-frame]')
    expect(points).to_have_count(3)
    expect(loc('[data-near=b]')).to_have_attribute('aria-pressed', 'true')
    for theme, width, height in [('prism', 1280, 720), ('lines', 1024, 640),
                                 ('paper', 960, 540), ('classic', 1536, 864), ('night', 1920, 1080)]:
        page.set_viewport_size(dict(width=width, height=height))
        page.evaluate('t=>document.documentElement.dataset.theme=t', theme)
        page.wait_for_timeout(150)
        assert page.evaluate("""()=>{
          const root=document.querySelector('#custom')
          const targets='#precision,#precisionSteps button,#nearby button,#markA,#markB,#a,#b,#editPlay'
          return root.scrollWidth<=root.clientWidth+1 && root.scrollHeight<=root.clientHeight+1 &&
            [...root.querySelectorAll(targets)].every(b=>{
              const r=b.getBoundingClientRect()
              return r.width>0 && r.height>0 && (b.disabled ||
                b.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2)))
            })
        }"""), theme
    for endpoint, original in [('b', manual), ('a', '00:02.000')]:
        if endpoint == 'a':
            loc('[data-near=a]').click()
            expect(points).to_have_count(3)
        points.first.click()
        expect(loc('#'+endpoint)).not_to_have_value(original)
        expect(loc('#editPlay')).to_have_attribute('aria-label', '暂停')
        expect(loc('#fadeMs')).to_have_value('1500')
        expect(loc('#repeatCount')).to_have_value('3')
        loc('#nearbyPoints button').last.click()
        expect(loc('#a')).to_have_value('00:02.000')
        expect(loc('#b')).to_have_value(manual)
    loc('[data-ms="1"]').click()
    loc('#markA').press('ArrowRight')
    expect(loc('#a')).to_have_value('00:02.001')
    loc('#markA').press('Shift+ArrowLeft')
    expect(loc('#a')).to_have_value('00:01.901')
    page.keyboard.press('Escape')
    expect(loc('#previewRange')).to_be_visible()
    expect(loc('#a')).to_have_value('00:01.901')
    loc('#cancel').click()
    expect(loc('#custom')).to_be_hidden()
    assert page.evaluate('k=>localStorage.getItem(k)', key) == saved
    assert not errors, errors
    print('Desktop precision passed five themes, mouse drag, A/B preview, undo, keys and cancel')


if __name__ == '__main__':
    with sync_playwright() as pw:
        browser = pw.chromium.launch(channel='msedge', args=['--mute-audio'])
        page = browser.new_page(viewport=dict(width=1366, height=768))
        page.goto(SOURCE.resolve().as_uri())
        check(page)
        browser.close()
