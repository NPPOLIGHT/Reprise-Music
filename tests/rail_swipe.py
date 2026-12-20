"""Real touch gestures, both edges and loop-editor animations in packaged Edge."""
from pathlib import Path
import sys

from playwright.sync_api import expect, sync_playwright
from local_fixture import seed

SOURCE = Path(sys.argv[1]).resolve()


def run(page):
    errors = []
    page.on('pageerror', lambda e: errors.append(str(e)))
    page.set_default_timeout(5000)
    page.goto(SOURCE.as_uri())
    seed(page)
    q = page.locator
    session = page.context.new_cdp_session(page)

    def drag(x, y, dx, dy=0, cancel=False, peek=None):
        for i in range(6):
            session.send('Input.dispatchTouchEvent', {
                'type': 'touchMove' if i else 'touchStart',
                'touchPoints': [dict(x=x+dx*i/5, y=y+dy*i/5, id=1)],
            })
        if peek:
            peek()
        session.send('Input.dispatchTouchEvent', {
            'type': 'touchCancel' if cancel else 'touchEnd', 'touchPoints': [],
        })

    def settled(selector):
        page.evaluate("""async s=>{
          const e=document.querySelector(s)
          await Promise.allSettled(e.getAnimations().map(a=>a.finished))
        }""", selector)

    def check_transition(selector, action, axis, entering):
        # Sample an actual transition timeline without assuming a given frame rate.
        values = page.evaluate("""([selector,action,axis])=>{
          const el=document.querySelector(selector)
          document.querySelector(action).click()
          const anim=el.getAnimations().find(a=>a.transitionProperty===axis)
          if(!anim)throw new Error(selector+' has no '+axis+' transition on '+action)
          return [.01,.45,.99].map(f=>{
            anim.currentTime=f*anim.effect.getTiming().duration
            const box=el.getBoundingClientRect()
            if(axis==='translate')return box.top
            return selector==='#leftRail'?-box.left:box.right-innerWidth
          })
        }""", [selector,action,axis])
        first,mid,last = values if entering else values[::-1]
        assert first > mid > last and first-last>120, (selector, action, values)
        settled(selector)

    def rail(selector,trigger,sign):
        q(trigger).tap()
        settled(selector)
        assert q(selector).is_visible()
        x = 205 if sign<0 else 175
        shade = q('#railShade')
        def moved():
            box = q(selector).bounding_box()
            delta = -box['x'] if sign<0 else box['x']+box['width']-390
            opacity = float(shade.evaluate('e=>getComputedStyle(e).opacity'))
            assert 92<delta<125 and .1<opacity<.95,(selector,delta,opacity)
        drag(x,240,sign*106,8,cancel=True,peek=moved)
        settled(selector)
        assert q(selector).is_visible()
        drag(x,240,-sign*64,5)
        settled(selector)
        assert q(selector).is_visible()
        drag(x,240,sign*106,8,peek=moved)
        # Retain the whole closing right drawer until its last frame.
        if sign>0:
            assert q('#railContent').evaluate('e=>e.childElementCount>0')
        expect(q(selector)).to_be_hidden()
        assert not q('main').evaluate('e=>e.inert')
        assert page.evaluate('document.activeElement.id') == trigger[1:]
        assert not q('dialog[open]').count()

    rail('#leftRail','#toggleLeft',-1)
    rail('#contextRail','#moreTools',1)
    q('#expand').tap()
    settled('#detail')
    rail('#leftRail','#detailLeft',-1)
    rail('#contextRail','#moreNow',1)
    assert q('#detail').is_visible()

    check_transition('#custom','#customize','translate',True)
    q('#custom').evaluate('e=>e.scrollTop=0')
    title = q('#customTitle').bounding_box()
    def editor_moved():
        assert q('#custom').evaluate('e=>e.hasAttribute("data-pulling") && e.getBoundingClientRect().top>100')
    drag(title['x']+14,title['y']+10,0,153,peek=editor_moved)
    expect(q('#custom')).to_be_hidden()
    assert q('#detail').is_visible()
    check_transition('#custom','#customize','translate',True)
    check_transition('#custom','#cancel','translate',False)
    expect(q('#custom')).to_be_hidden()
    q('#collapse').tap()
    expect(q('#detail')).to_be_hidden()
    # Touch tablet: right queue drawer, drag the heading without reordering.
    page.set_viewport_size(dict(width=1024,height=720))
    q('#queue').tap()
    settled('#drawer')
    drag(813,40,128)
    expect(q('#drawer')).to_be_hidden()
    page.set_viewport_size(dict(width=1330,height=800))
    for panel,close,open_ in [('#leftRail','#closeLeft','#toggleLeft'),
                              ('#contextRail','#closeRight','#moreTools')]:
        check_transition(panel,close,'transform',False)
        check_transition(panel,open_,'transform',True)
    check_transition('#custom','#customize','translate',True)
    check_transition('#custom','#closeEdit','translate',False)
    expect(q('#custom')).to_be_hidden()
    assert not errors, errors


if __name__ == '__main__':
    with sync_playwright() as pw:
        browser = pw.chromium.launch(channel='msedge',args=['--mute-audio'])
        run(browser.new_page(viewport=dict(width=390,height=844),is_mobile=True,has_touch=True))
        browser.close()
    print('Rails and editor passed touch, cancelled/reverse drags, desktop and tablet transitions.')
