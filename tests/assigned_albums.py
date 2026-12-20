"""Offline tests for browsing albums and changing one track's assignment."""
from hashlib import sha256
from io import BytesIO
from urllib.parse import urlsplit

from PIL import Image
from playwright.sync_api import expect, sync_playwright

from albums import ready
from song_art import picture
from android_art import ANDROID, HOST, SOURCE, album_files, check_cover

NAMES = ('Amber A', 'Ocean B')
COLORS = ((204, 101, 51), (40, 114, 126), (228, 65, 184))
TITLE = '潮汐之外'


def fixtures():
    # Reuse the mobile test's ID3 headers and matching local JPEGs. A fourth
    # song reuses the first recording with a distinct file name and album.
    source = album_files()
    files = []
    for i, j in enumerate((0, 2, 4, 0)):
        album = i // 2
        tag = (b'#cc6533', b'#28727e', b'#4e2080')[j // 2]
        raw = source[j]['buffer']
        assert tag in raw and len(tag) == len(NAMES[album])
        name = source[j]['name'] if i < 3 else '夜幕深处.mp3'
        files.append(dict(source[j], name=name, buffer=raw.replace(tag, NAMES[album].encode(), 1)))
        files.append(dict(source[2 * album + 1], name=name[:-4] + '.jpg'))
    return files


def exercise(browser, mobile):
    files = fixtures()
    ids = ['reprise.v1.' + sha256(item['buffer']).hexdigest() for item in files[::2]]
    assert len(set(ids)) == 4
    origin = ANDROID if mobile else 'https://reprise.invalid'
    options = dict(viewport=dict(width=1300, height=820))
    if mobile:
        options = dict(viewport=dict(width=390, height=844), has_touch=True, is_mobile=True,
                       user_agent='Mozilla/5.0 (Linux; Android 14) Chrome/134.0 Mobile')
    context = browser.new_context(**options)
    errors = []

    def serve(route):
        path = urlsplit(route.request.url).path
        if path == '/reprise.html':
            route.fulfill(path=SOURCE, content_type='text/html')
        elif path == '/library':
            route.fulfill(json=[])
        else:
            route.abort()
    context.route('**/*', serve)

    def boot():
        p = context.new_page()
        p.set_default_timeout(10000)
        p.on('pageerror', lambda err: errors.append(str(err)))
        p.goto(origin + '/reprise.html')
        ready(p)
        p.locator('#files').set_input_files(files)
        expect(p.locator('#songs li')).to_have_count(4)
        expect(p.locator('#title')).to_have_text(TITLE)
        ready(p)
        if mobile:
            p.evaluate(HOST)
            p.evaluate('mock.hold=false')
        return p

    def click(selector):
        target = page.locator(selector) if isinstance(selector, str) else selector
        if mobile:
            target.tap()
        else:
            target.click()

    def cover(locator, tint):
        # Compare decoded pixels so placeholders, stale URLs and the
        # source recording's own jacket cannot masquerade as an update.
        expect(locator).to_have_count(1)
        ok = locator.evaluate("""async (img,rgb)=>{
            const c=document.createElement('canvas')
            c.width=c.height=1
            const ctx=c.getContext('2d',{willReadFrequently:true})
            const until=performance.now()+5000
            while(performance.now()<until){
                if(img.complete && img.naturalWidth && img.currentSrc){
                    ctx.drawImage(img,0,0,1,1)
                    const px=ctx.getImageData(0,0,1,1).data
                    if(rgb.every((v,i)=>Math.abs(v-px[i])<=10))return true
                }
                await new Promise(requestAnimationFrame)
            }
            return false
        }""", COLORS[tint])
        assert ok, (locator, COLORS[tint])

    def now(album, count=1, custom=False):
        tint = 2 if custom else album
        expect(page.locator('#title')).to_have_text(TITLE)
        expect(page.locator('#album')).to_have_text(NAMES[album])
        for selector in ('#discArt', '#miniArt', '#editArt'):
            cover(page.locator(selector), tint)
        if mobile:
            page.wait_for_function("""album=>mock.state?.album===album &&
                mock.state.mediaId===mock.arts.at(-1)?.mediaId""", arg=NAMES[album])
            _, raw = check_cover(page, count, TITLE)
            with Image.open(BytesIO(raw)) as image:
                assert all(abs(a - b) <= 10 for a, b in zip(image.getpixel((128, 128)), COLORS[tint]))
        if page.evaluate("'mediaSession' in navigator && 'MediaMetadata' in window"):
            assert page.evaluate('navigator.mediaSession.metadata.album') == NAMES[album]

    def rows(indices):
        songs = page.locator('#songs li')
        expect(songs).to_have_count(len(indices))
        assert set(songs.evaluate_all('rows=>rows.map(e=>e.dataset.id)')) == {ids[i] for i in indices}

    def grid(moved):
        tiles = page.locator('#albumGrid .albumTile')
        expect(tiles).to_have_count(2)
        for index, name in enumerate(NAMES):
            tile = tiles.filter(has_text=name)
            count = (1, 3)[index] if moved else 2
            expect(tile.locator('small')).to_contain_text(str(count) + ' 首')
            cover(tile.locator('img'), index)
        return tiles

    def open_album(index, indices):
        expect(page.locator('#heading')).to_have_text(NAMES[index])
        rows(indices)
        cover(page.locator('#collectionCover'), index)
        for i in indices:
            cover(page.locator('#songs li[data-id="' + ids[i] + '"] .albumLink img'), index)

    def local(moved):
        rows(range(4))
        for i, key in enumerate(ids):
            album = 1 if i == 0 and moved else i // 2
            row = page.locator('#songs li[data-id="' + key + '"]')
            expect(row.locator('.pcAlbum')).to_have_text(NAMES[album])
            cover(row.locator('.albumLink img'), album)

    def open_picker():
        click('#moreNow')
        click('#assignAlbum')
        expect(page.locator('#albumPicker')).to_be_visible()

    page = boot()
    now(0)
    local(False)
    click('[data-view=albums]:visible')
    for index in range(2):
        click(grid(False).filter(has_text=NAMES[index]))
        open_album(index, (0, 1) if index == 0 else (2, 3))
        click('#albumBack')
    click('[data-view=local]:visible')
    click('#play')
    expect(page.locator('body.playing')).to_have_count(1)
    click('#expand')
    open_picker()
    expect(page.locator('#restoreAlbum')).to_have_count(0)
    query = page.locator('#albumPicker input[type=search]')
    query.fill('absent')
    expect(page.locator('.albumOption')).to_have_count(0)
    query.fill('ocean')
    option = page.locator('.albumOption')
    expect(option).to_have_count(1)
    expect(option).to_contain_text(NAMES[1])
    cover(option.locator('img'), 1)
    click(option)
    expect(page.locator('#albumPicker')).to_be_hidden()
    now(1, 2)
    expect(page.locator('body.playing')).to_have_count(1)
    click('#moreNow')
    click('#viewAlbum')
    open_album(1, (0, 2, 3))
    click('#albumBack')
    local(True)
    click('[data-view=albums]:visible')
    grid(True)
    click('[data-view=local]:visible')
    click('#play')
    page.close()

    # A new page discards all live entries and image URLs. Re-granting the
    # same files must recover the assignment from persistent storage alone.
    page = boot()
    now(1)
    local(True)
    click('#expand')
    # A song-level override should take priority on demand. Its reset must
    # return to the chosen album, leaving the original file credits alone.
    click('#discArt')
    click('#editSongCover')
    with page.expect_file_chooser() as choose:
        click('#pickArt')
    choose.value.set_files(picture(COLORS[2]))
    click('#saveArt')
    now(1, 2, custom=True)
    click('#discArt')
    click('#editSongCover')
    click('#resetArt')
    now(1, 3)
    open_picker()
    click('#restoreAlbum')
    expect(page.locator('#albumPicker')).to_be_hidden()
    now(0, 4)
    click('#collapse')
    local(False)
    click('[data-view=albums]:visible')
    grid(False)
    page.close()

    page = boot()
    now(0)
    local(False)
    assert not errors, errors
    context.close()
    print('Android UA' if mobile else 'Desktop', 'album browsing, reassignment, custom artwork, reopen and reset passed',
          flush=True)


if __name__ == '__main__':
    with sync_playwright() as pw:
        browser = pw.chromium.launch(channel='msedge', headless=True, args=['--mute-audio'])
        for mobile in (False, True):
            exercise(browser, mobile)
        browser.close()
