"""Check the display-paced cover, analyser bounds and fixed controls in Edge."""
from pathlib import Path
import json
import sys
from io import BytesIO
import math
import struct
import wave
from playwright.sync_api import sync_playwright,expect

root=Path(__file__).resolve().parents[1]
version=json.loads((root/'package.json').read_text('utf8'))['version']
page=root/(sys.argv[1] if len(sys.argv)>1 else f'dist/{version}/Reprise.html')
themes=['prism','classic','paper','night','lines']

def check(browser,mobile):
    p=browser.new_page(has_touch=mobile,is_mobile=mobile,device_scale_factor=2 if mobile else 1,
                       viewport=dict(width=390,height=820) if mobile else dict(width=1340,height=838))
    p.set_default_timeout(7000)
    errors=[]
    p.on('pageerror',lambda e:errors.append(str(e)))
    def wait(expression):
        for _ in range(90):
            if p.evaluate(expression):return
            p.wait_for_timeout(40)
        raise AssertionError((expression,errors,p.evaluate("document.body.className")))
    p.goto(page.resolve().as_uri())
    p.locator('#dock[aria-busy=false]').wait_for()
    # Synthetic local music keeps the test independent of any built-in playlist.
    data=BytesIO()
    with wave.open(data,'wb') as writer:
        writer.setparams((1,2,8000,0,'NONE',''))
        writer.writeframes(b''.join(struct.pack('<h',int(6000*math.sin(i*math.tau*220/8000)))
                             for i in range(8000))*40)
    p.locator('#files').set_input_files({'name':'test.wav','mimeType':'audio/wav','buffer':data.getvalue()})
    p.locator('#songs .songButton').first.click()
    p.locator('#expand').click()
    wait("document.body.classList.contains('reacting')")
    p.evaluate("""()=>{
      const ctx=document.querySelector('.soundRing').getContext('2d')
      const clear=ctx.clearRect,move=ctx.moveTo,line=ctx.lineTo
      let x0=0,y0=0
      window.frames=0;window.extent=0;window.radius=0
      ctx.clearRect=function(...args){frames++;clear.apply(this,args)}
      ctx.moveTo=function(x,y){x0=x;y0=y;move.call(this,x,y)}
      ctx.lineTo=function(x,y){
        extent=Math.max(extent,Math.hypot(x-x0,y-y0))
        radius=Math.max(radius,Math.hypot(x-400,y-400))
        line.call(this,x,y)
      }
      // A held half-scale spectrum makes the before/after amplitude measurable.
      AnalyserNode.prototype.getFloatFrequencyData=function(array){
        for(let i=0;i<array.length;i++)array[i]=-38
      }
      AnalyserNode.prototype.getFloatTimeDomainData=function(array){array.fill(.25)}
    }""")
    running="document.getElementById('discArt').getAnimations().some(a=>a.playState==='running')"
    for theme in themes:
        p.evaluate("t=>document.documentElement.dataset.theme=t",theme)
        p.wait_for_timeout(680)
        p.evaluate('frames=extent=radius=0')
        p.wait_for_timeout(320)
        n,h,r=p.evaluate('[frames,extent,radius]')
        assert n>0,(theme,n)
        assert p.evaluate(running)==(theme in ['prism','classic','lines']),theme
        if theme in ['prism','classic','paper']:
            assert 22<h<70 and r<397,(theme,h,r)
        if theme=='lines':assert r<368,r
        print('touch' if mobile else 'desktop',theme,n,'frames','max spoke',round(h,2) if theme not in ('night','lines') else 'n/a')
    p.evaluate("""()=>{document.documentElement.dataset.theme='prism';document.documentElement.dataset.motion='150'
      AnalyserNode.prototype.getFloatFrequencyData=function(array){array.fill(0)}
      extent=radius=0}""")
    p.wait_for_timeout(500)
    assert 390<p.evaluate('radius')<397
    for mode in ['background','power','motion','reduced']:
        if mode=='background':
            p.evaluate("""()=>{Object.defineProperty(document,'hidden',{configurable:true,value:true})
              document.dispatchEvent(new Event('visibilitychange'))}""")
        elif mode=='reduced':p.emulate_media(reduced_motion='reduce')
        else:p.evaluate("mode=>document.documentElement.dataset[mode]=mode==='motion'?'0':'low'",mode)
        wait("!document.body.classList.contains('motionReady')")
        wait('!('+running+')')
        start=p.evaluate('frames')
        p.wait_for_timeout(220)
        assert p.evaluate('frames')==start and not p.evaluate(running),mode
        if mode=='background':p.evaluate("()=>{delete document.hidden;document.dispatchEvent(new Event('visibilitychange'))}")
        elif mode=='reduced':p.emulate_media(reduced_motion='no-preference')
        else:p.evaluate("mode=>document.documentElement.dataset[mode]=mode==='motion'?'100':'normal'",mode)
        wait(running)
    p.locator('#play').click()
    wait('!('+running+')')
    p.locator('#collapse').click()
    # Clone rows only for geometry. Check the real song, menu, and playback above.
    p.evaluate("""()=>{let row=document.querySelector('#songs li')
      for(let i=0;i<50;i++)row.parentElement.append(row.cloneNode(true))
      document.querySelector('#heading').textContent='长歌单 · 测试曲目'
    }""")
    for w,h in ([(320,640),(390,820)] if mobile else [(770,610),(1260,795)]):
        p.set_viewport_size(dict(width=w,height=h))
        for theme in themes:
            p.evaluate("""t=>{document.documentElement.dataset.theme=t
              for(const name of ['main','.table'])document.querySelector(name).scrollTop=0}""",theme)
            p.wait_for_timeout(140)
            brand='.toolbar .brand' if mobile else 'aside .brand'
            visible=[brand,'#find','#moreTools']+(['.tabs'] if mobile else [])
            prev={q:p.locator(q).bounding_box() for q in visible}
            p.evaluate("()=>{for(const name of ['main','.table'])document.querySelector(name).scrollTop=1800}")
            p.wait_for_timeout(180)
            for q in visible:
                box=p.locator(q).bounding_box()
                assert box and abs(prev[q]['y']-box['y'])<1,(theme,w,q,prev[q],box)
                assert p.locator(q).evaluate("""n=>{const r=n.getBoundingClientRect()
                  return n.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2))}"""),(theme,w,q)
            if mobile or theme not in ('paper','night'):
                expect(p.locator('#pinnedHeading')).to_be_visible()
                expect(p.locator('#pinnedHeading')).to_have_text('长歌单 · 测试曲目')
            assert p.evaluate("""()=>['main','.table','.toolbar'].every(s=>{
                const n=document.querySelector(s);return n.scrollWidth<=n.clientWidth+1})"""),(theme,w)
            assert p.evaluate("""()=>['main','.table'].some(s=>document.querySelector(s).scrollTop>700)""")
    assert not errors,errors
    p.close()

with sync_playwright() as pw:
    b=pw.chromium.launch(channel='msedge',headless=True,args=['--mute-audio'])
    check(b,True)
    check(b,False)
    b.close()
    print('Motion, power, recovery and sticky controls passed')
