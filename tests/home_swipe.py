"""Mobile home tabs with Chromium touch input, including native scroll and synthesized clicks."""
import json
from pathlib import Path
import sys
from urllib.parse import urlsplit

from playwright.sync_api import expect, sync_playwright

ROOT = Path(__file__).resolve().parents[1]
VERSION = json.loads((ROOT / 'package.json').read_text('utf8'))['version']
SOURCE = ROOT / (sys.argv[1] if len(sys.argv) > 1 else 'dist/' + VERSION + '/Reprise.html')
ANDROID = 'https://appassets.androidplatform.net/reprise.html'


def exercise(browser):
    page = browser.new_page(viewport=dict(width=390, height=844), has_touch=True, is_mobile=True,
                            user_agent='Mozilla/5.0 (Linux; Android 14) Chrome/134.0 Mobile')
    page.set_default_timeout(6000)
    errors = []
    page.on('pageerror', lambda error: errors.append(str(error)))

    def serve(route):
        if route.request.url == ANDROID:
            route.fulfill(path=SOURCE, content_type='text/html')
        elif urlsplit(route.request.url).path == '/library':
            route.fulfill(json=[])
        else:
            route.abort()

    page.route('**/*', serve)
    page.goto(ANDROID)
    q = page.locator
    q('#dock[aria-busy=false]').wait_for()
    q('#files').set_input_files([ROOT / 'assets' / name for name in ['tide.mp3', 'glass.mp3', 'metro.mp3']])
    q('#songs li.current').wait_for()
    q('#dock[aria-busy=false]').wait_for()
    current = q('#songs li.current').get_attribute('data-id')
    session = page.context.new_cdp_session(page)

    def touch(phase, *points):
        session.send('Input.dispatchTouchEvent', dict(type='touch' + phase, touchPoints=[
            dict(x=x, y=y, id=i + 1) for i, (x, y) in enumerate(points)]))

    def centre(selector):
        r = q(selector).first.bounding_box()
        return round(r['x'] + r['width'] / 2), round(r['y'] + r['height'] / 2)

    def swipe(start=(265, 430), dx=-154, dy=0, hold=0, cancel=False):
        x, y = centre(start) if isinstance(start, str) else start
        touch('Start', (x, y))
        if hold:
            page.wait_for_timeout(hold)
        for i in range(1, 5):
            touch('Move', (x + i * dx / 4, y + i * dy / 4))
        touch('Cancel' if cancel else 'End')
        page.wait_for_timeout(45)

    def view(name):
        tab = '#mobileLists' if name == 'playlist' else '[data-view=' + name + ']'
        expect(q('.tabs ' + tab)).to_have_attribute('aria-pressed', 'true', timeout=1200)
        expect(q('#detail')).to_be_hidden()

    song = '#songs .songButton'
    view('local')
    swipe((90, 420), 158)  # No wrap at the first tab.
    swipe((380, 420))  # System back edge.
    swipe('#find', -96)
    swipe('#progress', -90)
    swipe(song, -26)
    swipe(song, -105, cancel=True)
    touch('Start', (220, 435))
    touch('Start', (220, 435), (260, 460))
    touch('Move', (115, 435), (155, 460))
    touch('End')
    view('local')
    swipe(song, -107, hold=460)
    expect(q('#batch')).to_be_visible()
    swipe()
    view('local')
    assert page.evaluate('window.repriseBack()')
    expect(q('#batch')).to_be_hidden()
    q('#toggleLeft').tap()
    expect(q('#leftRail')).to_be_visible()
    swipe((310, 425))
    view('local')
    expect(q('#leftRail')).to_be_hidden()
    q('#toggleLeft').tap()
    assert page.evaluate('window.repriseBack()')
    page.wait_for_timeout(300)
    for theme in ['prism', 'night', 'classic', 'lines', 'paper']:
        q('#theme').evaluate("(e,t)=>{e.value=t;e.dispatchEvent(new Event('change'))}", theme)
        swipe(song, -52, 31)  # short angled drag, including after the last tap
        view('liked')
        swipe()
        view('recent')
        swipe()
        view('albums')
        swipe()  # No playlist yet, swiping must not open the creation prompt.
        view('albums')
        expect(q('dialog[open]')).to_have_count(0)
        swipe((115, 420), 140)
        view('recent')
        q('.tabs [data-view=local]').tap()
        view('local')
        expect(q('#songs li.current')).to_have_attribute('data-id', current)

    q('.tabs [data-view=albums]').tap()
    q('.albumTile').first.tap()
    swipe()
    expect(q('#albumBack')).to_be_visible()
    assert page.evaluate('window.repriseBack()')
    view('albums')
    q('#mobileLists').tap()
    swipe()
    expect(q('#enterText')).to_be_visible()
    q('#enterText input').fill('测试歌单')
    q('#confirmName').tap()
    view('playlist')
    swipe('#playlistRows', 95)
    view('playlist')
    swipe((115, 425), 145)
    view('albums')
    page.emulate_media(reduced_motion='reduce')
    swipe()
    view('playlist')
    expect(q('#heading')).to_have_text('测试歌单')
    assert page.evaluate("document.querySelector('.table').getAnimations().length") == 0

    q('.tabs [data-view=local]').tap()
    page.set_viewport_size(dict(width=390, height=480))
    swipe((205, 290), -25, -135)
    view('local')
    assert page.evaluate("document.querySelector('main').scrollTop>0")
    page.set_viewport_size(dict(width=1200, height=780))
    swipe((665, 380))
    view('local')
    assert not errors, errors
    page.close()


if __name__ == '__main__':
    with sync_playwright() as pw:
        edge = pw.chromium.launch(channel='msedge', args=['--mute-audio'])
        exercise(edge)
        edge.close()
    print('Home swipe passed (5 themes, navigation, playlist, guards, scroll, reduced motion).')
