"""Check missing and unsupported files in an Android library and its playlists."""
from hashlib import sha256
import json
from pathlib import Path
import sys
from urllib.parse import parse_qs, urlsplit

from playwright.sync_api import expect, sync_playwright

ROOT = Path(__file__).resolve().parents[1]
VERSION = json.loads((ROOT / 'package.json').read_text('utf8'))['version']
SOURCE = Path(sys.argv[1]) if len(sys.argv) > 1 else ROOT / 'dist' / VERSION / 'Reprise.html'
ANDROID = 'https://appassets.androidplatform.net'
TRACK = (ROOT / 'assets' / 'tide.mp3').read_bytes()
BAD = b'unsupported' * 400
THEMES = ('prism', 'night', 'classic', 'paper', 'lines')


def library():
    rows = []
    for n in range(248):
        folder = f'Music/合集{n}/'
        title = f'乐曲{n}'
        if n == 246:
            title = '<i>标题 & ' + '长标题' * 18
        name = f'演奏者 - {title}' + ('.ncm' if n >= 243 else '.mp3')
        identity = sha256(TRACK).hexdigest() if n == 0 else f'ff{n:062x}'
        size = 16 if n == 247 else len(BAD if n >= 244 else TRACK)
        rows.append(dict(id=identity, name=name, path=folder + name, modified=1, size=size))
    return rows


def seed(page, rows):
    # Seed 244 indexed, playable tracks, including one supported NCM. The
    # remaining four malformed files go through normal native index requests.
    page.goto(ANDROID + '/setup')
    page.evaluate("""rows => new Promise((resolve, reject) => {
        const key = r => 'reprise.v1.' + r.id;
        localStorage.setItem('reprise.playlists.v2', JSON.stringify([
            {name:'混合歌单', ids:[rows[0], rows[244], rows[246], rows[247]].map(key)},
            {name:'可播放', ids:[rows[0], rows[243]].map(key)}
        ]));
        const open = indexedDB.open('reprise-library', 1);
        open.onupgradeneeded = () => open.result.createObjectStore('tracks', {keyPath:'id'});
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
            const db = open.result, tx = db.transaction('tracks', 'readwrite');
            tx.oncomplete = () => {db.close(); resolve()};
            tx.onabort = () => reject(tx.error);
            for (const row of rows.slice(0, 244)) {
                const ncm = row.name.endsWith('.ncm');
                tx.objectStore('tracks').put({...row, key:key(row), localRef:row.id,
                    filename:row.name, name:row.name.slice(0, -4), kind:ncm?'NCM':'MP3',
                    codec:ncm?'FLAC':undefined, tagVersion:2, seconds:64});
            }
        };
    })""", rows)


