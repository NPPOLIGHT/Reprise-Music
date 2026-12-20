"""Verify custom song artwork, album isolation and Android art messages offline."""
import base64
import hashlib
from io import BytesIO
from urllib.parse import urlsplit

from PIL import Image
from playwright.sync_api import expect, sync_playwright

from android_art import ANDROID, HOST, SOURCE, album_files


def picture(rgb):
    sink = BytesIO()
    Image.new('RGB', (568, 480), rgb).save(sink, format='PNG')
    return dict(name='adjust.png', mimeType='image/png', buffer=sink.getvalue())


def exercise(browser):
    files = album_files()[:4]
    # The recordings share an album and have distinct local sidecar images.
    for item, original in zip(files[::2], [b'#cc6533', b'#28727e']):
        assert original in item['buffer']
        item['buffer'] = item['buffer'].replace(original, b'Artwork', 1)
    keys = ['reprise.v1.'+hashlib.sha256(f['buffer']).hexdigest() for f in files[::2]]
    original, second, custom = (204, 101, 51), (40, 114, 126), (227, 52, 192)
    errors = []
    context = browser.new_context(viewport={'width': 375, 'height': 812}, is_mobile=True, has_touch=True,
                                  user_agent='Mozilla/5.0 (Linux; Android 14) Chrome/134.0 Mobile')

    def respond(route):
        path = urlsplit(route.request.url).path
        if path == '/reprise.html':
            route.fulfill(path=SOURCE, content_type='text/html')
        elif path == '/library':
            route.fulfill(json=[])
        else:
            route.abort()
    context.route('**/*', respond)

    def boot():
        p = context.new_page()
        p.set_default_timeout(8500)
        p.on('pageerror', lambda e: errors.append(str(e)))
        p.goto(ANDROID+'/reprise.html')
        p.wait_for_selector('#dock[aria-busy=false]')
        p.locator('#files').set_input_files(files)
        expect(p.locator('#title')).to_have_text('潮汐之外')
        p.wait_for_selector('#dock[aria-busy=false]')
        p.evaluate(HOST)
        p.evaluate('mock.hold=false')
        return p

    def tap(item):
        page.locator('#'+item).tap()

    def image(selector, rgb):
        # Match the decoded pixels, including the row thumbnails. Opaque
        # fallback SVGs, stale blob URLs or a mismatched JPEG must fail.
        page.wait_for_function("""([selector, rgb])=>{
            const img=document.querySelector(selector)
            if(!img?.complete || !img.naturalWidth || !img.currentSrc)return false
            const c=document.createElement('canvas')
            c.width=c.height=1
            const ctx=c.getContext('2d')
            ctx.drawImage(img,0,0,1,1)
            const data=ctx.getImageData(0,0,1,1).data
            return rgb.every((v,i)=>Math.abs(v-data[i])<=10)
        }""", arg=[selector,rgb])

    def art(rgb, title='潮汐之外', after=0):
        page.wait_for_function("""([count,title])=>mock.arts.length>count &&
            mock.state?.album==='Artwork' && mock.state.title===title &&
            mock.arts.at(-1).mediaId===mock.state.mediaId""", arg=[after,title])
        page.wait_for_timeout(220)
        raw = base64.b64decode(page.evaluate('mock.arts.at(-1).jpeg'),validate=True)
        with Image.open(BytesIO(raw)) as cover:
            assert cover.size == (256,256) and cover.format=='JPEG'
            pixel = cover.getpixel((128,128))
            assert max(abs(a-b) for a,b in zip(rgb,pixel))<=10, (title, rgb, pixel)
        for selector in ['#miniArt','#discArt','#editArt']:
            image(selector,rgb)
        return page.evaluate('mock.arts.length')

    def rows(first):
        for key, rgb in zip(keys, [first,second]):
            image('#songs li[data-id="'+key+'"] .albumLink img',rgb)

    def edit(rgb):
        # The record spins while playing. Tap the invariant centre so the
        # browser still performs hit testing without waiting for it to stop.
        disc = page.locator('#discArt')
        expect(disc).to_be_visible()
        page.wait_for_timeout(360)
        x,y = disc.evaluate("""el=>{
            const r=el.getBoundingClientRect()
            return [r.left+r.width/2,r.top+r.height/2]
        }""")
        assert page.evaluate('([x,y])=>document.elementFromPoint(x,y)?.id',[x,y])=='discArt'
        page.touchscreen.tap(x,y)
        image('#songArtwork img',rgb)
        tap('editSongCover')
        expect(page.locator('#coverEditor')).to_be_visible()

    def choose(rgb):
        with page.expect_file_chooser() as fc:
            tap('pickArt')
        fc.value.set_files(picture(rgb))
        expect(page.locator('#saveArt')).to_be_enabled()

    def ref(index=0):
        return page.evaluate('key=>localStorage.getItem("reprise.songArt."+key)',keys[index])

    page = boot()
    count = art(original)
    rows(original)
    tap('play')
    tap('expand')
    edit(original)
    choose(custom)
    assert page.evaluate("window.repriseBack()")
    expect(page.locator('#coverEditor')).to_have_count(0)
    assert not ref()
    image('#discArt',original)
    edit(original)
    # A slow JPEG encode for an earlier edit must not overwrite the new one.
    pending = (25, 122, 255)
    choose(pending)
    page.evaluate('mock.hold=true')
    tap('saveArt')
    expect(page.locator('#coverEditor')).to_have_count(0)
    page.wait_for_function("()=>!!mock.release")
    edit(pending)
    choose(custom)
    page.locator('#coverEditor input[type=range]').press('End')
    tap('saveArt')
    expect(page.locator('#coverEditor')).to_have_count(0)
    saved = ref()
    assert saved and len(saved)==36 and not ref(1)
    count = art(custom,after=count)
    page.evaluate('mock.release()')
    page.wait_for_timeout(250)
    assert page.evaluate('mock.arts.length')==count
    assert page.evaluate('mock.state.playing')
    tap('collapse')
    rows(custom)
    tap('moreTools')
    tap('scanLibrary')
    expect(page.locator('#contextRail')).to_be_hidden()
    rows(custom)
    page.evaluate("mock.host.postMessage('next')")
    count = art(second,'玻璃花房',count)
    page.evaluate("mock.host.postMessage('previous')")
    count = art(custom,after=count)
    assert ref()==saved and not ref(1)
    tap('play')
    page.close()

    # A new WebView page loses every in-memory image and URL. Re-grant the
    # same local audio, retaining only IndexedDB and localStorage.
    page = boot()
    count = art(custom)
    rows(custom)
    assert ref()==saved and not ref(1)
    tap('expand')
    edit(custom)
    expect(page.locator('#coverEditor input[type=range]')).to_have_value('400')
    tap('resetArt')
    expect(page.locator('#coverEditor')).to_have_count(0)
    art(original,after=count)
    assert not ref() and not ref(1)
    tap('collapse')
    rows(original)
    page.close()

    page = boot()
    art(original)
    rows(original)
    assert not ref() and not ref(1)
    assert not errors,errors
    context.close()
    print('Local artwork, cancellation, save, list, album isolation, notification, reopen and reset passed')


if __name__=='__main__':
    with sync_playwright() as pw:
        browser=pw.chromium.launch(channel='msedge',headless=True,args=['--mute-audio'])
        exercise(browser)
        browser.close()
