"""Exercise the mobile player with Chromium touch input against the offline HTML."""
from io import BytesIO
import json
from pathlib import Path
import sys
import wave

from playwright.sync_api import expect, sync_playwright
from local_fixture import seed

ROOT = Path(__file__).resolve().parents[1]
VERSION = json.loads((ROOT / "package.json").read_text("utf8"))["version"]
UA = ("Mozilla/5.0 (Linux; Android 14; Pixel 7) AppleWebKit/537.36 "
      "(KHTML, like Gecko) Chrome/142.0.0.0 Mobile Safari/537.36")


def clips():
    """Distinct, short WAVs provide enough real rows to scroll a narrow library."""
    for i in range(16):
        with BytesIO() as out:
            with wave.open(out, "wb") as f:
                f.setparams((1, 2, 8000, 0, "NONE", ""))
                f.writeframes(bytes((i, 0)) + bytes(15998))
            yield dict(name=f"clip-{i:02}.wav", mimeType="audio/wav", buffer=out.getvalue())


def verify(page):
    cdp = page.context.new_cdp_session(page)
    detail = page.locator("#detail")
    progress = page.locator("#progress")
    cover = "#expand .miniCover"
    lyric = page.locator("#currentLine")

    def drag(selector, dx, dy, x=.5, y=.5, cancel=False):
        # CDP goes through hit testing, touch-action, pointer capture and click synthesis.
        rect = page.locator(selector).bounding_box()
        assert rect, selector
        left = rect["x"] + x * rect["width"]
        top = rect["y"] + y * rect["height"]
        for step in range(9):
            cdp.send("Input.dispatchTouchEvent", {
                "type": "touchMove" if step else "touchStart",
                "touchPoints": [{"id": 1, "x": left + dx * step / 8, "y": top + dy * step / 8}],
            })
        if max(abs(dx), abs(dy)) < 25:
            page.wait_for_timeout(150)
        cdp.send("Input.dispatchTouchEvent", {
            "type": "touchCancel" if cancel else "touchEnd", "touchPoints": [],
        })
        page.wait_for_timeout(350)

    def expanded(show):
        assert detail.is_visible() == show
        assert page.locator("#library").evaluate("el=>el.inert") == show
        assert page.locator("#expand").is_visible() != show

    def back():
        assert page.evaluate("window.repriseBack()")
        page.wait_for_timeout(350)

    page.locator("#dock[aria-busy=false]").wait_for()
    # A rail drag must seek. A cover drag passing over the rail must not.
    drag("#progress", 85, 0, x=.12)
    expanded(False)
    assert 300 < int(progress.input_value()) < 465, progress.input_value()
    for width, height, theme in [(320, 568, "prism"), (360, 720, "lines"),
                                 (390, 844, "paper"), (320, 640, "classic"),
                                 (390, 844, "night")]:
        page.set_viewport_size({"width": width, "height": height})
        page.evaluate("key=>document.documentElement.dataset.theme=key", theme)
        page.wait_for_timeout(150)
        pos = progress.input_value()
        drag(cover, 3, -165)
        expanded(True)
        expect(lyric).to_be_hidden()
        drag(".record", 2, 170)
        expanded(False)
        assert progress.input_value() == pos, theme
        assert not page.locator("dialog[open]").count(), theme

    drag(cover, 105, -12)
    expanded(False)
    drag(cover, 0, -18)
    expanded(False)
    drag(cover, 0, -150, cancel=True)
    expanded(False)
    drag("#play", 0, -160)
    expanded(False)
    expect(page.locator("#play")).to_have_attribute("aria-label", "播放")
    page.locator(cover).tap()
    page.wait_for_timeout(400)
    expanded(True)
    drag(".record", 110, 10)
    expanded(True)
    drag(".record", 1, 18)
    expanded(True)
    drag(".record", 0, 165, cancel=True)
    expanded(True)
    drag("#progress", 110, 0, x=.2)
    expanded(True)
    assert 500 < int(progress.input_value()) < 800, progress.input_value()

    for opener, dialog in [("#customize", "#custom"), ("#queue", "#drawer")]:
        page.locator(opener).tap()
        panel = page.locator(dialog + "[open]")
        panel.wait_for()
        page.wait_for_timeout(350)
        drag(dialog, 0, 130, y=.23)
        expect(panel).to_be_visible()
        expanded(True)
        back()
        expect(panel).to_be_hidden()
        expanded(True)
    back()
    expanded(False)
    assert not page.evaluate("window.repriseBack()")

    # Continue playing the same track across a round trip via blank detail space.
    page.locator("#play").tap()
    page.wait_for_selector("body.playing")
    before = int(progress.input_value())
    title = page.locator("#title").inner_text()
    drag(cover, 0, -185)
    expanded(True)
    drag(".detailInner", 0, 180, x=.07, y=.45)
    expanded(False)
    assert page.locator("#title").inner_text() == title
    assert int(progress.input_value()) > before
    expect(page.locator("#play")).to_have_attribute("aria-label", "暂停")
    page.locator("#play").tap()

    page.set_viewport_size({"width": 320, "height": 568})
    sidecar = dict(name="clip-00.lrc", mimeType="text/plain", buffer=b"[00:00.00]Track zero\n[00:00.50]Second line")
    existing = page.locator("#songs .song").count()
    page.locator("#files").set_input_files([*clips(), sidecar])
    expect(page.locator("#songs .song")).to_have_count(existing+16)
    page.locator("#dock[aria-busy=false]").wait_for()
    page.locator("#songs .songButton").nth(12).evaluate("el=>el.scrollIntoView({block:'center'})")
    page.wait_for_timeout(150)
    snapshot = """()=>[document.querySelector('#heading').textContent,
        document.querySelector('main').scrollTop,document.querySelector('.table').scrollTop]"""
    original = page.evaluate(snapshot)
    assert max(original[1:]) > 200, original
    drag(cover, 0, -145)
    expanded(True)
    expect(lyric).to_have_text("Track zero")
    expect(lyric).to_be_visible()
    drag("#currentLine", 0, 160)
    expanded(True)
    assert not page.locator("dialog[open]").count()
    lyric.tap()
    expect(page.locator("#lyricsPanel[open]")).to_be_visible()
    expect(page.locator("#lyricLines .line")).to_have_count(2)
    back()
    expect(page.locator("#lyricsPanel")).to_be_hidden()
    expanded(True)
    drag(".detailInner", 0, 145, x=.08, y=.55)
    expanded(False)
    assert page.evaluate(snapshot) == original


if __name__ == "__main__":
    path = ROOT / (sys.argv[1] if len(sys.argv) > 1 else f"dist/{VERSION}/Reprise.html")
    with sync_playwright() as pw:
        browser = pw.chromium.launch(channel="msedge", headless=True, args=["--mute-audio"])
        page = browser.new_page(viewport={"width": 320, "height": 568}, user_agent=UA,
                                is_mobile=True, has_touch=True)
        page.set_default_timeout(6500)
        errors = []
        page.on("pageerror", lambda e: errors.append(str(e)))
        page.on("request", lambda r: errors.append(r.url) if r.url.startswith("http") else None)
        page.goto(path.resolve().as_uri())
        seed(page)
        verify(page)
        assert not errors, errors
        browser.close()
        print("Mobile touch, five themes, cancelled gestures, seek, lyrics, overlays, back and list position passed")
