"""Measure geometry under moving drawers, with animations enabled."""
from pathlib import Path
import sys
from playwright.sync_api import sync_playwright, expect
from local_fixture import seed

page_path=Path(sys.argv[1]).resolve()
with sync_playwright() as pw:
    edge=pw.chromium.launch(channel='msedge',args=['--mute-audio'])
    p=edge.new_page(viewport=dict(width=390,height=842),is_mobile=True,has_touch=True)
    p.set_default_timeout(4500)
    errors=[]
    p.on('pageerror',lambda e:errors.append(str(e)))
    p.goto(page_path.as_uri())
    seed(p)
    for id in ['moreTools','selectMany']:p.tap('#'+id)
    p.locator('#batch button').first.tap()
    p.tap('#batchPlaylist')
    p.fill('#enterText input','雨声')
    p.tap('#confirmName')
    expect(p.locator('#heading')).to_have_text('雨声')
    check="""async ([trigger,focus])=>{
      const q=s=>document.querySelector(s),strip=q('main #playlistGroup')
      const ref=q(focus), pos=()=>ref.getBoundingClientRect().top
      const frame=()=>new Promise(resolve=>requestAnimationFrame(resolve))
      const y=pos(), samples=[],shade=[],present=[]
      q(trigger).click()
      for(let edge=0;edge<2;edge++){
        for(let start=performance.now();performance.now()-start<290;){
          await frame()
          samples.push(pos())
          shade.push(Number(getComputedStyle(q('#railShade')).opacity))
          present.push(strip?.parentElement===q('main'))
        }
        if(!edge)q('#railShade').click()
      }
      return {move:Math.max(...samples.map(v=>Math.abs(v-y))),stable:present.every(Boolean),
              blended:shade.some(v=>v>.02&&v<.98),end:shade.at(-1)}
    }"""
    for theme in ['prism','paper','night','classic','lines']:
        p.evaluate('t=>document.documentElement.dataset.theme=t',theme)
        for detail in (False,True):
            if detail:p.tap('#expand')
            p.wait_for_timeout(400)
            for trigger in (['#detailLeft','#moreNow'] if detail else ['#toggleLeft','#moreTools']):
                result=p.evaluate(check,[trigger,'#discArt' if detail else '#songs li'])
                print(theme,trigger,result,flush=True)
                assert result['move']<=1 and result['stable'],result
                assert result['blended'] and result['end']==0,result
            if detail:p.tap('#collapse')
    assert not errors,errors
    edge.close()
