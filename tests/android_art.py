"""Exercise Android media messages in a mock WebView with local files and sidecar covers."""
from io import BytesIO
from PIL import Image
from local_fixture import tracks
import base64
import json
import sys
from pathlib import Path
from urllib.parse import urlsplit

from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parents[1]
VERSION = json.loads((ROOT / 'package.json').read_text('utf8'))['version']
SOURCE = Path(sys.argv[1]) if len(sys.argv) > 1 else ROOT / 'dist' / VERSION / 'Reprise.html'
ANDROID = 'https://appassets.androidplatform.net'

# Delay one real JPEG callback at a time to reproduce a late encode deterministically.
HOST = """() => {
    window.mock = {
        events: [], generation: 0, encodes: 0, hold: true,
        connect() {
            const {port1, port2} = new MessageChannel();
            const generation = ++this.generation;
            this.host = port1;
            port1.onmessage = ({data}) => {
                if (typeof data !== 'string') return;
                const art = data.startsWith('art:');
                if (!art && !data.startsWith('{')) return;
                const value = JSON.parse(art ? data.slice(4) : data);
                this.events.push({...value, art, generation});
            };
            window.postMessage('reprise-audio', '*', [port2]);
        },
        get arts() { return this.events.filter(e => e.art); },
        get state() { return this.events.filter(e => !e.art).at(-1); }
    };
    const encode = HTMLCanvasElement.prototype.toBlob;
    HTMLCanvasElement.prototype.toBlob = function(cb, mime, ...args) {
        if (mime !== 'image/jpeg' || this.width !== 256)
            return encode.call(this, cb, mime, ...args);
        mock.encodes++;
        const hold = mock.hold;
        mock.hold = false;
        return encode.call(this, blob => {
            if (hold) mock.release = () => {mock.release = null; cb(blob)};
            else cb(blob);
        }, mime, ...args);
    };
    mock.connect();
}"""


def check_cover(page, count, title, generation=1):
    page.wait_for_function('n => mock.arts.length >= n', arg=count)
    state, art = page.evaluate('[mock.state, mock.arts.at(-1)]')
    assert state['title'] == title and state['duration'] > 0 and state['artist'] and state['album']
    assert state['generation'] == art['generation'] == generation
    assert state['mediaId'] and state['mediaId'] == art['mediaId']
    raw = base64.b64decode(art['jpeg'], validate=True)
    assert raw.startswith(b'\xff\xd8') and raw.endswith(b'\xff\xd9') and len(raw) <= 131072

    # Compare the decoded thumbnail with the actual image visible on the dock.
    width, height, error = page.evaluate("""async () => {
        const bytes = Uint8Array.from(atob(mock.arts.at(-1).jpeg), c => c.charCodeAt(0));
        const bitmap = await createImageBitmap(new Blob([bytes], {type:'image/jpeg'}));
        const canvas = document.createElement('canvas');
        canvas.width = canvas.height = 256;
        const ctx = canvas.getContext('2d', {willReadFrequently:true});
        function pixels(source) {
            ctx.drawImage(source, 0, 0, 256, 256);
            return ctx.getImageData(0, 0, 256, 256).data;
        }
        const a = pixels(bitmap), b = pixels(document.querySelector('#miniArt'));
        let sum = 0;
        for (let i=0; i<a.length; i++) sum += Math.abs(a[i]-b[i]);
        return [bitmap.width, bitmap.height, sum/a.length];
    }""")
    assert (width, height) == (256, 256) and error < 10, (width, height, error)
    return art['mediaId'], raw


def album_files():
    result=[]
    for item,colour in zip(tracks(),['#cc6533','#28727e','#4e2080']):
        # Add artist and album to a memory-only ID3v2.3 header.
        fields=b''
        for key,value in [(b'TPE1',b'Fixture'),(b'TALB',colour.encode('ascii'))]:
            raw=bytes(1)+value
            fields+=key+len(raw).to_bytes(4,'big')+bytes(2)+raw
        assert len(fields)<128
        item['buffer']=b'ID3'+bytes([3,0,0,0,0,0,len(fields)])+fields+item['buffer']
        out=BytesIO()
        Image.new('RGB',(512,512),colour).save(out,format='JPEG')
        result.extend([item,dict(name=item['name'][:-4]+'.jpg',mimeType='image/jpeg',buffer=out.getvalue())])
    return result


