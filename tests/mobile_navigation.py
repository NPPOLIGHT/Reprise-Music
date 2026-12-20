"""Android navigation in an isolated, touch-enabled browser using local test recordings."""
from hashlib import sha256
import json
from pathlib import Path
import sys
from urllib.parse import urlsplit

from playwright.sync_api import expect, sync_playwright
from local_fixture import seed, tracks

ROOT = Path(__file__).resolve().parents[1]
VERSION = json.loads((ROOT / 'package.json').read_text('utf8'))['version']
ANDROID = 'https://appassets.androidplatform.net'


def exercise(browser, source):
    page = browser.new_page(viewport=dict(width=390, height=844), has_touch=True, is_mobile=True,
                            user_agent='Mozilla/5.0 (Linux; Android 14) Chrome/134.0 Mobile')
    errors = []
    page.on('pageerror', lambda err: errors.append(str(err)))

    def serve(route):
        url = urlsplit(route.request.url)
        if route.request.url == ANDROID + '/reprise.html':
            route.fulfill(path=source, content_type='text/html')
        elif url.path == '/library':
            route.fulfill(json=[])
        else:
            route.abort()

    page.route('**/*', serve)
    page.goto(ANDROID + '/reprise.html')
    page.wait_for_selector('#dock[aria-busy=false]')
    get = page.locator

    def tap(*selectors):
        for selector in selectors:
            get(selector).first.tap()

    def search(text):
        get('#find').fill(text)
        get('#find').blur()

    def back(handled=True):
        assert page.evaluate('window.repriseBack()') is handled

    def lists():
        return page.evaluate("JSON.parse(localStorage.getItem('reprise.playlists.v2') || '[]')")

    expect(get('#emptyAdd')).to_have_text('多选文件')
    seed(page)
    tide, glass, _ = ['reprise.v1.' + sha256(item['buffer']).hexdigest() for item in tracks()]
    search('潮')
    tap('#songs .albumLink')
    expect(get('#albumBack')).to_be_visible()
    # Each untagged local recording has its own album.
    search('汐')
    tap('#moreTools', '#selectMany', '#songs .songButton', '#batchPlaylist')
    # No saved lists yet. Dismissing the name prompt must retain the chosen row.
    expect(get('#enterText')).to_be_visible()
    back()
    expect(get('#songs input:checked')).to_have_count(1)
    assert not lists()
    back()
    expect(get('#batch')).to_be_hidden()
    expect(get('#find')).to_have_value('汐')
    back()
    expect(get('#find')).to_have_value('')
    expect(get('#albumBack')).to_be_visible()
    back()
    expect(get('#albumBack')).to_be_hidden()
    expect(get('#find')).to_have_value('潮')
    back()
    expect(get('#find')).to_have_value('')
    expect(get('#songs li')).to_have_count(3)
    back(False)

    tap('#moreTools', '#selectMany', '#songs .songButton', '#batchPlaylist')
    get('#enterText input').fill('选曲')
    tap('#confirmName')
    expect(get('#heading')).to_have_text('选曲')
    expect(get('#batch')).to_be_hidden()
    assert lists() == [dict(name='选曲', ids=[tide])]

    tap('[data-view=local]:visible')
    search('玻璃')
    tap('#moreTools', '#selectMany', '#songs .songButton', '#batchPlaylist')
    expect(get('#choosePlaylist')).to_be_visible()
    back()
    expect(get('#songs input:checked')).to_have_count(1)
    tap('#batchPlaylist', '#choosePlaylist button[title="新建歌单"]')
    expect(get('#enterText')).to_be_visible()
    back()
    expect(get('#songs input:checked')).to_have_count(1)
    assert lists()[0]['ids'] == [tide]
    tap('#batchPlaylist')
    # A failed write must leave both the staged checks and the original list intact.
    page.evaluate("""()=>{
        const save=Storage.prototype.setItem
        Storage.prototype.setItem=function(key,value){
            if(key==='reprise.playlists.v2'){
                Storage.prototype.setItem=save
                throw new Error('模拟空间不足')
            }
            return save.call(this,key,value)
        }
    }""")
    tap('#choosePlaylist button[title="选曲"]')
    expect(get('#message')).to_have_text('模拟空间不足')
    expect(get('#songs input:checked')).to_have_count(1)
    assert lists()[0]['ids'] == [tide]
    tap('#choosePlaylist button[title="选曲"]')
    expect(get('#batch')).to_be_hidden()
    expect(get('#message')).to_contain_text('新增 1 首')
    expect(get('#find')).to_have_value('玻璃')
    assert lists()[0]['ids'] == [tide, glass]
    back()

    tap('#play')
    page.wait_for_selector('body.playing')
    initial = get('#title').inner_text()
    tap('#expand', '#moreNow')
    expect(get('#songInfoTitle')).to_have_text(initial)
    expect(get('#songHistory')).to_contain_text('累计收听')
    expect(get('#contextRail #myPlaylists')).to_have_count(0)
    tap('#addPlaying')
    expect(get('#choosePlaylist')).to_be_visible()
    back()
    expect(get('#detail')).to_be_visible()
    tap('#collapse', '#library .brand:visible', '#myPlaylists', '.playlistName')
    expect(get('#detail')).to_be_hidden()
    expect(get('#heading')).to_have_text('选曲')
    expect(get('#songs li')).to_have_count(2)
    expect(get('#title')).to_have_text(initial)
    expect(get('body.playing')).to_have_count(1)
    back(False)
    assert not errors, errors
    page.close()
    print('Android navigation passed (touch, Back, search, batch cancel/save, detail and playback).')


if __name__ == '__main__':
    path = Path(sys.argv[1]) if len(sys.argv) > 1 else ROOT / 'dist' / VERSION / 'Reprise.html'
    with sync_playwright() as pw:
        edge = pw.chromium.launch(channel='msedge', args=['--mute-audio'])
        try:
            exercise(edge, path)
        finally:
            edge.close()
