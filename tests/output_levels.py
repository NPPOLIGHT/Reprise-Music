"""Shared master level and route-specific spatial presets in a simulated WebView.

Pass Reprise.html and a fixture directory from vivid_fixtures.py. Uses no user media.
"""
import sys
from pathlib import Path
from playwright.sync_api import expect, sync_playwright
from android_art import ANDROID, HOST
from vivid_fixtures import mux
from headphone_tone import TRACE, response

METER = """async rate=>{
 const ctx=new OfflineAudioContext(2,rate,rate)
 await ctx.audioWorklet.addModule('data:text/javascript;charset=utf-8,'+encodeURIComponent(REPRISE_LIMITER))
 const buffer=ctx.createBuffer(2,rate,rate)
 const a=buffer.getChannelData(0),b=buffer.getChannelData(1)
 for(let i=0;i<rate;i++){
   const loud=i>rate*.45&&i<rate*.66
   const x=(loud?.94:.08)*Math.sin(i*2*Math.PI*440/rate)
   a[i]=x
   b[i]=-.3*x
 }
 // Exercise both channels, including an impulse across a render block edge.
 b[128*100-1]=.99
 a[128*100]=1
 const source=ctx.createBufferSource()
 source.buffer=buffer
 const limiter=new AudioWorkletNode(ctx,'reprise-output',{channelCount:2,channelCountMode:'explicit',outputChannelCount:[2]})
 limiter.parameters.get('db').value=4
 source.connect(limiter).connect(ctx.destination)
 source.start()
 const out=await ctx.startRendering()
 const x=out.getChannelData(0),y=out.getChannelData(1)
 let peak=0,quiet=0,ratioError=0
 for(let i=0;i<rate;i++){
   peak=Math.max(peak,Math.abs(x[i]),Math.abs(y[i]))
   if(i>rate*.04&&i<rate*.1)quiet=Math.max(quiet,Math.abs(x[i]))
   if(i>rate*.46&&i<rate*.64)ratioError=Math.max(ratioError,Math.abs(y[i]+.3*x[i]))
 }
 return {peak,quiet,ratioError}
}"""


