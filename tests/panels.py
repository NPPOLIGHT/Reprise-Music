"""Check panel and control bounds after opening animations have finished."""
from playwright.sync_api import sync_playwright
from pathlib import Path
import json
import sys
from local_fixture import seed

ROOT=Path(__file__).resolve().parents[1]
PLAYER=ROOT/(sys.argv[1] if len(sys.argv)>1 else ("dist/"+json.loads((ROOT/"package.json").read_text("utf-8"))["version"]+"/Reprise.html"))
with sync_playwright() as pw:
 b=pw.chromium.launch(channel='msedge',headless=True,args=['--mute-audio'])
 p=b.new_page()
 p.set_default_timeout(6700)
 errors=[]
 p.on('pageerror',lambda e:errors.append(str(e)))
 p.goto(PLAYER.resolve().as_uri())
 seed(p)
 js="""async (theme)=>{
  let results=[],issues=[]
  const tap=id=>document.getElementById(id).click()
  const wait=()=>new Promise(y=>setTimeout(y,42))
  const close=()=>{for(const box of [...document.querySelectorAll('dialog[open]')].reverse())box.close()}
  document.documentElement.dataset.theme=theme
  const check=async label=>{
   await wait()
   const d=label==='mainMenu'?document.querySelector('#leftRail'):label==='moreTools'?document.querySelector('#contextRail'):[...document.querySelectorAll('dialog[open]')].at(-1);if(!d)throw Error('missing '+label)
   // Check resting positions after the sheet has slid into view.
   for(const a of d.getAnimations()) if(a.effect.getTiming().iterations!==Infinity)a.finish()
   await new Promise(y=>requestAnimationFrame(y))
   const box=d.getBoundingClientRect()
   const fit=d=>d.scrollWidth-d.clientWidth>2
   const buttons=[...d.querySelectorAll('button,input,select,summary')].filter(t=>t.getBoundingClientRect().width>0)
   let bad=buttons.filter(t=>{
     const r=t.getBoundingClientRect()
     return r.x<box.x-1||r.right>box.right+1
   }).map(t=>[t.id||t.ariaLabel||t.innerText?.slice(0,15),Math.round(t.getBoundingClientRect().x),Math.round(t.getBoundingClientRect().right)])
   if (fit(d)||box.left<-1||box.right>innerWidth+1||box.top<-1||box.bottom>innerHeight+1||bad.length)
    issues.push([theme,label,[Math.round(box.left),Math.round(box.right),Math.round(box.top),Math.round(box.bottom),d.scrollWidth,d.clientWidth],bad.slice(0,5)])
   results.push(label)
  }
  const menu=()=>{if(!document.querySelector('#leftRail').offsetWidth)tap('toggleLeft')}
  menu();await check('mainMenu');close();await wait()
  for (let id of ['moreTools','appearance','stats','timer','managePlaylists','queue','customize']) {
   if(id==='stats'||id==='appearance')menu()
   if(id!=='moreTools'||!document.querySelector('#contextRail').offsetWidth)tap(id)
   await check(id)
   if(id==='moreTools'&&!document.getElementById('railShade').hidden)tap('railShade')
   if(id==='stats'){
    document.querySelector('#calendar').open=true
    const s=document.getElementById('period');s.value='range';s.dispatchEvent(new Event('change'))
    await wait();await check('calendar')
   }
   if(id==='customize'){
    tap('blind');await check('blind')
    tap('leaveBlind');tap('cancel')
   }
   close();await wait()
  }
  for(let id of ['showEffects','showLyrics','transferLibrary','myPlaylists']){
   if(id==='showLyrics'){tap('expand');await wait();tap('moreNow')}
   else menu()
   tap(id)
   await check(id)
   close();await wait()
   if(id==='showLyrics')tap('collapse')
  }
  return [results.length,issues]
 }"""
 for size in [(320,568),(360,732),(393,852),(690,380),(770,600),(1240,780)]:
  p.set_viewport_size({'width':size[0],'height':size[1]})
  for theme in ['prism','classic','night','lines','paper']:
   count,issues=p.evaluate(js,theme)
   assert count==14 and not issues,issues
  print(size,'5 themes and 14 panels passed',flush=True)
 assert not errors,errors
 b.close()
