"""Upgrade a real 0.2.14 profile in an ephemeral, offline Edge origin."""
import argparse
from hashlib import sha256
import json
from pathlib import Path

from playwright.sync_api import expect, sync_playwright
from browser import fixture

ROOT = Path(__file__).resolve().parents[1]
VERSION = json.loads((ROOT / 'package.json').read_text(encoding='utf8'))['version']
URL = 'https://ui.invalid/app'

# Record what the audio graph actually schedules. There must be multiple
# completed B->A windows, not merely an animation or a sticky playing label.
TRACE = """
const starts=window.testStarts=[]
const sources=new WeakMap()
const proto=AudioBufferSourceNode.prototype
const start=proto.start, stop=proto.stop
proto.start=function(...args){
  const result=start.apply(this,args)
  if (this.loop && this.buffer) {
    const row={a:this.loopStart,b:this.loopEnd,rate:this.buffer.sampleRate,
               when:args[0],offset:args[1],done:false}
    sources.set(this,row)
    starts.push(row)
    this.addEventListener('ended',()=>{row.done=true},{once:true})
  }
  return result
}
proto.stop=function(...args){
  const result=stop.apply(this,args)
  const row=sources.get(this)
  if (row)row.stop=args[0]
  return result
}
"""


def exercise(browser, old, new):
    page = browser.new_page(viewport=dict(width=1240, height=920), service_workers='block')
    page.set_default_timeout(7500)
    errors = []
    page.on('pageerror', lambda exc: errors.append(str(exc)))
    active = old

    def serve(route):
        if route.request.url == URL:
            route.fulfill(path=active, content_type='text/html', headers={'cache-control': 'no-store'})
        else:
            route.abort()
            errors.append(route.request.url)

    page.route('**/*', serve)
    page.context.set_offline(True)
    page.goto(URL)
    get = page.locator
    wav = fixture()
    key = 'reprise.v1.' + sha256(wav).hexdigest()

    def stored():
        return page.evaluate('k=>localStorage.getItem(k)', key)

    def change(name, value):
        get('#'+name).fill(str(value))
        get('#'+name).blur()

    def import_track():
        get('#dock[aria-busy=false]').wait_for()
        get('#files').set_input_files(dict(name='升级测试.wav', mimeType='audio/wav', buffer=wav))
        expect(get('#title')).to_have_text('升级测试')
        get('#dock[aria-busy=false]').wait_for()
        expect(get('#songs .song.current')).to_have_attribute('data-id', key)

    def selected(name, a, b, fade, count):
        expect(get('#presetName')).to_have_value(name)
        expect(get('#a')).to_have_value(a)
        expect(get('#b')).to_have_value(b)
        expect(get('#fadeMs')).to_have_value(str(fade))
        expect(get('#repeatCount')).to_have_value(str(count))

    # Build two saved presets from the old UI. Do not inject a replacement
    # profile. The WAV also has a valid file marker, lower priority than both.
    import_track()
    get('#customize').click()
    expect(get('#choiceText')).to_have_text('文件标记')
    expect(get('#a')).to_have_value('00:02.000')
    expect(get('#b')).to_have_value('00:09.000')
    plans = [('旧主段', 1.75, 10.25, 180, 2), ('旧舒展', 3.375, 10.625, 1200, 4)]
    for name, a, b, fade, count in plans:
        get('#duplicate').click()
        change('presetName', name)
        change('a', a)
        change('b', b)
        change('fadeMs', fade)
        change('repeatCount', count)
    get('#save').click()
    expect(get('#custom')).to_be_hidden()
    original = stored()
    book = json.loads(original)
    assert book['selected'] == '旧舒展' and len(book['presets']) == 2, book
    for item, (name, a, b, fade, count) in zip(book['presets'], plans):
        rate, loop = item['rate'], item['selection']
        assert item['name'] == name and loop['limit'] == count, item
        for field, seconds in [('a', a), ('b', b), ('fade', fade/1000)]:
            assert abs(loop[field]-rate*seconds) <= .51, (field, item)

    # Same browser, same URL, new application bytes. Only the file handle
    # has to be provided again in the portable build.
    active = new
    page.add_init_script(TRACE)
    page.reload()
    get('#dock[aria-busy=false]').wait_for()
    assert stored() == original
    import_track()
    assert stored() == original
    expect(get('#infinite')).to_have_attribute('aria-pressed', 'false')
    get('#infinite').click()
    expect(get('#infinite')).to_have_attribute('aria-pressed', 'true')
    get('#customize').click()
    selected('旧舒展', '00:03.375', '00:10.625', 1200, 4)
    expect(get('#preset option')).to_have_count(3)
    expect(get('#autoPreview')).to_have_attribute('aria-pressed', 'true')
    change('previewBefore', 0.2)
    change('previewAfter', 0.3)
    assert page.evaluate('testStarts.length') == 0
    change('b', 10.125)
    expect(get('#previewState')).to_have_text('循环试听中')
    # Poll via evaluate to keep the production page's eval restrictions.
    for _ in range(125):
        if page.evaluate('testStarts.length>=3 && testStarts[0].done && testStarts[1].done'):
            break
        page.wait_for_timeout(40)
    else:
        raise AssertionError(page.evaluate('testStarts'))
    windows = page.evaluate('testStarts.slice(0,3)')
    for row in windows:
        tolerance = 1.1/row['rate']
        assert abs(row['a']-3.375) <= tolerance and abs(row['b']-10.125) <= tolerance, row
        assert abs(row['b']-row['offset']-.2) <= tolerance, row
        assert abs(row['stop']-row['when']-.5) <= tolerance, row
    assert windows[1]['when'] >= windows[0]['stop'] and windows[2]['when'] >= windows[1]['stop']
    get('#cancel').click()
    expect(get('#infinite')).to_have_attribute('aria-pressed', 'true')
    expect(get('#play')).to_have_attribute('aria-label', '播放')
    assert stored() == original
    before = page.evaluate('testStarts.length')
    page.wait_for_timeout(650)
    assert page.evaluate('testStarts.length') == before

    get('#customize').click()
    selected('旧舒展', '00:03.375', '00:10.625', 1200, 4)
    expect(get('#previewBefore')).to_have_value('0.2')
    expect(get('#previewAfter')).to_have_value('0.3')
    get('#preset').select_option(label='旧主段')
    selected('旧主段', '00:01.750', '00:10.250', 180, 2)
    get('#cancel').click()
    assert stored() == original
    expect(get('#infinite')).to_have_attribute('aria-pressed', 'true')

    # Removing the final row should release playback, not wipe the local
    # profile or reactivate a track that the user just removed.
    get('#play').click()
    page.wait_for_selector('body.playing')
    get('#songs .rowMore').click()
    get('#removeLocal').click()
    expect(get('#songs .song')).to_have_count(0)
    expect(get('#empty')).to_be_visible()
    expect(get('#title')).to_have_text('暂无歌曲')
    expect(get('#dock.emptyDock')).to_have_count(1)
    expect(get('body.playing')).to_have_count(0)
    expect(get('#infinite')).to_have_attribute('aria-pressed', 'false')
    assert stored() == original
    import_track()
    get('#customize').click()
    selected('旧舒展', '00:03.375', '00:10.625', 1200, 4)
    expect(get('#preset option')).to_have_count(3)
    get('[data-step="a+"]').click()
    expect(get('#previewState')).to_have_text('循环试听中')
    get('#cancel').click()
    expect(get('#infinite')).to_have_attribute('aria-pressed', 'false')
    assert stored() == original
    assert not errors, errors
    print('Upgrade passed: two 0.2.14 presets, 3 automatic 0.2 + 0.3 s previews, '
          'cancel, infinite mode, empty library and reimport. Original JSON unchanged.')
    page.close()


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('html', type=Path, nargs='?', default=ROOT/'dist'/VERSION/'Reprise.html')
    parser.add_argument('--old', type=Path, default=ROOT/'dist/0.2.14-local/Reprise.html')
    args = parser.parse_args()
    with sync_playwright() as pw:
        edge = pw.chromium.launch(channel='msedge', headless=True, args=['--mute-audio'])
        try:
            exercise(edge, args.old.resolve(), args.html.resolve())
        finally:
            edge.close()
