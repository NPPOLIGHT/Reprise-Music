"""Exercise the Android MediaStore picker in a mock WebView with local test audio."""
from hashlib import sha256
from browser import fixture
from local_fixture import main_menu
import json
from pathlib import Path
import sys
from urllib.parse import parse_qs, urlsplit
from playwright.sync_api import sync_playwright, expect

ROOT = Path(__file__).resolve().parents[1]
VERSION = json.loads((ROOT / 'package.json').read_text('utf8'))['version']
SOURCE = Path(sys.argv[1]) if len(sys.argv) > 1 else ROOT / 'dist' / VERSION / 'Reprise.html'
ANDROID = 'https://appassets.androidplatform.net'
A, B, C = 'a'*64, 'b'*64, 'c'*64
FILES = {k: (ROOT/'assets'/(name+'.mp3')).read_bytes() for k, name in
         zip((A, B, C), ('glass', 'metro', 'tide'))}
CLOUD = 'Music/netease/cloudmusic/下载/'


def song(key, artist, folder=CLOUD, source='本机存储'):
    return dict(id=key, title='标题 '+key[0], artist=artist, album='合集',
                folder=folder, source=source, filename=key[0]+'.mp3', seconds=125)


def exercise(browser):
    page = browser.new_page(viewport={'width': 375, 'height': 812}, is_mobile=True, has_touch=True,
                            user_agent='Mozilla/5.0 (Linux; Android 14) Chrome/134.0 Mobile')
    errors, indexed = [], []
    page.on('pageerror', lambda error: errors.append(str(error)))

    def route(r):
        url = urlsplit(r.request.url)
        key = url.path.split('/')[-1]
        if url.path == '/reprise.html':
            r.fulfill(path=SOURCE, content_type='text/html')
        elif url.path == '/library':
            r.fulfill(json=[])
        elif url.path.startswith('/digest/'):
            indexed.append(key)
            r.fulfill(body=sha256(FILES[key]).hexdigest())
        elif url.path.startswith('/part/'):
            query = parse_qs(url.query)
            start, count = (int(query[name][0]) for name in ('offset', 'count'))
            r.fulfill(body=FILES[key][start:start+count])
        else:
            r.abort()

    page.route('**/*', route)
    page.goto(ANDROID + '/reprise.html')
    page.wait_for_selector('#dock[aria-busy=false]')
    page.evaluate("""({items,files})=>{
        const channel = new MessageChannel()
        const host=window.host=channel.port1
        window.log=[]
        window.imports=[]
        window.denied=true
        window.scans=0
        host.onmessage=({data})=>{
            log.push(data)
            if(data==='ready')host.postMessage('offerMusic')
            if(data==='scanMusic'){
                window.scans++
                if(window.denied){
                    host.postMessage('scanMusic:'+JSON.stringify({
                        items:[],reset:true,done:true,error:'请允许读取音乐。'
                    }))
                    return
                }
                host.postMessage('scanMusic:'+JSON.stringify({items:items.slice(0,2),reset:true,done:false}))
                window.finish=()=>host.postMessage('scanMusic:'+JSON.stringify({items:items.slice(2),done:true}))
                if(!window.hold)finish()
            }
            if(data.startsWith('importMusic:')){
                const ids=JSON.parse(data.slice(12))
                imports.push(ids)
                const response=ids.map(k=>files[k]).filter(Boolean)
                // Deliberately reorder the reply and include an unrequested ID.
                response.reverse()
                response.push(files['c'.repeat(64)])
                window.commit=()=>host.postMessage('importMusic:'+JSON.stringify(response))
                if(!window.delayImport)commit()
            }
        }
        window.postMessage('reprise-audio','*',[channel.port2])
    }""", dict(items=[song(A, '<img onerror>alert'), song(B, '同一歌手'),
                      song(C, '同一歌手', 'Music/qqmusic/', '外部存储')] +
                     [song(f'{i:064x}', '分批测试', 'Music/long/'+'z'*120) for i in range(201)],
                files={key: dict(id=key, name=key[0]+'.mp3', size=len(raw), modified=1)
                       for key, raw in FILES.items()}))
    get = page.locator
    # First foreground offer, denied twice. No user tap is needed to open the sheet.
    expect(get('#scanStatus')).to_have_text('请允许读取音乐。')
    expect(get('#scanPicker')).to_be_hidden()
    assert page.evaluate('scans') == 1
    get('#scanRetry').tap()
    page.wait_for_function('()=>scans===2')
    expect(get('#scanSettings')).to_be_visible()
    get('#scanSettings').tap()
    page.wait_for_function("()=>log.includes('settings')")
    # Returning from settings with permission resumes the open request automatically.
    page.evaluate("denied=false;window.hold=true;host.postMessage('musicGranted')")
    expect(get('#scanStatus')).to_contain_text('已找到 2 首')
    expect(get('#scanRecovery')).to_be_hidden()
    expect(get('#scanAdd')).to_be_hidden()
    assert page.evaluate('scans') == 3
    page.evaluate('hold=false;finish()')
    expect(get('#scanCount')).to_contain_text('204 首')
    assert not indexed and not page.evaluate('imports')
    # Use the title rather than the native checkbox. A synthesized label
    # click on release must not invert the final row a second time.
    cdp = page.context.new_cdp_session(page)
    rows = get('#scanRows label')
    get('#scanRows').scroll_into_view_if_needed()
    page.wait_for_timeout(220)

    def sweep(first, last):
        for i, n in enumerate((first, last)):
            r = rows.nth(n).locator('strong').bounding_box()
            cdp.send('Input.dispatchTouchEvent', dict(
                type='touchStart' if not i else 'touchMove',
                touchPoints=[dict(id=1, x=r['x']+22, y=r['y']+10)]))
            page.wait_for_timeout(430 if not i else 60)
        cdp.send('Input.dispatchTouchEvent', dict(type='touchEnd', touchPoints=[]))
        page.wait_for_timeout(100)

    sweep(1, 2)
    expect(get('#scanRows input:checked')).to_have_count(2)
    expect(get('#scanCount')).to_contain_text('已选 2 首')
    assert get('#scanAll').evaluate('e=>e.indeterminate')
    assert not get('#scanRows').evaluate('e=>e.scrollTop')
    get('#scanNext').tap()
    expect(get('#scanRows input:checked')).to_have_count(0)
    get('#scanPrev').tap()
    expect(get('#scanRows input:checked')).to_have_count(2)
    get('#scanRows').scroll_into_view_if_needed()
    sweep(2, 1)
    expect(get('#scanRows input:checked')).to_have_count(0)
    expect(get('#scanCount')).to_contain_text('已选 0 首')
    expect(get('#scanCreate')).to_be_disabled()
    assert not indexed and not page.evaluate('imports')
    get('#localScan .dialogTitle button').tap()
    page.wait_for_function("()=>log.includes('cancelScanMusic')")

    # The app menu opens the scanner. Its fallback uses the original multi-file input.
    main_menu(page)
    get('#open').tap()
    expect(get('#scanCount')).to_contain_text('204 首')
    assert page.evaluate('scans') == 4
    with page.expect_file_chooser() as chooser:
        get('#scanFiles').tap()
    assert chooser.value.is_multiple()
    assert chooser.value.element.get_attribute('id') == 'files'
    chooser.value.set_files([])
    expect(get('#localScan')).to_have_count(0)
    assert not indexed and not page.evaluate('imports')

    page.evaluate('window.denied=true')
    get('#scanEmpty').tap()
    expect(get('#scanStatus')).to_have_text('请允许读取音乐。')
    expect(get('#scanPicker')).to_be_hidden()
    get('#scanGrant').tap()
    page.wait_for_function("()=>log.includes('folder')&&log.filter(x=>x==='cancelScanMusic').length===3")
    page.evaluate("host.postMessage('musicGranted');host.postMessage('notice:已关闭扫描')")
    expect(get('#message')).to_have_text('已关闭扫描')
    expect(get('#localScan')).to_have_count(0)
    assert page.evaluate('scans') == 5

    get('#files').set_input_files(dict(name='独立测试.wav', mimeType='audio/wav', buffer=fixture()))
    expect(get('#title')).to_have_text('独立测试')
    page.wait_for_selector('#dock[aria-busy=false]')
    get('#play').click()
    page.wait_for_selector('body.playing')
    current = get('#title').inner_text()
    queue = page.evaluate("()=>JSON.parse(localStorage.getItem('reprise.session')).ids")

    def scan():
        get('[data-view=local]:visible').first.tap()
        get('#moreTools').click()
        expect(get('#chooseSongs')).to_be_visible()
        get('#scanMusic').click()
        expect(get('#localScan')).to_be_visible()

    def lists():
        return page.evaluate("()=>JSON.parse(localStorage.getItem('reprise.playlists.v2')||'[]')")

    # An unsolicited offer must not interrupt playback. The notice is a port barrier.
    page.evaluate("host.postMessage('offerMusic');host.postMessage('notice:正在播放')")
    expect(get('#message')).to_have_text('正在播放')
    expect(get('#localScan')).to_have_count(0)
    assert page.evaluate('scans') == 5
    page.evaluate('window.denied=false; window.hold=true')
    scan()
    expect(get('#scanStatus')).to_contain_text('已找到 2 首')
    expect(get('#scanAdd')).to_be_hidden()
    page.evaluate('window.hold=false;finish()')
    expect(get('#scanCount')).to_contain_text('204 首')
    assert not indexed
    expect(get('#scanRows label')).to_have_count(50)
    expect(get('#scanRows img')).to_have_count(0)
    for width in (320, 375):
        page.set_viewport_size(dict(width=width, height=720))
        for theme in ('classic', 'paper', 'night', 'lines', 'prism'):
            page.evaluate("x=>document.documentElement.dataset.theme=x", theme)
            overflow = page.evaluate("""()=>['localScan','scanPicker','scanRows','scanPages','scanActions']
                .filter(id=>{const el=document.getElementById(id);return el.scrollWidth>el.clientWidth+1})""")
            assert not overflow, (width, theme, overflow)
            for selector in ('#scanNext', '#scanSearch', '#scanSource', '#scanFolder', '#scanName'):
                assert get(selector).bounding_box()['height'] >= 38, (width, theme, selector)
        get('#scanSearch').fill('网易云音乐')
        expect(get('#scanRows label')).to_have_count(2)
        get('#scanSearch').fill('')
    get('#scanNext').click()
    expect(get('#scanPages')).to_contain_text('2 / 5')
    get('#scanPrev').click()
    get('#scanSource').select_option('本机存储')
    expect(get('#scanFolder option')).to_have_count(3)
    get('#scanFolder').tap()
    get('#choicePopup [role=option]').filter(has_text='网易云音乐').tap()
    expect(get('#scanFolder')).to_have_value(CLOUD)
    expect(get('#scanRows label')).to_have_count(2)
    get('#scanSearch').fill('同一歌手')
    expect(get('#scanRows label')).to_have_count(1)
    get('#scanAll').check()
    get('#scanSearch').fill('')
    expect(get('#scanRows input:checked')).to_have_count(1)
    get('#scanRows input').first.check()
    expect(get('#scanAll')).to_be_checked()
    get('#scanSource').select_option('外部存储')
    expect(get('#scanRows input:checked')).to_have_count(0)
    expect(get('#scanCount')).to_contain_text('已选 2 首')
    get('#scanCreate').click()
    expect(get('#scanName')).to_be_focused()
    assert not indexed
    get('#scanName').fill(' 新歌单 ')
    get('#scanCreate').click()
    expect(get('#heading')).to_have_text('新歌单')
    assert page.evaluate('imports') == [[A, B]]
    assert indexed == [A, B], indexed
    assert lists() == [dict(name='新歌单', ids=['reprise.v1.'+sha256(FILES[k]).hexdigest() for k in (A, B)])]
    scan()
    get('#scanAll').check()
    expect(get('#scanCount')).to_contain_text('已选 204 首')
    get('#scanName').fill('新歌单')
    get('#scanCreate').click()
    expect(get('#message')).to_contain_text('已有同名歌单')
    assert len(page.evaluate('imports')) == 1
    get('#scanAdd').click()
    expect(get('#localScan')).to_have_count(0)
    expect(get('#heading')).to_have_text('本地音乐')
    assert [len(p) for p in page.evaluate('imports')] == [2, 200, 4]
    assert indexed == [A, B, C]
    assert len(lists()) == 1
    expect(get('#songs li')).to_have_count(4)
    page.evaluate('window.delayImport=true')
    scan()
    get('#scanSearch').fill('c.mp3')
    get('#scanAll').check()
    get('#scanName').fill('后台创建')
    get('#scanCreate').click()
    page.wait_for_function('imports.length===4')
    get('#localScan .dialogTitle button').click()
    page.evaluate('commit()')
    page.wait_for_function("JSON.parse(localStorage.getItem('reprise.playlists.v2')).length===2")
    expect(get('#heading')).to_have_text('本地音乐')
    expect(get('#title')).to_have_text(current)
    expect(get('body.playing')).to_have_count(1)
    assert page.evaluate("()=>JSON.parse(localStorage.getItem('reprise.session')).ids") == queue
    assert not errors, errors
    page.close()

    page = browser.new_page()
    page.goto(SOURCE.resolve().as_uri())
    page.locator('#moreTools').click()
    expect(page.locator('#scanMusic,#scanEmpty')).to_have_count(0)
    page.close()
    print('Android media scan passed (permissions, sweep, 5 themes, 204 selections, filters, playback).')


if __name__ == '__main__':
    with sync_playwright() as pw:
        edge = pw.chromium.launch(channel='msedge', args=['--mute-audio'])
        try:
            exercise(edge)
        finally:
            edge.close()
