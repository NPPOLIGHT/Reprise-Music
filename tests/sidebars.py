"""Offline navigation, persistence, scroll and drawer input regression in Edge."""
from pathlib import Path
import json
import struct
import sys

from playwright.sync_api import expect, sync_playwright
from browser import fixture
from local_fixture import seed

ROOT = Path(__file__).resolve().parents[1]
VERSION = json.loads((ROOT / 'package.json').read_text(encoding='utf8'))['version']
PAGE = ROOT / (sys.argv[1] if len(sys.argv) > 1 else f'dist/{VERSION}/Reprise.html')
THEMES = ['prism', 'night', 'paper', 'lines', 'classic']


def targets(p, selectors):
    """Check the actual hit target, including overlapping captions and sticky UI."""
    for sel in selectors.split(','):
        bad = p.locator(sel).evaluate_all("""nodes=>!nodes.length?['missing']:nodes.flatMap(e=>{
          const r=e.getBoundingClientRect(),t=document.elementFromPoint(r.x+r.width/2,r.y+r.height/2)
          return r.width>=15 && r.height>=15 && e.contains(t)?[]:[e.id,r.x,r.y,r.width,r.height,t?.id]
        })""")
        assert not bad, (sel, bad, p.evaluate('[innerWidth,document.documentElement.dataset.theme,document.body.className]'))


def panels(p, left=False, right=False, shade=False):
    for name, visible in [('#leftRail', left), ('#contextRail', right), ('#railShade', shade)]:
        expect(p.locator(name)).to_be_visible() if visible else expect(p.locator(name)).to_be_hidden()
    assert p.evaluate("document.querySelector('#dock').inert") == shade


def start(p, errors):
    p.set_default_timeout(7500)
    p.on('pageerror', lambda e: errors.append(str(e)))
    p.on('request', lambda r: errors.append(r.url) if r.url.startswith('http') else None)
    p.goto(PAGE.resolve().as_uri())
    p.locator('#dock[aria-busy=false]').wait_for()


def tracks(p):
    seed(p)
    tone = fixture(False)
    p.locator('#files').set_input_files([
        dict(name=f'导航校验 {i:02d}.wav', mimeType='audio/wav',
             buffer=tone[:46]+struct.pack('<h', i+7)+tone[48:]) for i in range(18)])
    expect(p.locator('#songs li')).to_have_count(21)
    p.locator('#dock[aria-busy=false]').wait_for()


def navigation(p, mobile):
    click = p.tap if mobile else p.click
    nav = '.tabs' if mobile else '#leftRail'
    for view, name in [('liked', '我喜欢的音乐'), ('recent', '最近播放'), ('albums', '专辑')]:
        click(f'{nav} [data-view={view}]')
        expect(p.locator('#heading')).to_have_text(name)
        if mobile:
            click('#moreTools')
        expect(p.locator('#railTitle')).to_have_text(name)
        if mobile:
            assert p.evaluate('repriseBack()')
            panels(p)
    tile = p.locator('#albumGrid .albumTile').first
    tile.tap() if mobile else tile.click()
    expect(p.locator('#albumBack')).to_be_visible()
    click('#albumBack')
    expect(p.locator('#albumGrid')).to_be_visible()
    click(f'{nav} [data-view=local]')
    expect(p.locator('#heading')).to_have_text('本地音乐')
    if mobile:
        click('#moreTools')
    click('#selectMany')
    p.locator('#songs li input').first.click()
    click('#batchPlaylist')
    p.fill('#enterText input', 'navigation fixture · 曲目导航')
    click('#confirmName')
    expect(p.locator('#heading')).to_have_text('navigation fixture · 曲目导航')
    if mobile:
        click('#moreTools')
    targets(p, '#addHere,#removeHere,#editHere')
    if mobile:
        click('#closeRight')
        click('#toggleLeft')
    click('#leftRail [data-view=local]')
    if mobile:
        click('#toggleLeft')
    click('#leftRail .playlistRow')
    expect(p.locator('#heading')).to_have_text('navigation fixture · 曲目导航')


def scroll_position(p):
    return p.evaluate("['main','.table'].map(s=>document.querySelector(s).scrollTop)")


