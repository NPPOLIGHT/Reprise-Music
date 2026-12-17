"""Check actual downstream audio after expiry, suspension and track changes."""
import sys
from pathlib import Path
import json
from playwright.sync_api import sync_playwright, expect

ROOT=Path(__file__).resolve().parents[1]
player=ROOT/(sys.argv[1] if len(sys.argv)>1 else ("dist/"+json.loads((ROOT/"package.json").read_text("utf-8"))["version"]+"/Reprise.html"))

with sync_playwright() as pw:
    browser=pw.chromium.launch(channel='msedge',args=['--mute-audio'])
    page=browser.new_page()
    page.set_default_timeout(6500)
    # Observe the Web Audio output in the isolated test page; no microphone.
    page.add_init_script("""
       const original=AudioContext.prototype.createAnalyser
       AudioContext.prototype.createAnalyser=function(){
         const meter=original.call(this)
         window.testMeter=meter
         return meter
       }
    """)
    page.goto(player.resolve().as_uri())
    page.locator('#dock[aria-busy=false]').wait_for()

    def click(name):
        page.locator("#"+name).click()

    def peak():
        return page.evaluate("""()=>{
          const m=window.testMeter, y=new Float32Array(m.fftSize)
          m.getFloatTimeDomainData(y)
          return Math.max(...y.map(Math.abs))
        }""")

    def expect_sound():
        page.wait_for_timeout(520)
        peaks=[peak()]
        for _ in range(3):
            page.wait_for_timeout(100)
            peaks.append(peak())
        assert min(peaks)>.0001, peaks
        print('active signal',round(min(peaks),3),round(max(peaks),3))

    click("play")
    expect_sound()
    for action in ["fade","pause"]:
        click("timer")
        page.locator("#minutes").fill("0")
        page.locator("#seconds").fill("3")
        page.locator("#endAction").select_option(action)
        click("arm")
        expect(page.locator("#play")).to_have_attribute("aria-label","播放",timeout=6500)
        page.wait_for_timeout(750)
        assert page.evaluate("window.testMeter.context.state")=="suspended"
        assert peak()<.0001
        click("play")
        expect_sound()
        click("next")
        page.locator('#dock[aria-busy=false]').wait_for()
        expect_sound()
        click("prev")
        page.locator('#dock[aria-busy=false]').wait_for()
        expect_sound()
        print(action,"timer / restart / skip both ways passed")
    browser.close()
