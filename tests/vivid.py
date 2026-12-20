"""Play local AV3A fixtures through the packaged player in a muted Edge context.

Run with the HTML and a local folder containing mc.m4a, stereo.m4a,
mc-tail.m4a and bad-crc.m4a. Pass --without-module for the fallback build.
No codec data, recordings or player settings are committed by this test.
"""
import argparse
from pathlib import Path
import re
import subprocess

from playwright.sync_api import expect, sync_playwright

ROOT = Path(__file__).resolve().parents[1]
PROBE = """
const original = AudioContext.prototype.createAnalyser;
AudioContext.prototype.createAnalyser = function () {
  const meter = window.vividMeter = original.call(this);
  return meter;
};
window.signalStats = {peak:0, active:0, invalid:false};
setInterval(() => {
  const meter = window.vividMeter;
  if (!meter || meter.context.state !== 'running' ||
      !document.body?.classList.contains('playing')) return;
  const data = new Float32Array(meter.fftSize);
  meter.getFloatTimeDomainData(data);
  let peak = 0;
  for (const sample of data) peak = Math.max(peak, Math.abs(sample));
  if (!Number.isFinite(peak)) signalStats.invalid = true;
  if (peak > 1e-7) signalStats.active++;
  signalStats.peak = Math.max(peak, signalStats.peak);
}, 25);
"""


def wrap(data):
    # Reuse the generated NCM helper. A deliberately misleading tag checks
    # that the inner sample description, not the tag, determines the codec.
    return subprocess.run(['node', '--input-type=module', '-e', """
      import {demoWrapper} from './tests/album-fixtures.mjs'
      import {readFileSync} from 'node:fs'
      process.stdout.write(demoWrapper(0, undefined, {
        data: readFileSync(0), tags: {musicName:'wrapped',format:'flac'}
      }))
    """], cwd=ROOT, input=data, capture_output=True, check=True).stdout


def fixtures(folder):
    for file in ('mc.m4a', 'stereo.m4a', 'mc-tail.m4a', 'bad-crc.m4a'):
        data = (folder / file).read_bytes()
        yield file, data
        if file == 'mc-tail.m4a':
            yield 'wrapped.ncm', wrap(data)


def exercise(browser, html, name, data, without_module):
    # Give each sample a fresh player, cache and analyser. A previous
    # recording must never satisfy a PCM assertion for the next one.
    page = browser.new_page(viewport={'width': 1260, 'height': 820})
    page.set_default_timeout(15000)
    errors = []
    page.on('pageerror', lambda error: errors.append(str(error)))

    def block(route):
        errors.append('unexpected network request')
        route.abort()

    page.route(re.compile(r'^https?://'), block)
    page.add_init_script(PROBE)
    page.goto(html.resolve().as_uri())
    get = page.locator
    page.wait_for_selector('#dock[aria-busy=false]')
    previous = get('#title').text_content()
    get('#files').set_input_files({
        'name': name,
        'mimeType': 'application/octet-stream' if name.endswith('.ncm') else 'audio/mp4',
        'buffer': data
    })
    expect(get('#songs .formatTag')).to_have_text('臻音')
    page.wait_for_function("""() => document.querySelector('#dock').getAttribute('aria-busy') === 'false'
        && (document.querySelector('#songs li.current') || document.querySelector('#message').textContent)""")
    message = get('#message').text_content() or ''
    if without_module or name == 'bad-crc.m4a':
        pattern = r'AV3A|臻音|Audio Vivid' if without_module else r'CRC|校验'
        assert re.search(pattern, message, re.I), (name, message)
        if without_module:
            assert re.search(r'模块|解码|安装|构建', message), message
        expect(get('#title')).to_have_text(previous)
        expect(get('#songs li.current')).to_have_count(0)
        assert not page.evaluate("document.body.classList.contains('playing')")
        print(name, 'rejected:', message)
    else:
        assert get('#songs li.current').count() == 1, (name, message)
        expect(get('#title')).to_have_text(Path(name).stem)
        spec = get('#spec').text_content()
        assert re.search(r'AV3A|臻音|Audio Vivid', spec, re.I), (name, spec)
        if name.endswith('.ncm'):
            assert 'NCM' in spec, spec
        if name != 'stereo.m4a':
            # mc-tail declares two channels in stsd. The decoder must read
            # the real twelve-channel layout from the access unit instead.
            assert '12' in spec and '立体声' in spec, spec
        duration = get('#duration').text_content()
        assert duration in ('00:04', '00:05', '00:06'), (name, duration)
        get('#play').click()
        page.wait_for_function("""() => signalStats.active >= 3 &&
          document.querySelector('#progress').valueAsNumber > 280""", timeout=10000)
        before = page.evaluate('signalStats.active')
        get('#progress').evaluate("""bar => {
          bar.value = '650';
          bar.dispatchEvent(new Event('change'));
        }""")
        page.wait_for_function("""n => signalStats.active > n+3 &&
          document.querySelector('#progress').valueAsNumber > 690""", arg=before, timeout=5000)
        stats = page.evaluate('signalStats')
        assert not stats['invalid'] and stats['peak'] > 1e-4, (name, stats)
        print(name, spec, duration, 'peak', stats['peak'])
    assert not errors, (name, errors)
    page.close()


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('html', type=Path)
    parser.add_argument('fixtures', type=Path)
    parser.add_argument('--without-module', action='store_true')
    args = parser.parse_args()
    with sync_playwright() as pw:
        browser = pw.chromium.launch(channel='msedge', headless=True, args=['--mute-audio'])
        try:
            for name, data in fixtures(args.fixtures):
                exercise(browser, args.html, name, data, args.without_module)
        finally:
            browser.close()
