"""Android host simulation for the paused rim clock. Device power needs a real trace."""
import json
import sys
from pathlib import Path
from urllib.parse import urlsplit

from playwright.sync_api import sync_playwright
from local_fixture import seed

ROOT = Path(__file__).resolve().parents[1]
VERSION = json.loads((ROOT / 'package.json').read_text('utf8'))['version']
SOURCE = ROOT / (sys.argv[1] if len(sys.argv) > 1 else f'dist/{VERSION}/Reprise.html')
ORIGIN = 'https://appassets.androidplatform.net'


def serve(route):
    path = urlsplit(route.request.url).path
    if path == '/reprise.html':
        route.fulfill(path=SOURCE, content_type='text/html')
    elif path == '/library':
        route.fulfill(json=[])
    else:
        route.abort()


PROBE = """() => {
    const {port1, port2} = new MessageChannel()
    window.host = port1
    window.rim = (selector='#play') => document.querySelector(selector+' .rimWindow>i')?.getAnimations()[0]
    window.scans = 0
    for (const proto of [Document.prototype, Element.prototype]) {
        const find = proto.querySelectorAll
        proto.querySelectorAll = function(selector) {
            if (selector.includes('aside nav .active')) scans++
            return find.call(this, selector)
        }
    }
    window.postMessage('reprise-audio', '*', [port2])
}"""

# Measure wall-clock progression without imposing a high-rate animation loop
# or using the emulated browser's display refresh rate as a device metric.
SAMPLE = """async () => {
    const animation = rim()
    const descriptor = Object.getOwnPropertyDescriptor(Animation.prototype,'currentTime')
    const samples = []
    Object.defineProperty(animation,'currentTime',{
        configurable: true,
        get: descriptor.get,
        set(value) { samples.push([performance.now(),value]); descriptor.set.call(this,value) }
    })
    const songs = document.querySelector('#songs')
    const before = scans
    for (let i=0; i<280; i++) songs.append(songs.firstChild.cloneNode(true))
    await new Promise(resolve=>setTimeout(resolve,1550))
    delete animation.currentTime
    const [start,phase] = samples[0]
    const [end,last] = samples.at(-1)
    const span = end-start
    return {hz:1000*(samples.length-1)/span, scans:scans-before,
            drift:Math.abs((last-phase+36000)%36000-span)}
}"""


def check(browser):
    p = browser.new_page(viewport=dict(width=390, height=820), has_touch=True, is_mobile=True,
                         device_scale_factor=2, user_agent='Mozilla/5.0 (Linux; Android 14) Chrome/134.0 Mobile')
    p.set_default_timeout(8000)
    errors = []
    p.on('pageerror', lambda e: errors.append(str(e)))
    p.route('**/*', serve)
    p.goto(ORIGIN + '/reprise.html')
    seed(p)
    p.evaluate(PROBE)

    def wait(expr):
        p.wait_for_function('() => ' + expr)

    idle = "rim()?.playState==='paused'"
    wait(idle)
    p.wait_for_timeout(350)
    result = p.evaluate(SAMPLE)
    print('Paused Android masks', result)
    assert 8 < result['hz'] < 18 and result['drift'] < 60 and result['scans'] == 0, result
    p.locator('#play').tap()
    wait("rim()?.playState==='running' && rim().playbackRate>1")
    p.locator('#expand').tap()
    wait("rim('.vinyl')?.playState==='running' && !rim('.sleeve')")
    p.locator('#play').tap()
    wait(idle)
    wait("""Array.from(document.querySelectorAll('.rimWindow>i'), el=>el.getAnimations()[0])
           .every(a=>a.playState==='paused' && a.currentTime===rim().currentTime)""")
    p.evaluate("host.postMessage('motion:pause')")
    wait("!document.querySelector('.rimWindow')")
    p.evaluate("host.postMessage('motion:resume')")
    wait(idle)
    p.locator('#timer').tap()
    wait("!rim() && rim('#arm')?.playState==='paused'")
    p.keyboard.press('Escape')
    wait(idle)
    p.locator('#collapse').tap()
    wait("!rim('.vinyl') && rim('.sleeve')?.playState==='paused'")
    p.set_viewport_size(dict(width=1240, height=750))
    wait("rim('.volume')?.playState==='paused'")
    p.evaluate("document.documentElement.dataset.theme='lines'")
    wait("!document.querySelector('.rimWindow')")
    p.evaluate("document.documentElement.dataset.theme='prism'")
    wait(idle)
    p.evaluate("""()=>{
        const button=document.createElement('button')
        button.id='probeButton'
        button.className='button'
        button.textContent='Alpha'
        document.querySelector('.about').append(button)
    }""")
    wait("rim('#probeButton')?.playState==='paused'")
    p.evaluate("document.getElementById('probeButton').textContent='Beta'")
    wait("rim('#probeButton')?.playState==='paused'")
    p.evaluate("document.getElementById('probeButton').className=''")
    wait("!rim('#probeButton')")
    assert not errors, errors
    p.close()


if __name__ == '__main__':
    with sync_playwright() as pw:
        browser = pw.chromium.launch(channel='msedge', args=['--mute-audio'])
        check(browser)
        browser.close()
