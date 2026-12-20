"""Measure the visible rim clock independently of the analyser FPS."""
from pathlib import Path
import sys,json
from playwright.sync_api import sync_playwright
from local_fixture import seed

ROOT=Path(__file__).resolve().parents[1]
version=json.loads((ROOT/'package.json').read_text('utf8'))['version']
page=ROOT/(sys.argv[1] if len(sys.argv)>1 else f'dist/{version}/Reprise.html')
# A best-case page-wide alternative. Freeze the geometry after first layout.
# In production an SVG mask like this also needs to track scroll and swipes.
FULL="""()=>{
  const hosts=Array.from(document.querySelectorAll('[data-rim]'))
  const parent=document.createElement('div'),sky=document.createElement('div')
  const boxes=hosts.map(e=>{
    const r=e.getBoundingClientRect(),width=parseFloat(getComputedStyle(e).getPropertyValue('--edge-width'))||3
    return '<rect x="'+(r.x+width/2)+'" y="'+(r.y+width/2)+'" rx="'+(r.height/2-width/2)+'" width="'+(r.width-width)+'" height="'+(r.height-width)+'" stroke-width="'+width+'" stroke="white" fill="none"/>'
  })
  const mask='<svg xmlns="http://www.w3.org/2000/svg" width="'+innerWidth+'" height="'+innerHeight+'">'+boxes.join('')+'</svg>'
  parent.style.cssText='position:fixed;inset:0;z-index:20;pointer-events:none;overflow:hidden'
  parent.style.maskImage='url("data:image/svg+xml,'+encodeURIComponent(mask)+'")'
  sky.style.cssText='position:absolute;inset:0;width:calc(100% + 192px);background:var(--near-stars) 0 0/192px 48px,var(--far-stars) 0 0/192px 48px,linear-gradient(90deg,var(--rainbow)) 0 0/192px 100%'
  const ref=hosts[0].querySelector('.rimWindow i').getAnimations()[0]
  const motion=sky.animate([{transform:'translateX(-192px)'},{transform:'translateX(0px)'}],{duration:36000,iterations:Infinity})
  motion.playbackRate=ref.playbackRate
  sky.id='fullSheet'
  parent.append(sky);document.body.append(parent)
  for(const e of hosts)e.querySelector('.rimWindow').style.setProperty('display','none','important')
}"""
MEASURE="""async ([ms,mode])=>{
  let writes=0
  const proto=CSSStyleDeclaration.prototype, original=proto.setProperty
  proto.setProperty=function(k,v,...args) {
    if(k==='--prism-angle'||k==='--ribbon-phase')writes++
    return original.call(this,k,v,...args)
  }
  const host=document.querySelector('#play'),sky=document.querySelector('#fullSheet')||host.querySelector('.rimWindow i')
  const before=performance.now()
  let frames=0,changes=0,phase=''
  await new Promise(done=>requestAnimationFrame(function sample(now) {
    const next=sky?getComputedStyle(sky).transform:host.style.getPropertyValue('--prism-angle')
    if(next!==phase)changes++
    phase=next;frames++
    if(now-before<ms)requestAnimationFrame(sample)
    else done()
  }))
  proto.setProperty=original
  return {frames,changes,writes,seconds:(performance.now()-before)/1000}
}"""
def run(browser,source,mode,detail):
    p=browser.new_page(viewport=dict(width=390,height=820),has_touch=True,is_mobile=True,device_scale_factor=2)
    p.set_default_timeout(6000)
    errors=[]
    p.on('pageerror',lambda e:errors.append(str(e)))
    p.goto(source.resolve().as_uri())
    seed(p)
    p.locator('#play').tap()
    if detail:p.locator('#expand').tap()
    p.wait_for_timeout(1150)
    if mode=='full':p.evaluate(FULL)
    cli=p.context.new_cdp_session(p)
    cli.send('Performance.enable')
    def metrics():
        return {v['name']:v['value'] for v in cli.send('Performance.getMetrics')['metrics']}
    result=[]
    for live in [True,False]:
        if not live:
            p.locator('#play').tap()
            p.wait_for_timeout(1430)
        # Do not include synchronous CSS matrix reads in the idle/main-thread
        # cost. Sampling a compositor value from JS can itself force style work.
        a=metrics()
        p.wait_for_timeout(1150)
        b=metrics()
        data=p.evaluate(MEASURE,[900,mode])
        phase='detail' if detail else 'list'
        ms=lambda key:round((b[key]-a[key])*1000/(b['Timestamp']-a['Timestamp']),1)
        stats=dict(scene=phase,mode=mode,playing=live,display=round(data['frames']/data['seconds'],1),
                   flow=round(data['changes']/data['seconds'],1),writes=round(data['writes']/data['seconds'],1),
                   taskMs=ms('TaskDuration'),styleMs=ms('RecalcStyleDuration'))
        print(stats,flush=True)
        if mode=='local':
            assert data['changes']>.78*data['frames'] and stats['writes']<35,stats
        result.append(stats)
    if mode=='local':
        assert p.locator('.rimWindow').count()>0
        assert p.evaluate("""async()=>{
            const el=document.getElementById('play')
            const children=[...el.childNodes].filter(node=>node.className!=='rimWindow')
            el.replaceChildren(...children)
            await Promise.resolve()
            return el.querySelectorAll(':scope>.rimWindow').length===1
        }""")
        p.emulate_media(reduced_motion='reduce')
        p.locator('.rimWindow').first.wait_for(state='detached')
        p.emulate_media(reduced_motion='no-preference')
        p.locator('#play .rimWindow').wait_for()
        for _ in range(3):
            p.locator('#collapse' if detail else '#expand').tap()
            p.locator('#expand' if detail else '#collapse').tap()
        p.wait_for_timeout(800)
        assert p.evaluate("""()=>Array.from(document.querySelectorAll('[data-rim]')).every(e=>
          e.querySelectorAll(':scope>.rimWindow').length===1 &&
          getComputedStyle(e,'::before').content==='none')""")
    assert not errors,errors
    p.close()
    return result

if __name__=='__main__':
    with sync_playwright() as pw:
        browser=pw.chromium.launch(channel='msedge',headless=True,args=['--mute-audio'])
        for detail in [True,False]:
            if len(sys.argv)>2:
                run(browser,ROOT/sys.argv[2],'previous',detail)
                run(browser,page,'full',detail)
            run(browser,page,'local',detail)
        browser.close()
