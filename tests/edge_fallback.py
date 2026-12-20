"""Exercise full and paged fallback on generated stereo audio in the packaged app."""
from io import BytesIO
import json
from pathlib import Path
import sys

import numpy as np
import soundfile as sf
from playwright.sync_api import sync_playwright, expect

ROOT = Path(__file__).resolve().parents[1]
VERSION = json.loads((ROOT / "package.json").read_text("utf-8"))["version"]


def song(kind, seconds):
    rate = 48000
    x = np.random.default_rng(791).uniform(-.31, .31, size=rate*seconds)
    x[:rate] *= .009
    x[-rate:] *= .009
    x[4*rate:6*rate] = 0
    # First and last notes are audible on each channel but cancel in mono.
    right = x.copy()
    right[rate:2*rate] *= -1
    right[-2*rate:-rate] *= -1
    output = BytesIO()
    sf.write(output, np.stack([x, right], axis=1), rate, format=kind.upper())
    return dict(name="edge."+kind, mimeType="audio/"+kind, buffer=output.getvalue())


def verify(browser, source, mobile):
    options = dict(viewport=dict(width=390, height=844), is_mobile=True, has_touch=True,
                   user_agent="Mozilla/5.0 (Linux; Android 14) Chrome/134.0 Mobile") if mobile else {}
    page = browser.new_page(**options)
    errors = []
    page.on("pageerror", lambda e: errors.append(str(e)))
    page.goto(source.resolve().as_uri())
    el = page.locator
    el("#dock[aria-busy=false]").wait_for()
    seconds, kind = (52, "flac") if mobile else (12, "wav")
    page.evaluate("""()=>{
        window.attempts=0
        window.Worker=class {constructor(){window.attempts++;throw Error('no phrase worker')}}
    }""")
    el("#files").set_input_files(song(kind, seconds))
    expect(el("#title")).to_have_text("edge")
    el("#dock[aria-busy=false]").wait_for()
    assert page.evaluate("window.attempts") == 0
    if mobile:
        el("#expand").tap()
    el("#customize").click()
    expect(el("#choiceText")).to_have_text("去除首尾弱声")
    expect(el("#hint")).to_contain_text("保留曲中停顿")
    assert page.evaluate("window.attempts") == 1
    for name, value in [("a", .94), ("b", seconds-.92)]:
        m, s = el("#"+name).input_value().split(":")
        assert abs(60*int(m)+float(s)-value) <= .011, (name, m, s)
    el("#preview").click()
    expect(el("#previewState")).to_be_visible()
    el("#cancel").click()
    expect(el("#infinite")).to_have_attribute("aria-pressed", "false")
    assert not errors, errors
    page.close()
    print(kind, "worker failure, stereo edges, original pause and cancel passed")


if __name__ == "__main__":
    player = Path(sys.argv[1]) if len(sys.argv)>1 else ROOT/"dist"/VERSION/"Reprise.html"
    with sync_playwright() as pw:
        browser = pw.chromium.launch(channel="msedge", args=["--mute-audio"])
        for touch in (False, True):
            verify(browser, player, touch)
        browser.close()