def exercise(browser):
    page = browser.new_page(viewport={'width': 375, 'height': 812}, is_mobile=True, has_touch=True,
                            user_agent='Mozilla/5.0 (Linux; Android 14) Chrome/134.0 Mobile')
    page.set_default_timeout(12000)
    errors = []
    page.on('pageerror', lambda err: errors.append(str(err)))

    def route(r):
        url = urlsplit(r.request.url)
        if url.path == '/reprise.html':
            r.fulfill(path=SOURCE, content_type='text/html')
        elif url.path == '/library':
            r.fulfill(json=[])
        else:
            r.abort()

    page.route('**/*', route)
    page.goto(ANDROID + '/reprise.html')
    page.wait_for_selector('#dock[aria-busy=false]')
    page.locator('#files').set_input_files(album_files())
    page.wait_for_selector('#songs li.current')
    page.wait_for_selector('#dock[aria-busy=false]')
    page.wait_for_function("()=>document.querySelector('#title').innerText==='潮汐之外'")
    page.evaluate(HOST)

    page.wait_for_function('() => mock.release && mock.state')
    assert page.evaluate('mock.arts.length === 0 && !mock.state.playing')
    page.evaluate('mock.release()')
    first, a = check_cover(page, 1, '潮汐之外')

    # Allow an actual periodic playback update, then pause and seek.
    page.locator('#play').tap()
    page.wait_for_function('() => mock.state.playing && mock.state.position >= 4700')
    assert page.evaluate('mock.state.mediaId') == first
    page.evaluate("mock.host.postMessage('pause')")
    page.wait_for_function('() => !mock.state.playing')
    page.evaluate("mock.host.postMessage('seek:15000')")
    page.wait_for_function('() => mock.state.position === 15000')
    page.wait_for_timeout(300)
    assert page.evaluate('[mock.arts.length, mock.encodes, mock.state.mediaId]') == [1, 1, first]

    # Hold track two until the cover for track three is already on the host.
    page.evaluate("() => {mock.hold = true; mock.host.postMessage('next')}")
    page.wait_for_function("() => mock.release && mock.state.title === '玻璃花房'")
    pending = page.evaluate('mock.state.mediaId')
    assert pending and pending != first and page.evaluate('mock.arts.length') == 1
    page.evaluate("mock.host.postMessage('next')")
    third, c = check_cover(page, 2, '凌晨快车')
    assert third not in (first, pending)
    page.evaluate('mock.release()')
    page.wait_for_timeout(300)
    assert page.evaluate('mock.arts.length') == 2
    page.evaluate("mock.host.postMessage('previous')")
    second, b = check_cover(page, 3, '玻璃花房')
    assert second not in (first, third) and len({a, b, c}) == 3

    # A reconnected port needs a fresh state and image even for the same media.
    page.evaluate('mock.connect()')
    assert check_cover(page, 4, '玻璃花房', generation=2) == (second, b)
    page.wait_for_timeout(300)
    assert page.evaluate('mock.arts.length') == 4
    latest = {}
    for art, channel, media_id, jpeg in page.evaluate(
        'mock.events.map(({art,generation,mediaId,jpeg}) => [art,generation,mediaId,!!jpeg])'
    ):
        assert media_id and art == jpeg
        if art:
            assert latest.get(channel) == media_id
        else:
            latest[channel] = media_id
    assert not errors, errors
    page.close()
    print('Android media bridge passed: 3 local covers, playback, stale JPEG, reconnect')


if __name__ == '__main__':
    with sync_playwright() as pw:
        browser = pw.chromium.launch(channel='msedge', headless=True, args=['--mute-audio'])
        try:
            exercise(browser)
        finally:
            browser.close()
