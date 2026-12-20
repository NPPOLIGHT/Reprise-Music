"""Check mobile sheet transitions and touch routing against the packaged offline player."""
import json
from pathlib import Path
import sys

from playwright.sync_api import sync_playwright, expect

ROOT = Path(__file__).resolve().parents[1]


def verify(page):
    cdp = page.context.new_cdp_session(page)
    find = page.locator
    timer = find('#timerPanel')
    page.locator('#dock[aria-busy=false]').wait_for()

    def settled(selector='#timerPanel'):
        page.wait_for_function("""s=>{
          const el=document.querySelector(s)
          return el?.open && Math.abs(el.getBoundingClientRect().bottom-innerHeight)<1 &&
            !el.getAnimations().some(a=>a.transitionProperty==='translate')
        }""", arg=selector)

    def drag(selector, dy=150, dx=0, cancel=False):
        box = find(selector).bounding_box()
        for step in range(9):
            x = box['x'] + box['width'] * .45 + dx * step / 8
            y = box['y'] + box['height'] * .5 + dy * step / 8
            cdp.send('Input.dispatchTouchEvent', {
                'type': 'touchMove' if step else 'touchStart',
                'touchPoints': [{'id': 1, 'x': x, 'y': y}],
            })
        offset = page.evaluate("""()=>document.querySelector('dialog[data-pulling]')
                               ?.getBoundingClientRect().bottom-innerHeight""")
        cdp.send('Input.dispatchTouchEvent', {
            'type': 'touchCancel' if cancel else 'touchEnd', 'touchPoints': [],
        })
        return offset

    # Sample the real transition at three points, independent of machine frame rate.
    for theme in ['classic', 'paper', 'night', 'lines', 'prism']:
        page.evaluate("theme=>document.documentElement.dataset.theme=theme", theme)
        for exiting in (False, True):
            opened, a, b, c = page.evaluate("""exit=>{
              const box=document.querySelector('#timerPanel')
              if(exit)box.querySelector('.dialogTitle button').click()
              else document.querySelector('#timer').click()
              const motion=box.getAnimations().find(a=>a.transitionProperty==='translate')
              const sample=f=>{
                motion.currentTime=motion.effect.getTiming().duration*f
                return box.getBoundingClientRect().bottom-innerHeight
              }
              return [box.open,sample(.01),sample(.5),sample(.95)]
            }""", exiting)
            assert opened != exiting
            if exiting:
                assert a < b < c and c > 120, (theme, a, b, c)
                expect(timer).to_be_hidden()
            else:
                assert a > b > c and a > 120, (theme, a, b, c)
                settled()

    find('#timer').evaluate('el=>el.click()')
    settled()
    for dy, cancel in [(25, False), (160, True)]:
        assert abs(drag('#timerTitle', dy, cancel=cancel) - dy) < 1
        settled()
    drag('#timerStatus', 15, dx=105)
    drag('#minutes')
    settled()
    assert abs(drag('#timerStatus') - 150) < 1
    expect(timer).to_be_hidden()
    assert not find('#timer').evaluate("el=>el.classList.contains('armed')")

    for trigger, selector in [('#queue', '#drawer'), ('#appearance', '#looks'),
                              ('#stats', '#statsPanel'), ('#showEffects', '#effects')]:
        find(trigger).evaluate('el=>el.click()')
        settled(selector)
        assert abs(drag(selector + ' :is(.dialogTitle,.drawerHead)') - 150) < 1
        expect(find(selector)).to_be_hidden()
    expect(find('#effects')).to_have_count(0)
    page.evaluate("""()=>{
      const open=()=>document.querySelector('#showEffects').click()
      open()
      document.querySelector('#effects').close()
      open()
    }""")
    settled('#effects')
    expect(find('#effects')).to_have_count(1)
    assert page.evaluate('window.repriseBack()')
    expect(find('#effects')).to_have_count(0)

    # On a short screen the same drag first scrolls the content back to its top.
    page.set_viewport_size(dict(width=320, height=460))
    find('#timer').evaluate('el=>el.click()')
    settled()
    drag('#timerStatus', -75)
    page.wait_for_function("document.querySelector('#timerPanel').scrollTop>0")
    timer.evaluate('el=>el.scrollTop=45')
    drag('#timerStatus')
    page.wait_for_function("document.querySelector('#timerPanel').scrollTop===0")
    settled()
    page.keyboard.press('Escape')
    expect(timer).to_be_hidden()
    page.set_viewport_size(dict(width=390, height=844))
    for low_power in (False, True):
        page.emulate_media(reduced_motion='no-preference' if low_power else 'reduce')
        page.evaluate("low=>document.documentElement.dataset.power=low?'low':'normal'", low_power)
        for selector in ['#timer', '#timerPanel .dialogTitle button']:
            assert page.evaluate("""selector=>{
              document.querySelector(selector).click()
              return document.querySelector('#timerPanel').getAnimations().length===0
            }""", selector)
    expect(find('#custom')).to_have_attribute('data-sheet', 'editor')
    page.set_viewport_size(dict(width=1366, height=768))
    expect(find('[data-sheet=bottom]')).to_have_count(0)
    expect(find('#drawer')).to_have_attribute('data-sheet', 'side')
    expect(find('#custom')).to_have_attribute('data-sheet', 'editor')


if __name__ == '__main__':
    version = json.loads((ROOT / 'package.json').read_text('utf8'))['version']
    path = ROOT / (sys.argv[1] if len(sys.argv) > 1 else f'dist/{version}/Reprise.html')
    with sync_playwright() as pw:
        browser = pw.chromium.launch(channel='msedge', args=['--mute-audio'])
        page = browser.new_page(viewport=dict(width=390, height=844), is_mobile=True, has_touch=True)
        page.set_default_timeout(6500)
        errors = []
        page.on('pageerror', lambda e: errors.append(str(e)))
        page.on('request', lambda r: errors.append(r.url) if r.url.startswith('http') else None)
        page.goto(path.resolve().as_uri())
        verify(page)
        assert not errors, errors
        browser.close()
        print('Sheet transitions, swipe, cancellation, scrolling, re-entry and power preferences passed')