def check(browser, html, fixtures):
    p=browser.new_page(viewport=dict(width=390,height=844),has_touch=True,is_mobile=True)
    p.set_default_timeout(8000)
    errors=[]
    p.on('pageerror',lambda e:errors.append(str(e)))
    data=mux((fixtures/'mc.av3a').read_bytes()*8,2415,44100,12)
    def serve(r):
        if r.request.url==ANDROID+'/reprise.html':r.fulfill(path=html,content_type='text/html')
        elif r.request.url==ANDROID+'/library':r.fulfill(json=[])
        elif r.request.url==ANDROID+'/fixture':r.fulfill(body=data,content_type='audio/mp4')
        else:r.abort()
    p.route('**/*',serve)
    p.add_init_script(TRACE)
    p.add_init_script("""window.outputNodes=[]
      const connect=AudioNode.prototype.connect
      AudioNode.prototype.connect=function(dest,...args){
        if(this instanceof AudioWorkletNode)outputNodes.push(this)
        return connect.call(this,dest,...args)
      }""")
    p.add_init_script('''if(!localStorage.getItem("reprise.volume")){
        localStorage.setItem('reprise.device.蓝牙 · Studio Headphones',JSON.stringify({volume:1,eq:[1,0,0,0,0],rg:'album'}))
        localStorage.setItem('reprise.volume','73')
        localStorage.setItem('reprise.vivid.output.v1','2')
        localStorage.setItem('reprise.vivid.output.v1.蓝牙 · B','2')
    }''')
    p.goto(ANDROID+'/reprise.html')
    for rate in [44100,48000,96000]:
        meter=p.evaluate(METER,rate)
        print('limiter',rate,meter,flush=True)
        assert .95<meter['peak']<.96001 and abs(meter['quiet']-.08*10**(.20))<1e-4
        assert meter['ratioError']<1e-6
    g=p.locator
    def send(cmd):p.evaluate('c=>mock.host.postMessage(c)',cmd)
    def open_panel():
        g('#toggleLeft').tap()
        g('#showEffects').tap()
        g('#effects').wait_for()
    def close_panel():
        g('#effects .dialogTitle button[aria-label^=关闭]').click()
        p.wait_for_timeout(360)
    active=g('#outputsList button[data-current=true]')
    headset='蓝牙 · Studio Headphones'
    toggle=g('#audioEnhance')
    def device(name,enabled,eq,gain):
        send('route:'+name)
        expect(active).to_contain_text(name)
        expect(g('#level')).to_have_value('81')
        active.tap()
        expect(g('#effectsHeading')).to_have_text(name)
        expect(toggle).to_be_checked(checked=enabled)
        expect(g('#eq1')).to_have_value(str(eq))
        expect(g('#gainMode')).to_have_value(gain)
        expect(g('#volume')).to_have_value('81')
    def up():
        assert p.evaluate('repriseBack()')
        expect(g('#level')).to_be_visible()
    def ready():
        p.evaluate(HOST)
        g('#dock[aria-busy=false]').wait_for()
    def load():
        p.evaluate("""async ()=>{
          const file=new File([await (await fetch('/fixture')).blob()],'test.m4a',{type:'audio/mp4'})
          const dt=new DataTransfer()
          dt.items.add(file)
          const input=document.querySelector('#files')
          input.files=dt.files
          input.dispatchEvent(new Event('change',{bubbles:true}))
        }""")
        expect(g('#spec')).to_contain_text('耳机分离')
    def check_scene(spatial, phone=False):
        reading=response(p)
        # One mono return, linked before the EQ. Repeated toggles must not
        # double it or leave it active after switching back to normal audio.
        assert reading['links']==1 and abs(reading['centre']-(.30 if spatial else .17 if phone else 0))<.001,reading
        if spatial:
            assert abs(reading['values'][6]-1.65)<.001,reading
            assert abs(reading['values'][8]-4.45)<.001 and abs(reading['values'][9]-3.65)<.001,reading
        if spatial or phone:
            assert p.evaluate("""centreFilter.type==='peaking' && centreFilter.frequency.value===1250 &&
                  Math.abs(centreFilter.Q.value-.43)<.001 && centreFilter.gain.value===10 &&
                  centreShelf.type==='highshelf' && centreShelf.frequency.value===5100 &&
                  centreShelf.gain.value===5.5""")
        return reading['values']
    ready()
    open_panel()
    expect(g('#level')).to_have_value('73')
    assert g('#effects input[type=range]').count()==1
    assert g('#effects :is(#outputBoost,#separate,#spatialChoice,#audioEnhance,#eq1)').count()==0
    g('#level').fill('150')
    expect(g('#loudness')).to_have_text('150% · 最高 +6 dB')
    g('#level').press('End')
    expect(g('#volume')).to_have_value('200')
    expect(g('#loudness')).to_have_text('200% · 最高 +12 dB')
    send('route:本机扬声器')
    expect(active).to_contain_text('本机扬声器')
    expect(g('#level')).to_have_value('200')
    p.reload()
    ready()
    open_panel()
    expect(g('#level')).to_have_value('200')
    g('#level').fill('81')
    device(headset,True,1,'album')
    assert p.evaluate("localStorage.getItem('reprise.enhance.v1.蓝牙 · Studio Headphones')") is None
    toggle.uncheck()
    toggle.check()
    g('#eq1').fill('5')
    up()
    device('蓝牙 · B',True,0,'track')
    g('#eq1').fill('-2')
    send('route:本机扬声器')
    expect(g('#deviceState')).to_contain_text('未在使用')
    expect(g('#effectsHeading')).to_have_text('蓝牙 · B')
    g('#gainMode').select_option('off')
    up()
    device('本机扬声器',False,0,'track')
    assert not g('#headphoneTone').count()
    up()
    device(headset,True,5,'album')
    p.reload()
    ready()
    open_panel()
    expect(g('#outputsList')).to_contain_text(headset)
    expect(g('#outputsList')).to_contain_text('蓝牙 · B')
    device('蓝牙 · B',True,-2,'off')
    up()
    device(headset,True,5,'album')
    close_panel()
    load()
    g('#play').tap()
    g('body.playing').wait_for()
    p.wait_for_timeout(1800)
    assert p.evaluate("Math.abs(outputNodes.at(-1).parameters.get('db').value-20*Math.log10(.81*10**.2/.96))<.0001")
    progress=lambda:p.evaluate("document.querySelector('#progress').valueAsNumber")
    before=progress()
    assert before>0
    check_scene(True)
    open_panel()
    active.tap()
    toggle.uncheck()
    expect(g('#spec')).to_contain_text('兼容混音',timeout=8000)
    g('body.playing').wait_for()
    assert progress()>=before
    assert check_scene(False)==[0,5]+[0]*8
    toggle.check()
    expect(g('#spec')).to_contain_text('耳机分离',timeout=8000)
    g('body.playing').wait_for()
    check_scene(True)
    expect(g('#eq1')).to_have_value('5')
    expect(g('#gainMode')).to_have_value('album')
    close_panel()
    before=progress()
    send('route:本机扬声器')
    send('speaker:on')
    expect(g('#spec')).to_contain_text('扬声器空间',timeout=8000)
    g('body.playing').wait_for()
    p.wait_for_timeout(300)
    assert progress()>=before,(progress(),before)
    assert check_scene(False)==[0]*10
    # The built-in spatial speaker route uses the same single mono bus,
    # with less gain and without the headphone curve.
    open_panel()
    active.tap()
    toggle.check()
    expect(g('#spec')).to_contain_text('扬声器空间', timeout=8000)
    assert check_scene(False,phone=True)==[0]*10
    toggle.uncheck()
    assert check_scene(False)==[0]*10
    close_panel()
    g('#play').tap()
    g('body.playing').wait_for(state='detached')
    p.wait_for_timeout(250)
    before=progress()
    send('speaker:off')
    send('route:蓝牙 · B')
    expect(g('#spec')).to_contain_text('耳机双耳',timeout=8000)
    p.wait_for_timeout(260)
    assert abs(progress()-before)<3,(before,progress())
    assert not g('body.playing').count()
    open_panel()
    expect(g('#level')).to_have_value('81')
    active.tap()
    toggle.uncheck()
    expect(g('#spec')).to_contain_text('兼容混音',timeout=8000)
    assert abs(progress()-before)<3 and not g('body.playing').count()
    up()
    # Unknown A2DP devices must not inherit the old global binaural setting.
    device('蓝牙 · Station 7',False,0,'track')
    expect(g('#spec')).to_contain_text('扬声器空间',timeout=8000)
    toggle.check()
    expect(g('#spec')).to_contain_text('扬声器空间',timeout=8000)
    assert abs(progress()-before)<3 and not g('body.playing').count()
    up()
    device('蓝牙 · B',False,-2,'off')
    expect(g('#spec')).to_contain_text('兼容混音',timeout=8000)
    assert abs(progress()-before)<3 and not g('body.playing').count()
    up()
    device(headset,True,5,'album')
    expect(g('#spec')).to_contain_text('耳机分离',timeout=8000)
    close_panel()
    g('#play').tap()
    g('body.playing').wait_for()
    check_scene(True)
    # A stereo AV3A track uses the same decoder and requested render mode,
    # but has no separated multichannel scene. Release the mono send.
    stereo=mux((fixtures/'stereo.av3a').read_bytes()*4,171,48000,2)
    g('#files').set_input_files(dict(name='stereo.m4a',mimeType='audio/mp4',buffer=stereo))
    expect(g('#title')).to_have_text('stereo')
    expect(g('#spec')).to_contain_text('立体声')
    g('body.playing').wait_for()
    assert abs(check_scene(False)[8]-.35)<.001
    assert not errors,errors
    print('Independent settings, legacy migration, shared volume, playback position and pause passed')
    p.close()


if __name__=='__main__':
    with sync_playwright() as pw:
        browser=pw.chromium.launch(channel='msedge',args=['--mute-audio'])
        check(browser,Path(sys.argv[1]).resolve(),Path(sys.argv[2]))
        browser.close()
