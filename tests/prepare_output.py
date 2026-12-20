"""Exercise Android foreground preparation and saved output removal in Edge."""
from android_art import ANDROID, SOURCE
from local_fixture import seed
from playback_commands import PROBE
from playwright.sync_api import expect, sync_playwright

HOST = """() => {
  const {port1,port2}=new MessageChannel()
  window.host=port1
  window.sent=[]
  port1.onmessage=({data})=>{
    if(data.startsWith('play:'))sent.push(data)
    if(data.startsWith('{'))sent.push(JSON.parse(data).playing?'playing':'paused')
  }
  window.postMessage('reprise-audio','*',[port2])
}"""

def run(browser):
    page=browser.new_page(viewport=dict(width=390,height=844),has_touch=True,is_mobile=True)
    page.set_default_timeout(8000)
    errors=[]
    page.on('pageerror',lambda error:errors.append(str(error)))
    page.add_init_script(PROBE)
    def serve(route):
        if route.request.url==ANDROID+'/reprise.html':
            route.fulfill(path=SOURCE.resolve(),content_type='text/html')
        elif route.request.url==ANDROID+'/library':
            route.fulfill(json=[])
        else:
            route.abort()
    page.route('**/*',serve)
    def boot():
        page.goto(ANDROID+'/reprise.html')
        page.evaluate(HOST)
        page.evaluate("host.postMessage('route:本机扬声器')")
    boot()
    seed(page)
    g=page.locator
    for cancel in (True,False):
        page.evaluate("()=>{sent.length=0;delayNext();actions.nexttrack()}")
        page.wait_for_function("()=>typeof release==='function' && sent.includes('play:prepare')")
        assert not page.evaluate("sent.includes('play:ready')")
        page.evaluate("host.postMessage('motion:pause')")
        if cancel:
            page.evaluate("host.postMessage('pause')")
            page.wait_for_function("()=>sent.includes('play:ready')")
        page.evaluate("release()")
        g('#dock[aria-busy=false]').wait_for()
        page.wait_for_function("()=>sent.includes('play:ready')")
        states=page.evaluate("sent")
        assert states.count('play:prepare')==states.count('play:ready')==1,states
        if cancel:
            assert 'playing' not in states,states
        else:
            assert states.index('play:prepare')<states.index('playing')<states.index('play:ready'),states
            page.wait_for_function("()=>signal()")
            page.evaluate("host.postMessage('pause')")
            page.wait_for_function("()=>sent.at(-1)==='paused'")
        page.evaluate("host.postMessage('motion:resume')")
    old='蓝牙 · Saved headphones'
    page.evaluate("""s=>{
        localStorage.setItem('reprise.device.'+s,JSON.stringify({eq:[1,0,0,0,0]}))
        host.postMessage('route:'+s)
        host.postMessage('route:本机扬声器')
        dispatchEvent(new Event('reprise-eq'))
    }""",old)
    saved=g('#outputsList button').filter(has_text=old)
    active=g('#outputsList button[data-current=true]')
    expect(active).to_contain_text('本机扬声器')
    active.tap()
    expect(g('#forgetOutput')).to_be_hidden()
    g('#backOutputs').tap()
    saved.tap()
    g('#forgetOutput').tap()
    g('#confirmAction').get_by_role('button',name='取消',exact=True).tap()
    expect(g('#confirmAction[open]')).to_have_count(0)
    expect(g('#forgetOutput')).to_be_visible()
    g('#forgetOutput').tap()
    g('#confirmActionButton').tap()
    expect(saved).to_have_count(0)
    assert page.evaluate("s=>localStorage.getItem('reprise.device.'+s)",old) is None
    boot()
    page.evaluate("dispatchEvent(new Event('reprise-eq'))")
    expect(active).to_contain_text('本机扬声器')
    expect(saved).to_have_count(0)
    page.evaluate("s=>host.postMessage('route:'+s)",old)
    expect(active).to_contain_text(old)
    expect(active).to_contain_text('平直')
    assert not errors,errors
    page.close()
    print('Foreground reservation, cancellation, media controls, forget, reload, reconnect passed.')

if __name__=='__main__':
    with sync_playwright() as p:
        browser=p.chromium.launch(channel='msedge',headless=True,args=['--mute-audio'])
        run(browser)
        browser.close()
