"""Verify the whole mobile player moves together through drag and release."""
from pathlib import Path
import sys

from playwright.sync_api import sync_playwright

from mobile_gestures import ROOT, UA, VERSION


def verify(page):
    get = page.locator
    get("#dock[aria-busy=false]").wait_for()
    get("#files").set_input_files(str(ROOT / "assets/tide.mp3"))
    get("#songs .song.current").wait_for()
    get("#play").tap()
    page.wait_for_selector("body.playing")
    cdp = page.context.new_cdp_session(page)

    def touch(phase, y=None):
        points = [] if y is None else [dict(id=1, x=100, y=y)]
        cdp.send("Input.dispatchTouchEvent", {"type": "touch" + phase, "touchPoints": points})

    # Measure the outer element, not the rotating image within the sleeve.
    page.evaluate("""()=>{
      const top=id=>document.querySelector(id).getBoundingClientRect().top
      window.positions=()=>['#detail','#fullTitle','.record','#dock'].map(top)
      window.follow=()=>{
        const base=positions()
        const frames=window.framesSeen=[]
        function sample(){
          const scene=document.querySelector('#detailScene')
          if(scene)frames.push([top('#detailScene'), ...positions().map((y,i)=>y-base[i])])
          if(!document.querySelector('#detail').hidden)requestAnimationFrame(sample)
        }
        sample()
      }
    }""")

    def enter():
        get("#expand").click()
        get("#detail").wait_for()
        page.wait_for_timeout(410)
        page.evaluate("follow()")

    def closed(animated=True, start_y=0):
        get("#detail").wait_for(state="hidden")
        assert not get("#detailScene,body.swipingPlayer,body.settling").count()
        assert page.evaluate("!document.querySelector('#library').inert")
        assert page.evaluate("['#detail','#dock'].every(k=>!document.querySelector(k).style.translate)")
        frames = page.evaluate("framesSeen")
        if not animated:
            assert not frames, frames
            return
        assert any(start_y + 1 < row[0] < 844 for row in frames), frames
        for row in frames:
            assert max(row) - min(row) < 2, row

    def pull(delta):
        touch("Start", 280)
        touch("Move", 298)
        touch("Move", 280 + delta)
        page.wait_for_function("document.querySelector('#detailScene')?.getBoundingClientRect().top>=" + str(delta-1))
        page.wait_for_timeout(45)
        assert page.evaluate("""()=>{
          const scene=document.querySelector('#detailScene')
          const sky=document.querySelector('#landscape')
          return scene.width===sky.width && scene.height===sky.height &&
            getComputedStyle(scene).backgroundColor.startsWith('rgb(') &&
            document.querySelector('#library').inert &&
            getComputedStyle(document.querySelector('#library')).visibility==='visible'
        }""")

    enter()
    get("#collapse").tap()
    closed()
    for theme in ("prism", "night", "lines", "paper", "classic"):
        page.evaluate("key=>document.documentElement.dataset.theme=key", theme)
        enter()
        start = int(get("#progress").input_value())
        for delta, phase in [(50, "End"), (260, "Cancel")]:
            pull(delta)
            touch(phase)
            get("#detailScene").wait_for(state="detached")
            assert get("#detail").is_visible()
            assert abs(page.evaluate("positions()[0]")) < 1
        pull(278)
        touch("End")
        closed(start_y=278)
        page.wait_for_function("start=>document.getElementById('progress').valueAsNumber>start", arg=start)
        assert get("body.playing").count()

    enter()
    assert page.evaluate("window.repriseBack() && window.repriseBack()")
    closed()
    enter()
    pull(140)
    assert page.evaluate("""()=>{
      const scene=document.querySelector('#detailScene')
      return window.repriseBack() && scene.isConnected && scene.getBoundingClientRect().top>=139
    }""")
    touch("Cancel")
    closed(start_y=140)
    # An immediate release after the first move must also complete.
    enter()
    touch("Start", 280)
    touch("Move", 405)
    touch("End")
    closed(start_y=125)
    for mode in ("reduce", "low", "still"):
        page.emulate_media(reduced_motion="reduce" if mode == "reduce" else "no-preference")
        page.evaluate("""mode=>{
          document.documentElement.dataset.power=mode==='low'?'low':'normal'
          document.documentElement.dataset.motion=mode==='still'?'0':'1'
        }""", mode)
        enter()
        touch("Start", 280)
        touch("Move", 480)
        page.wait_for_timeout(60)
        touch("End")
        closed(animated=False)


if __name__ == "__main__":
    path = ROOT / (sys.argv[1] if len(sys.argv) > 1 else f"dist/{VERSION}/Reprise.html")
    with sync_playwright() as pw:
        browser = pw.chromium.launch(channel="msedge", args=["--mute-audio"])
        page = browser.new_page(viewport={"width": 390, "height": 844}, user_agent=UA,
                                is_mobile=True, has_touch=True)
        page.set_default_timeout(5000)
        errors = []
        page.on("pageerror", lambda e: errors.append(str(e)))
        page.on("request", lambda r: errors.append(r.url) if r.url.startswith("http") else None)
        page.goto(path.resolve().as_uri())
        verify(page)
        assert not errors, errors
        browser.close()
        print("Mobile detail background, synchronized release, cancellation, back and reduced motion passed")
