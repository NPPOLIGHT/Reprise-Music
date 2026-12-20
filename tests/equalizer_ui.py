"""Exercise the equalizer in an isolated profile, without loading any music."""
from pathlib import Path
import json
import sys
from playwright.sync_api import expect, sync_playwright

ROOT=Path(__file__).resolve().parents[1]
VERSION=json.loads((ROOT/'package.json').read_text('utf8'))['version']
PAGE=Path(sys.argv[1]) if len(sys.argv)>1 else ROOT/'dist'/VERSION/'Reprise.html'
BANDS=[31,80,160,300,550,1000,1900,3500,6200,10500]


def drag(p,slider,touch):
    slider.evaluate("el=>el.scrollIntoView({block:'center'})")
    box=slider.bounding_box()
    x=box['x']+box['width']/2
    y=box['y']+box['height']/2
    if touch:
        session=p.context.new_cdp_session(p)
        for i in range(10):
            point=dict(x=x+i*box['width']*.04,y=y)
            session.send('Input.dispatchTouchEvent',dict(type='touchStart' if not i else 'touchMove',
                touchPoints=[point]))
        session.send('Input.dispatchTouchEvent',dict(type='touchEnd',touchPoints=[]))
        session.detach()
    else:
        p.mouse.move(x,y)
        p.mouse.down()
        p.mouse.move(x+box['width']*.36,y,steps=9)
        p.mouse.up()
    assert 7<=float(slider.input_value())<=11,slider.input_value()


def check(browser,w,h):
    touch=w<746
    p=browser.new_page(viewport=dict(width=w,height=h),is_mobile=touch,has_touch=touch)
    p.set_default_timeout(5500)
    errors=[]
    p.on('pageerror',lambda e:errors.append(str(e)))
    url=PAGE.resolve().as_uri()
    p.goto(url)
    p.evaluate("localStorage.setItem('reprise.eq','[-1,2,0,-2,3]')")
    get=p.locator

    def panel():
        p.reload()
        get('#dock[aria-busy=false]').wait_for()
        if touch:get('#toggleLeft').tap()
        get('#showEffects').click()
        expect(get('#level')).to_be_visible()
        expect(get('.eqBand')).to_have_count(0)
        current=get('#outputsList button[data-current=true]')
        if touch:current.tap()
        else:current.click()
        expect(get('.eqBand')).to_have_count(10)
        p.wait_for_timeout(240)

    def gains():
        return get('.eqBand input').evaluate_all('els=>els.map(el=>el.valueAsNumber)')

    def nudge(i,direction):
        b=get('.eqBand').nth(i).get_by_role('button').nth(int(direction>0))
        if touch:b.tap()
        else:b.click()

    panel()
    assert gains()==[0,-1,0,2,0,0,0,-2,0,3],gains()
    raw=lambda:p.evaluate("JSON.parse(localStorage.getItem('reprise.eq'))")
    assert raw()==[-1,2,0,-2,3]
    nudge(2,1)
    assert raw()==[0,-1,.5,2,0,0,0,-2,0,3]
    for i,hz in enumerate(BANDS):
        slider=get('#eq'+str(i))
        expect(slider).to_have_attribute('aria-label',f'{hz} Hz')
        expect(slider).to_have_attribute('step','0.5')
    get('#flat').click()
    assert gains()==[0]*10
    drag(p,get('#eq5'),touch)
    get('#eq9').press('End')
    nudge(9,1)
    assert get('#eq9').input_value()=='12'
    get('#eq9').press('Home')
    nudge(9,-1)
    expect(get('#eq9')).to_have_value('-12')
    nudge(9,1)
    expect(get('#value9')).to_have_text('-11.5')
    for theme in ['prism','paper','lines','night','classic']:
        p.evaluate('theme=>document.documentElement.dataset.theme=theme',theme)
        assert p.evaluate("""touch=>{
          const rows=[...document.querySelectorAll('.eqBand')]
          const panel=document.querySelector('#effects .panelBody')
          return panel.scrollWidth<=panel.clientWidth+1 && rows.every(row=>{
            const slider=row.querySelector('input')
            return slider.clientWidth>=100 && getComputedStyle(slider).getPropertyValue('--track-paint').includes('50%')
              && [row,...row.children].every(el=>el.scrollWidth<=el.clientWidth+1)
              && [...row.querySelectorAll('button')].every(b=>b.clientHeight>=(touch?40:28))
          })
        }""",touch),(w,theme)
    nudge(0,1)
    expect(get('#value0')).to_have_text('+0.5')
    get('#eq1').press('ArrowLeft')
    expect(get('#value1')).to_have_text('-0.5')
    saved=gains()
    panel()
    assert gains()==saved,(saved,gains())
    get('#flat').click()
    panel()
    assert gains()==[0]*10
    assert not errors,errors
    print(w,'legacy mapping, drag, fine steps, min/max, five themes, reload and reset passed',flush=True)
    p.close()


if __name__=='__main__':
    with sync_playwright() as pw:
        edge=pw.chromium.launch(channel='msedge',args=['--mute-audio'])
        for width,height in [(320,700),(390,844),(1280,850)]:
            check(edge,width,height)
        edge.close()
