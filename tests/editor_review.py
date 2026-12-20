"""Exercise delayed automatic decisions while a listener edits or switches tracks."""
from hashlib import sha256
import json
from pathlib import Path
import sys

from playwright.sync_api import expect, sync_playwright
from playback_cache import PROBE, fixtures

ROOT = Path(__file__).resolve().parents[1]
VERSION = json.loads((ROOT / 'package.json').read_text('utf-8'))['version']


def check(page, source, files, mobile):
    def item(name):
        return page.locator('#' + name)

    def point(name):
        return item(name).input_value()

    def click(name):
        (item(name).tap if mobile else item(name).click)()

    def hold():
        page.evaluate('()=>{delete window.releaseReview;window.stallNext=true}')

    def open_now():
        # A synchronous open is deterministic even on a slow machine. Never
        # let a resolved worker hide a regression in the event handler.
        assert page.evaluate("""()=>{
            document.getElementById('customize').click()
            return document.getElementById('custom').open && document.getElementById('loading').hidden
        }""")
        expect(item('a')).to_be_editable()
        expect(item('b')).to_be_editable()

    def stalled():
        page.wait_for_function('()=>typeof window.releaseReview==="function"')

    def ready():
        page.locator('#dock[aria-busy=false]').wait_for()

    keys = ['reprise.v1.' + sha256(f['buffer']).hexdigest() for f in files]
    stored = dict(selected='副歌',shift=0,presets=[
        dict(name='副歌',rate=48000,selection=dict(a=96000,b=2400000,fade=2400))])
    page.add_init_script(PROBE)
    page.goto(source.resolve().as_uri())
    ready()
    page.evaluate("([key,value])=>localStorage.setItem(key,JSON.stringify(value))",[keys[1],stored])
    item('files').set_input_files(files)
    expect(page.locator('#songs li.current')).to_have_attribute('data-id',keys[0])
    ready()
    page.locator('#songs .songButton').first.click()
    ready()
    if mobile:
        click('expand')
    hold()
    open_now()
    stalled()
    # A partial manual time must survive asynchronous waveform delivery.
    item('a').fill('3.125')
    page.evaluate("window.releaseReview()")
    page.wait_for_timeout(550)
    assert point('a') == '3.125'
    item('a').press('Enter')
    expect(item('a')).to_have_value('00:03.125')
    expect(item('hint')).not_to_contain_text('后台')
    assert point('presetName') == '主体'
    click('cancel')
    assert not page.evaluate('k=>JSON.parse(localStorage.getItem(k))?.selected',keys[0])
    open_now()
    expect(item('choiceText')).to_have_text('自动匹配')
    assert point('a') != '00:03.125'
    click('cancel')
    assert page.evaluate('probe.jobs') == 1

    click('next')
    expect(page.locator('#songs li.current')).to_have_attribute('data-id',keys[1])
    ready()
    hold()
    open_now()
    assert (point('a'),point('b'),point('presetName')) == ('00:02.000','00:50.000','副歌')
    stalled()
    click('cancel')
    open_now()
    assert page.evaluate('probe.jobs') == 2
    item('b').fill('49.5')
    item('b').press('Enter')
    item('presetName').fill('间奏')  # Editing starts a repeating audition automatically.
    expect(item('previewState')).to_be_visible()
    page.evaluate('window.releaseReview()')
    expect(item('previewState')).to_be_visible()
    click('preview')
    expect(item('hint')).not_to_contain_text('后台')
    assert (point('a'),point('b'),point('presetName')) == ('00:02.000','00:49.500','间奏')
    click('save')
    expect(item('infinite')).to_have_attribute('aria-pressed','false')
    open_now()
    assert (point('a'),point('b'),point('presetName')) == ('00:02.000','00:49.500','间奏')
    click('reset')
    expect(item('choiceText')).to_have_text('自动匹配')
    click('cancel')
    assert page.evaluate('k=>JSON.parse(localStorage.getItem(k)).selected',keys[1]) == '间奏'
    assert page.evaluate('probe.jobs') == 2
    # A second click that arrives before decoding finishes belongs to C.
    page.evaluate("""sourceBytes=>{
      const proto=BaseAudioContext.prototype,decode=proto.decodeAudioData
      proto.decodeAudioData=function(...args){
        // The previous voice can still be converting float WAV windows
        // during its release. Block only the complete C.mp3 fixture.
        if(args[0].byteLength!==sourceBytes)return decode.apply(this,args)
        proto.decodeAudioData=decode
        return new Promise(resolve=>{window.releaseSong=()=>resolve(decode.apply(this,args))})
      }
    }""",len(files[2]['buffer']))
    click('next')
    page.wait_for_function("()=>typeof window.releaseSong==='function'")
    click('customize')
    expect(item('custom')).not_to_be_visible()
    expect(item('customize')).to_have_attribute('aria-busy','true')
    page.evaluate('window.releaseSong()')
    expect(item('custom')).to_be_visible()
    expect(page.locator('#songs li.current')).to_have_attribute('data-id',keys[2])
    expect(item('editTitle')).to_have_text(item('title').text_content())
    expect(item('loading')).to_be_hidden()
    click('cancel')
    print('Touch' if mobile else 'Desktop', 'early click, immediate editor, delayed result, preview, reuse, cancel and save passed')


def main():
    source = ROOT / (sys.argv[1] if len(sys.argv)>1 else 'dist/'+VERSION+'/Reprise.html')
    files = fixtures() + [dict(name='C.mp3',mimeType='audio/mpeg',buffer=(ROOT/'assets/metro.mp3').read_bytes())]
    with sync_playwright() as pw:
        browser = pw.chromium.launch(channel='msedge',headless=True,args=['--mute-audio'])
        for mobile in [False,True]:
            page = browser.new_page(viewport=dict(width=390,height=844) if mobile else dict(width=1320,height=820),
                                    is_mobile=mobile,has_touch=mobile)
            page.set_default_timeout(8500)
            errors = []
            page.on('pageerror',lambda error:errors.append(str(error)))
            check(page,source,files,mobile)
            assert not errors, errors
            page.close()
        browser.close()


if __name__ == '__main__':
    main()