def detail(p, mobile):
    press = p.tap if mobile else p.click
    p.evaluate("()=>{for(const s of ['main','.table'])document.querySelector(s).scrollTop=510}")
    p.wait_for_timeout(130)
    before = scroll_position(p)
    assert max(before) > 200, before
    press('#expand')
    panels(p)
    targets(p, '#detailLeft,#moreNow,#collapse')
    press('#detailLeft')
    panels(p, left=True, shade=True)
    targets(p, '#closeLeft,#leftRail #navLists,#leftRail .playlistRow')
    if mobile:
        p.touchscreen.tap(p.viewport_size['width']-4, 180)
    else:
        p.keyboard.press('Escape')
    panels(p)
    expect(p.locator('#detail')).to_be_visible()
    press('#moreNow')
    panels(p, right=True, shade=True)
    targets(p, '#editPlaying,#closeRight,#songHistory')
    assert p.evaluate('repriseBack()')
    panels(p)
    expect(p.locator('#detail')).to_be_visible()
    assert p.evaluate('repriseBack()')
    expect(p.locator('#detail')).to_be_hidden()
    panels(p, left=not mobile, right=not mobile)
    p.wait_for_timeout(100)
    assert scroll_position(p) == before, (before, scroll_position(p))


def desktop(browser):
    p = browser.new_page(viewport=dict(width=1240, height=750), reduced_motion='reduce')
    errors = []
    start(p, errors)
    panels(p, True, True)
    # Each persistent side is independent. A narrow window never writes over it.
    p.click('#closeLeft')
    p.reload()
    panels(p, right=True)
    p.click('#moreTools')
    p.reload()
    panels(p)
    p.click('#toggleLeft')
    p.reload()
    panels(p, left=True)
    p.click('#moreTools')
    panels(p, True, True)
    p.set_viewport_size(dict(width=900, height=685))
    panels(p, left=True)
    p.click('#moreTools')
    panels(p, True, True, True)
    p.keyboard.press('Escape')
    panels(p, left=True)
    p.set_viewport_size(dict(width=1240, height=750))
    panels(p, True, True)
    tracks(p)
    navigation(p, False)
    for theme in THEMES:
        p.evaluate('t=>document.documentElement.dataset.theme=t', theme)
        targets(p, '#globalActions button,#closeLeft,#closeRight,#moreTools,#playlistAdd,#playlistRemove,#playAll,#find')
        p.click('#closeRight')
        p.click('#closeLeft')
        targets(p, '#toggleLeft,#moreTools')
        p.click('#toggleLeft')
        p.click('#moreTools')
        panels(p, True, True)
        p.click('#leftRail [data-view=local]')
        detail(p, False)
        p.click('#leftRail .playlistRow')
    assert not errors, errors
    p.close()


def phone(browser):
    p = browser.new_page(viewport=dict(width=320, height=690), is_mobile=True,
                         has_touch=True, device_scale_factor=2, reduced_motion='reduce')
    errors = []
    start(p, errors)
    panels(p)
    tracks(p)
    navigation(p, True)
    for theme in THEMES:
        p.evaluate('t=>document.documentElement.dataset.theme=t', theme)
        targets(p, '.tabs button,#toggleLeft,#moreTools,#playlistAdd,#playlistRemove,#playAll,#find')
        p.tap('#toggleLeft')
        panels(p, left=True, shade=True)
        targets(p, '#globalActions button,#closeLeft,#leftRail .playlistRow')
        p.tap('#leftRail [data-view=local]')
        panels(p)
        p.tap('#moreTools')
        panels(p, right=True, shade=True)
        p.touchscreen.tap(5, 184)
        panels(p)
        detail(p, True)
        p.tap('#mobileLists')
        expect(p.locator('#heading')).to_have_text('navigation fixture · 曲目导航')
    assert not errors, errors
    p.close()


with sync_playwright() as pw:
    browser = pw.chromium.launch(channel='msedge', headless=True, args=['--mute-audio'])
    desktop(browser)
    phone(browser)
    browser.close()
    print('Sidebar preferences, navigation, detail scroll, overlay and back passed for five themes')