def exercise(browser):
    rows = library()
    online = rows.copy()
    bad = {r['id'] for r in rows[244:]}
    page = browser.new_page(viewport={'width': 320, 'height': 640}, is_mobile=True, has_touch=True,
                            user_agent='Mozilla/5.0 (Linux; Android 14) Chrome/134.0 Mobile')
    page.set_default_timeout(9000)
    errors = []
    page.on('pageerror', lambda e: errors.append(str(e)))

    def route(r):
        url = urlsplit(r.request.url)
        key = url.path.split('/')[-1]
        if url.path == '/setup':
            r.fulfill(body='<!doctype html>', content_type='text/html')
        elif url.path == '/reprise.html':
            r.fulfill(path=SOURCE, content_type='text/html')
        elif url.path == '/library':
            r.fulfill(json=online)
        elif url.path.startswith('/digest/'):
            r.fulfill(body=key)
        elif url.path.startswith('/part/'):
            query = parse_qs(url.query)
            start, count = (int(query[k][0]) for k in ('offset', 'count'))
            data = BAD[:16] if key == rows[-1]['id'] else BAD if key in bad else TRACK
            r.fulfill(body=data[start:start + count])
        else:
            r.abort()

    page.route('**/*', route)
    seed(page, rows)
    page.goto(ANDROID + '/reprise.html')
    get = page.locator
    get('#dock[aria-busy=false]').wait_for()
    expect(get('#songs > li')).to_have_count(248)
    current = 'reprise.v1.' + rows[0]['id']
    summary = get('#summary .unsupportedLink')
    details = get('#unsupportedTracks')

    def inspect(link, expected, playing, close_button=False):
        expect(link).to_have_text(f'{len(expected)} 首格式不支持')
        assert link.evaluate("""el => {
            const r = el.getBoundingClientRect();
            return r.width >= 40 && r.height >= 36 && r.left >= 0 && r.right <= innerWidth &&
                r.top >= 0 && r.bottom <= innerHeight &&
                el.contains(document.elementFromPoint(r.x + r.width/2, r.y + r.height/2));
        }"""), link.bounding_box()
        link.tap()
        expect(details).to_be_visible()
        items = get('#unsupportedRows > li')
        expect(items).to_have_count(len(expected))
        assert details.evaluate("""el => [el, ...el.querySelectorAll('.panelBody, li, dd, h3')]
            .every(n => n.scrollWidth <= n.clientWidth + 1)""")
        records = items.evaluate_all("""els => els.map(el =>
            ['Title','File','Folder','Reason','Advice'].map(field =>
                el.querySelector('.unsupported' + field).textContent))""")
        assert {r[1] for r in records} == {r['name'] for r in expected}
        for title, name, folder, reason, advice in records:
            entry = next(r for r in expected if r['name'] == name)
            assert name.split(' - ')[1][:-4] in title and '演奏者' in title
            assert folder == entry['path'].rsplit('/', 1)[0]
            assert 'NCM' in reason and advice.strip()
            if entry['size'] < 48:
                assert '过短' in reason and '重新下载' in advice
        items.last.scroll_into_view_if_needed()
        expect(items.last).to_be_in_viewport()
        if close_button:
            details.locator('.dialogTitle button').tap()
        else:
            assert page.evaluate('repriseBack()')
        expect(details).to_be_hidden()
        assert page.evaluate("document.body.classList.contains('playing')") == playing
        expect(get('#songs li.current')).to_have_attribute('data-id', current)

    expect(get('#summary')).to_contain_text('248 首歌曲')
    get('#play').tap()
    get('body.playing').wait_for()
    page.evaluate("""() => {
        window.interrupted = false;
        new MutationObserver(() => {
            if (!document.body.classList.contains('playing')) window.interrupted = true;
        }).observe(document.body, {attributes:true, attributeFilter:['class']});
    }""")
    for theme in THEMES:
        page.evaluate('theme => document.documentElement.dataset.theme = theme', theme)
        inspect(summary, rows[244:], True, close_button=theme == 'paper')
        expect(get('#heading')).to_have_text('本地音乐')
    assert int(get('#progress').input_value()) > 0

    get('#mobileLists').tap()
    expect(get('#heading')).to_have_text('混合歌单')
    subset = [rows[244], rows[246], rows[247]]
    inspect(summary, subset, True)
    get('#moreTools').tap()
    get('#listHere').tap()
    links = get('#manageLists .unsupportedLink')
    expect(links).to_have_count(1)
    # Measure the hit target after the playlist sheet has finished sliding in.
    links.evaluate("el => Promise.allSettled(el.closest('dialog').getAnimations().map(a => a.finished))")
    inspect(links, subset, True)
    expect(get('#manageLists')).to_be_visible()
    assert page.evaluate('repriseBack()')
    expect(get('#manageLists')).to_be_hidden()
    expect(get('#heading')).to_have_text('混合歌单')

    # A disconnected NCM is now offline. Its index and playlist references
    # survive, but it cannot also be counted as an online format failure.
    assert not page.evaluate('interrupted')
    get('#play').tap()
    get('body.playing').wait_for(state='detached')
    online.pop()
    page.reload()
    get('#dock[aria-busy=false]').wait_for()
    expect(get('#summary')).to_contain_text('1 首离线')
    expect(get('#songs > li')).to_have_count(248)
    inspect(summary, rows[244:247], False)
    get('#mobileLists').tap()
    expect(get('#summary')).to_contain_text('1 首离线')
    inspect(summary, subset[:-1], False)
    get('#playlistRows .playlistRow').last.tap()
    expect(get('#heading')).to_have_text('可播放')
    expect(summary).to_have_count(0)

    assert not errors, errors
    page.close()
    print('Android 320px library passed: 248 tracks, 4 unsupported, playlists, offline, 5 themes')


if __name__ == '__main__':
    with sync_playwright() as pw:
        browser = pw.chromium.launch(channel='msedge', headless=True, args=['--mute-audio'])
        try:
            exercise(browser)
        finally:
            browser.close()
