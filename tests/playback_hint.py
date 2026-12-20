"""Verify the Android AudioContext hint and one shared clock in the bundled player.

Run python -X utf8 -B tests/playback_hint.py [path/to/Reprise.html].
Edge simulates the host origins. Hardware buffer size and DSP require a device.
"""
from pathlib import Path
import sys

from playwright.sync_api import expect, sync_playwright

from browser import fixture


ROOT = Path(__file__).resolve().parents[1]
DEFAULT = ROOT / 'dist' / '1.0.0-rc.15-local' / 'Reprise.html'
ANDROID = 'https://appassets.androidplatform.net'
WINDOWS = 'https://reprise.invalid'

# Only intercept the real-time constructor. Offline decoders are independent.
PROBE = """rejectHint => {
    const calls = [], contexts = [], starts = [];
    window.probe = {calls, contexts, starts};
    window.AudioContext = new Proxy(AudioContext, {
        construct(target, args, ctor) {
            const hint = args[0]?.latencyHint;
            calls.push(hint ?? null);
            if (rejectHint && hint !== undefined)
                throw new TypeError('Unsupported latencyHint');
            const ctx = Reflect.construct(target, args, ctor);
            contexts.push(ctx);
            return ctx;
        }
    });
    const make = AudioContext.prototype.createAnalyser;
    AudioContext.prototype.createAnalyser = function() {
        return window.probe.meter = make.call(this);
    };
    const start = AudioBufferSourceNode.prototype.start;
    AudioBufferSourceNode.prototype.start = function(...args) {
        const result = start.apply(this, args);
        if (this.context instanceof AudioContext)
            starts.push({id: contexts.indexOf(this.context), loop: this.loop, at: args[0]});
        return result;
    };
}"""


def check(browser, source, origin, reject=False):
    mobile = origin == ANDROID
    expected = (['playback', None] if reject else ['playback']) if mobile else [None]
    options = dict(viewport=dict(width=390, height=844), is_mobile=True, has_touch=True,
                   user_agent='Mozilla/5.0 (Linux; Android 14) Chrome/142.0 Mobile') if mobile else {}
    page = browser.new_page(**options)
    page.set_default_timeout(8000)
    errors = []
    page.on('pageerror', lambda error: errors.append(str(error)))
    page.add_init_script(f"({PROBE})({str(reject).lower()})")

    def serve(route):
        if route.request.url == origin + '/reprise.html':
            route.fulfill(path=source, content_type='text/html')
        elif route.request.url == origin + '/library':
            route.fulfill(json=[])
        else:
            route.abort()

    def check_clock():
        calls, count = page.evaluate('[probe.calls, probe.contexts.length]')
        assert calls == expected and count == 1, (origin, reject, calls, count)

    def wait_audio(loop):
        page.wait_for_function("""loop => {
            const source = probe.starts.at(-1);
            const ctx = probe.contexts[0];
            if (source?.id !== 0 || source.loop !== loop || ctx.state !== 'running' ||
                ctx.currentTime < source.at + 0.1 || probe.meter?.context !== ctx) return false;
            const samples = new Float32Array(probe.meter.fftSize);
            probe.meter.getFloatTimeDomainData(samples);
            return samples.some(value => Math.abs(value) > 0.0001);
        }""", arg=loop)

    try:
        page.route('**/*', serve)
        page.goto(origin + '/reprise.html')
        loc = page.locator
        loc('#dock[aria-busy=false]').wait_for()
        check_clock()
        # This short WAV has a tagged A/B pair. Normal playback does not loop.
        loc('#files').set_input_files(dict(name='clock.wav', mimeType='audio/wav', buffer=fixture()))
        expect(loc('#title')).to_have_text('clock')
        loc('#dock[aria-busy=false]').wait_for()
        if mobile:
            loc('#expand').tap()
        loc('#play').click()
        wait_audio(False)
        loc('#play').click()
        page.wait_for_function("() => probe.contexts[0].state === 'suspended'")
        loc('#customize').click()
        loc('#preview').click()
        wait_audio(True)
        loc('#cancel').click()
        page.wait_for_function("() => probe.contexts[0].state === 'suspended'")
        check_clock()
        assert page.evaluate('probe.starts.every(s => s.id === 0)')
        assert not errors, errors
        print(origin, expected, 'passed playback, pause and loop preview on one clock')
    finally:
        page.close()


if __name__ == '__main__':
    player = Path(sys.argv[1]).resolve() if len(sys.argv) > 1 else DEFAULT
    with sync_playwright() as pw:
        edge = pw.chromium.launch(channel='msedge', args=['--mute-audio'])
        try:
            check(edge, player, ANDROID)
            check(edge, player, ANDROID, reject=True)
            check(edge, player, WINDOWS)
        finally:
            edge.close()
