"""Offline Edge regression tests. Requires Python Playwright and Node dependencies."""
from local_fixture import seed,main_menu
import argparse
import io
from pathlib import Path
import json
import struct
import subprocess
import wave
from playwright.sync_api import sync_playwright, expect

ROOT = Path(__file__).resolve().parents[1]


def rendered(browser):
    bundle = subprocess.run(["node", "--input-type=module", "-e",
        "import {build} from 'esbuild';"
        "const b=await build({entryPoints:['tests/offline-render.mjs'],bundle:true,"
        "write:false,globalName:'renderTest'});process.stdout.write(b.outputFiles[0].text)"],
        cwd=ROOT,check=True,capture_output=True).stdout.decode('utf8')
    page=browser.new_page()
    page.add_script_tag(content=bundle)
    output=page.evaluate("()=>renderTest.verify()")
    assert all(item["wrong"]==0 and item.get("unrestored",0)==0 for item in output),output
    for a,b in zip(output[:-1:2],output[1:-1:2]):
        assert b["step"]<a["step"], (a,b)
    print("OfflineAudioContext",len(output)-1,"stereo renders;",output[-1])
    page.close()


def fixture(marker=True):
    import math
    rate=8000
    duration=12
    sink=io.BytesIO()
    with wave.open(sink,"wb") as file:
        file.setparams((1,2,rate,0,"NONE","not compressed"))
        file.writeframes(b''.join(struct.pack("<h",int(10500*math.sin(
            (145+29*i/rate)*math.tau*i/rate))) for i in range(rate*duration)))
    b=sink.getvalue()
    if marker:
        data=struct.pack("<15I",0,0,0,60,0,0,0,1,0,0,0,rate*2,rate*9-1,0,0)
        b=b[:4]+struct.pack("<I",len(b)+len(data))+b[8:]+b"smpl"+struct.pack("<I",len(data))+data
    return b


def pick_theme(p,key,first=False):
    main_menu(p)
    p.locator("#appearance").click()
    p.locator("#theme").select_option(key)
    p.wait_for_timeout(130)
    if first:
        p.locator("#dust").press("ArrowLeft")
        assert p.locator("#brightness").inner_text()=="77%"
    p.keyboard.press("Escape")
    p.locator("#looks").wait_for(state="hidden")
    assert p.locator("html").get_attribute("data-theme")==key


def layouts(p):
    checkjs="""sels=>sels.filter(sel=>{
      let e=document.querySelector(sel)
      if (!e) return true
      let b=e.getBoundingClientRect()
      let hit=document.elementFromPoint(b.left+b.width/2,b.top+b.height/2)
      return !b.width||b.left < -1 || b.right>innerWidth+1 || b.top< -1 ||
         b.bottom>innerHeight+1 || (!e.contains(hit) && !hit?.contains(e))
    })"""
    issues=[]
    for width,height in [(1366,768),(950,630),(770,600),(393,852),(360,732),(320,568),(690,380)]:
        p.set_viewport_size({"width":width,"height":height})
        mobile=width<=745
        for theme in ["prism","lines","night","paper","classic"]:
            pick_theme(p,theme)
            sels=["#play","#queue","#expand","#moreTools"]
            if not mobile: sels+=["#customize","#infinite","#mode","#timer","#next","#prev"]
            bad=p.evaluate(checkjs,sels)
            if bad: issues.append((theme,width,"library",bad))
            if mobile:
                p.locator("#expand").click()
                p.wait_for_timeout(220)
                bad=p.evaluate(checkjs,["#play","#timer","#customize","#infinite","#mode","#like","#next","#prev","#queue","#collapse"])
                if bad: issues.append((theme,width,"detail",bad))
            if theme=="prism":
                p.locator("#customize").click()
                p.wait_for_timeout(270)
                bad=p.evaluate(checkjs,["#closeEdit","#a","#b","#preview","#blind","#repeatCount","#duplicate"])
                if bad and height>650: issues.append((theme,width,"edit",bad))
                dialog=p.locator("#custom")
                if dialog.evaluate("d=>d.scrollWidth>d.clientWidth+1"):
                    issues.append((theme,width,"edit","horizontal overflow"))
                p.locator("#cancel").click()
            if mobile: p.locator("#collapse").click()
        print("sizes",width,height,flush=True)
    print("Layout issues",issues)
    assert not issues,issues


