"""Check both directions of the detail drawer during actual local playback."""
from pathlib import Path
import sys
from playwright.sync_api import sync_playwright
from android_art import ANDROID, HOST

ROOT = Path(__file__).resolve().parents[1]
PLAYER = Path(sys.argv[1]).resolve()
CHECK = """async () => {
  const id = s => document.getElementById(s)
  const panel = id('leftRail'), detail = id('detail'), shade = id('railShade')
  const frame = () => new Promise(resolve => requestAnimationFrame(resolve))
  const x = () => Math.round(Math.max(0, panel.getBoundingClientRect().right))
  const sample = async trigger => {
    const values = [x()]
    trigger.click()
    values.push(x())
    const start = performance.now()
    do {
      await frame()
      if (panel !== id('leftRail') || detail !== id('detail') || detail.hidden ||
          getComputedStyle(detail).visibility !== 'visible' ||
          !document.body.classList.contains('playing')) throw Error('Player interrupted')
      if (x() > 0 && getComputedStyle(panel).visibility !== 'visible') throw Error('Hidden in view')
      values.push(x())
    } while (performance.now() - start < 310)
    return values
  }
  const before = getComputedStyle(shade).display
  const start = await sample(id('detailLeft'))
  const width = panel.offsetWidth
  const active = detail.inert && !panel.inert && document.activeElement === id('closeLeft')
  const sameBox = before === getComputedStyle(shade).display
  const end = await sample(id('closeLeft'))
  const closed = panel.inert && !detail.inert && document.activeElement === id('detailLeft') &&
      getComputedStyle(panel).visibility === 'hidden' && getComputedStyle(shade).opacity === '0'
  return {start, end, width, active, sameBox, closed}
}"""
REVERSE = """async () => {
  const id = s => document.getElementById(s)
  const panel = id('leftRail'), x = () => panel.getBoundingClientRect().right
  id('detailLeft').click()
  await Promise.all(panel.getAnimations().map(a => a.finished))
  id('railShade').click()
  // Scrub to the same instant in CI, even if the host is dropping frames.
  const move = panel.getAnimations().find(a => a.transitionProperty === 'transform')
  move.currentTime = move.effect.getTiming().duration * .35
  const before = x()
  id('detailLeft').click()
  const after = x()
  await Promise.all(panel.getAnimations().map(a => a.finished))
  const final = x()
  id('closeLeft').click()
  await Promise.all(panel.getAnimations().map(a => a.finished))
  return [before, after, final]
}"""


def run(browser):
    p = browser.new_page(viewport={'width': 390, 'height': 844},
                         device_scale_factor=2, is_mobile=True, has_touch=True)
    errors = []
    p.on('pageerror', lambda e: errors.append(str(e)))
    p.set_default_timeout(7500)
    origin = ANDROID + '/reprise.html'
    p.route('**/*', lambda r: r.fulfill(path=PLAYER, content_type='text/html')
            if r.request.url == origin else r.fulfill(json=[]))
    p.goto(origin)
    p.evaluate(HOST)
    p.locator('#dock[aria-busy=false]').wait_for()
    p.locator('#files').set_input_files(str(ROOT / 'assets/tide.mp3'))
    p.wait_for_selector('#songs li.current')
    p.wait_for_selector('#dock[aria-busy=false]')
    p.tap('#play')
    p.tap('#expand')
    p.wait_for_selector('body.playing.expanded')
    p.wait_for_timeout(450)
    for theme in ['prism', 'night', 'paper', 'lines', 'classic']:
        p.evaluate('t=>document.documentElement.dataset.theme=t', theme)
        result = p.evaluate(CHECK)
        width = result['width']
        for values in (result['start'], result['end'][::-1]):
            assert values[0] == 0 and values[-1] == width > 0, result
            assert sorted(values) == values and any(0 < x < width for x in values), result
        assert result['active'] and result['sameBox'] and result['closed'], result
        before, after, final = p.evaluate(REVERSE)
        assert 0 < before < width and abs(before-after) < 1 and final == width, (before, after, final)
        print(theme, 'open/close/reverse passed')
    p.emulate_media(reduced_motion='reduce')
    p.tap('#detailLeft')
    assert p.evaluate("document.getElementById('leftRail').getAnimations().length === 0")
    p.tap('#closeLeft')
    assert p.locator('#leftRail').is_hidden()
    assert not errors, errors


if __name__ == '__main__':
    with sync_playwright() as pw:
        edge = pw.chromium.launch(channel='msedge', args=['--mute-audio'])
        run(edge)
        edge.close()
