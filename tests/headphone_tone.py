"""Manual headphone EQ in the live audio graph in two isolated browser origins."""
from playwright.sync_api import expect, sync_playwright
from android_art import ANDROID, HOST, SOURCE
from local_fixture import main_menu, seed

# Follow the real preamp and EQ instead of an independent copy of the curve.
TRACE = """
  const connect=AudioNode.prototype.connect
  window.stages=[]
  AudioNode.prototype.connect=function(dest,...args){
    if(this instanceof GainNode && dest instanceof BiquadFilterNode && !window.preamp){
      window.preamp=this
      stages.push(dest)
    } else if(this===stages.at(-1) && dest instanceof BiquadFilterNode)stages.push(dest)
    if(this===window.preamp && dest instanceof BiquadFilterNode && dest!==stages[0]){
      if(dest.channelCount!==1 || dest.channelCountMode!=='explicit' ||
         dest.channelInterpretation!=='speakers')throw Error('Centre filter must mix to mono')
      window.centreFilter=dest
    }
    if(this===window.centreFilter && dest instanceof BiquadFilterNode)window.centreShelf=dest
    if(this===window.centreShelf && dest instanceof GainNode)window.centre=dest
    if(this===window.centre && dest===stages[0]){
      window.centreLinks=(window.centreLinks||0)+1
    }
    return connect.call(this,dest,...args)
  }
"""
RESPONSE = """()=>{
  const hz=Float32Array.from([31,300,1000,6200,12000,...Array.from({length:8192},(_,i)=>i/8192*preamp.context.sampleRate/2)])
  const mag=new Float32Array(hz.length),phase=new Float32Array(hz.length)
  const db=new Float64Array(hz.length)
  for(const band of stages){
    band.getFrequencyResponse(hz,mag,phase)
    for(let i=0;i<db.length;i++)db[i]+=20*Math.log10(mag[i])
  }
  return {bands:stages.length,level:[...db.slice(0,5)],maximum:Math.max(...db)+20*Math.log10(preamp.gain.value),
          trim:20*Math.log10(preamp.gain.value),values:stages.map(b=>b.gain.value),
          centre:window.centre?.gain.value??0,links:window.centreLinks||0}
}"""


def response(page):
    # Wait for the actual audio clock, even on a busy machine.
    end = page.evaluate("preamp.context.currentTime+.16")
    page.wait_for_function("t=>preamp.context.currentTime>=t", arg=end, timeout=5000)
    data = page.evaluate(RESPONSE)
    assert data['bands'] == 10 and data['maximum'] < .001, data
    assert page.evaluate("document.body.classList.contains('playing')")
    return data


def check(browser, mobile):
    origin = ANDROID if mobile else 'https://audio.invalid'
    p = browser.new_page(viewport=dict(width=320 if mobile else 1280, height=770),
                         is_mobile=mobile, has_touch=mobile)
    errors = []
    p.on('pageerror', lambda error: errors.append(str(error)))
    p.add_init_script(TRACE)
    headset = '蓝牙 · Studio Headphones'
    if mobile:
        p.add_init_script("""localStorage.setItem('reprise.headphone.v1.蓝牙 · Legacy','1')
          localStorage.setItem('reprise.vivid.output.v1.蓝牙 · Unit-14','3')
          localStorage.setItem('reprise.headphone.v1.蓝牙 · Unit-14','1')
          localStorage.setItem('reprise.attack.v1.蓝牙 · Unit-14','2')""")
    else:
        # A legacy desktop headphone profile must not add any coloration.
        p.add_init_script("localStorage.setItem('reprise.vivid.output.v1','2')")

    def serve(route):
        if route.request.url == origin + '/reprise.html':
            route.fulfill(path=SOURCE.resolve(), content_type='text/html')
        elif route.request.url == origin + '/library':
            route.fulfill(json=[])
        else:
            route.abort()

    def route(name, prefix='route:'):
        # A route change must not redirect the settings currently being edited.
        get('#backOutputs').click()
        p.evaluate('v=>mock.host.postMessage(v)', prefix + name)
        expect(current).to_contain_text(name)
        current.tap()
        expect(get('#backOutputs')).to_be_visible()

    def open_panel():
        if mobile:
            p.evaluate(HOST)
        seed(p)
        get('#play').click()
        get('body.playing').wait_for()
        main_menu(p)
        get('#showEffects').click()
        expect(get('#normalize')).not_to_be_checked()
        current.click()
        expect(get('#backOutputs')).to_be_visible()
        if mobile:
            route(headset)
        expect(get('#audioEnhance,#directMode,#gainMode')).to_have_count(0)
        expect(get('.eqFields input')).to_have_count(10)

    def measure(expected):
        data = response(p)
        assert data['centre'] == 0 and data['links'] == 0, data
        assert all(abs(x-y)<.001 for x,y in zip(data['values'],expected,strict=True)), data
        if not any(expected):
            assert abs(data['trim'])<.001 and max(map(abs,data['level']))<.001, data
        return data

    p.route('**/*', serve)
    get = p.locator
    current = get('#outputsList button[data-current=true]')
    p.goto(origin + '/reprise.html')
    open_panel()
    flat = [0]*10
    measure(flat)
    get('#eq0').press('End')
    get('#eq9').press('Home')
    custom = [12]+[0]*8+[-12]
    measured = measure(custom)
    assert abs(measured['trim'] + 12)<.01, measured
    for skin in ('prism','classic','paper','lines','night'):
        p.evaluate('skin=>document.documentElement.dataset.theme=skin', skin)
        assert get('#effects .panelBody').evaluate("el=>el.scrollWidth<=el.clientWidth+1"), skin
    if mobile:
        for output in ['蓝牙 · B','蓝牙 · Studio Speaker','蓝牙 · Unit-14','蓝牙 · Legacy',
                       '输出 22 · Device 02','蓝牙 · 监听耳机','本机扬声器']:
            route(output)
            measure(flat)
        assert p.evaluate("localStorage.getItem('reprise.vivid.output.v1.蓝牙 · Unit-14')") == '3'
        assert p.evaluate("localStorage.getItem('reprise.headphone.v1.蓝牙 · Legacy')") == '1'
        assert p.evaluate("localStorage.getItem('reprise.eq')") is None
        for prefix in ('route-speaker:', 'route-headset:', 'route:'):
            route(headset, prefix)
            measure(custom)
    p.reload()
    open_panel()
    measure(custom)
    get('#flat').click()
    measure(flat)
    assert not errors, errors
    print(origin, 'live EQ matched manual gains, flat reset, legacy bypass and reload passed')
    p.close()


if __name__ == '__main__':
    with sync_playwright() as pw:
        browser = pw.chromium.launch(channel='msedge', args=['--mute-audio'])
        for mobile in [True, False]:
            check(browser, mobile)
        browser.close()