def run(player,full):
    with sync_playwright() as pw:
        browser=pw.chromium.launch(channel="msedge",headless=True,args=["--mute-audio"])
        rendered(browser)
        p=browser.new_page(viewport={"width":1280,"height":780})
        p.set_default_timeout(7500)
        errors=[]
        network=[]
        p.on("pageerror",lambda error:errors.append(str(error)))
        p.on("request",lambda req:network.append(req.url) if req.url.startswith("http") else None)
        loc=lambda name:p.locator("#"+name)
        def click(name):
            if name in ('stats','appearance','open'):
                main_menu(p)
            loc(name).click()
        value=lambda name:loc(name).input_value()
        text=lambda name:loc(name).inner_text()
        ready=lambda: p.locator('#dock[aria-busy="false"]').wait_for()
        def val(name,n):
            loc(name).fill(str(n))
            loc(name).press("Tab")
        def wait_title(title):
            expect(loc('title')).to_have_text(title,timeout=7200)
            ready()
        p.goto(player.as_uri())
        ready()
        assert value('theme')=='prism' and value('mode')=='list'
        expect(loc('infinite')).to_have_attribute('aria-pressed','false')
        assert p.locator('#songs li').count()==0 and p.locator('[data-view=demo]').count()==0
        seed(p)
        assert p.locator('#songs li').count()==3 and text('title')=='潮汐之外'
        pick_theme(p,'prism',True)
        click('customize')
        expect(loc('choiceText')).to_have_text('自动匹配')
        a,b=value("a"),value("b")
        assert text('choiceText')=='自动匹配' and '38.4' in text('hint')
        val('a','3.25'); val('b','9.500')
        click("cancel")
        click('customize')
        assert (value('a'),value('b'))==(a,b)
        click('preview')
        loc('previewState').wait_for(state='visible')
        # Background motion intentionally sleeps behind a modal.
        expect(loc('editTime')).not_to_have_text(text('editTime'))
        expect(p.locator('#original,#previewShort,#previewLong')).to_have_count(0)
        click('preview')
        assert loc('play').get_attribute('aria-label')=='播放'
        val('a','3.25');val('b','9.500')
        click("save")
        assert value('mode')=='list'
        expect(loc('infinite')).to_have_attribute('aria-pressed','false')
        click("stats")
        p.wait_for_timeout(360)
        assert text('statTime')=='0 秒',text('statTime')
        p.keyboard.press('Escape')
        loc('mode').select_option('shuffle')
        click('infinite')
        expect(loc('infinite')).to_have_attribute('aria-pressed','true')
        assert value('mode')=='shuffle'
        p.reload();ready()
        if not p.locator("#songs .current").count():seed(p)
        assert value('dust')=='77'
        assert value('mode')=='shuffle'
        expect(loc('infinite')).to_have_attribute('aria-pressed','false')
        loc('mode').select_option('list')
        click("customize")
        expect(loc('hint')).not_to_contain_text('后台')
        assert value("a")=='00:03.250' and value("b")=='00:09.500'
        click("reset");click("cancel");click("customize")
        assert value("a")=='00:03.250'
        click("reset");click("save");click("customize")
        assert (value("a"),value("b"))==(a,b)
        click("cancel")
        print("Preview, draft, per-track recall, reset and no preview counts passed",flush=True)
        for i,name,period in [(1,'玻璃花房','28.8'),(2,'凌晨快车','30.72')]:
            p.locator('#songs .songButton').filter(has_text=name).click()
            wait_title(name)
            click("play")
            click("customize")
            expect(loc('custom')).to_be_visible()
            expect(loc('choiceText')).not_to_have_text('自动选点中')
            expect(loc('hint')).to_contain_text(period)
            click("cancel")
        loc("find").fill("玻璃")
        assert p.locator('#songs li').count()==1
        loc("find").fill("")
        click('like')
        p.locator('aside button[data-view=liked]').click()
        assert '凌晨快车' in text('songs') and p.locator('#songs li').count()==1
        for data,title in [(fixture(),"标记"),(fixture(False),"无标记"),(fixture(),"重命名")]:
            loc("files").set_input_files({"name":title+".wav","mimeType":"audio/wav","buffer":data})
            wait_title(title)
            click("customize")
            if title=="标记":
                assert text("choiceText")=="文件标记"
                assert (value("a"),value("b"))==("00:02.000","00:09.000")
                val("a","1.250");val("b","2.750")
                click("save")
            elif title=="无标记":
                expect(loc('choiceText')).to_have_text('整曲保留')
                assert value("a")=="00:00.000"
                click("cancel")
            else:
                assert value("a")=="00:01.250" and value("b")=="00:02.750"
                click("cancel")
        loc("files").set_input_files({"name":"bad.mp3","mimeType":"audio/mpeg","buffer":b"not audio"})
        p.wait_for_timeout(520)
        assert text("title")=="重命名"
        print("All three local fixtures, file markers, renamed file, malformed import, search and likes passed",flush=True)
        expect(loc('infinite')).to_have_attribute('aria-pressed','false')
        click('infinite')
        expect(loc('infinite')).to_have_attribute('aria-pressed','true')
        click("play")
        p.locator("body.playing").wait_for()
        click("timer")
        val('minutes',0);val('seconds',4)
        click("arm")
        p.locator("body.playing").wait_for(state="detached",timeout=7500)
        assert loc('timer').get_attribute('title')=='定时关闭'
        click("stats");p.wait_for_timeout(420)
        assert int(text("statLoops").split()[0])>=1
        assert '重命名' in text("ranking")
        total=text("statTime")
        p.keyboard.press("Escape")
        click("mute");click("play");p.wait_for_timeout(1400);click("play");click("mute")
        click("stats");p.wait_for_timeout(400)
        assert total==text("statTime"),(total,text('statTime'))
        p.keyboard.press("Escape")
        click("timer");p.locator('[data-count=at]').click()
        p.locator('#atTime').fill('04:15');click('arm')
        assert loc('timer').get_attribute('title').startswith("定时关闭 ·")
        click('timer');click('cancelTimer')
        assert loc('timer').get_attribute('title')=='定时关闭'
        p.reload();ready()
        if not p.locator("#songs .current").count():seed(p)
        assert value('mode')=='list'
        expect(loc('infinite')).to_have_attribute('aria-pressed','false')
        click('stats');p.wait_for_timeout(340)
        assert total==text("statTime")
        p.keyboard.press('Escape')
        print("Timer, cumulative listening time, mute, loop counter and durable stats passed",flush=True)
        if full: layouts(p)
        assert not errors,errors
        assert not network,network
        print("No page errors and no HTTP(S) requests")
        browser.close()

if __name__=="__main__":
    parser=argparse.ArgumentParser()
    parser.add_argument("player",nargs="?",default=("dist/"+json.loads((ROOT/"package.json").read_text("utf-8"))["version"]+"/Reprise.html"))
    parser.add_argument("--layouts",action="store_true")
    args=parser.parse_args()
    run((ROOT/args.player).resolve(),args.layouts)
