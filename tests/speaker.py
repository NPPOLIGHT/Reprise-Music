"""Offline speaker tone, mono folding and isolated Android output routing tests."""
from pathlib import Path
from playwright.sync_api import sync_playwright,expect
from android_art import ANDROID,HOST,SOURCE
from local_fixture import seed
import subprocess

def run(edge):
    js=subprocess.check_output(['node','--input-type=module','-e',"""
        import {build} from 'esbuild';
        const result=await build({entryPoints:['src/speaker.ts'],bundle:true,globalName:'speakerTest',write:false});
        process.stdout.write(result.outputFiles[0].text)
    """],cwd=Path(__file__).resolve().parents[1]).decode('utf8')
    page=edge.new_page()
    page.add_script_tag(content=js)
    for rate in (44100,48000,96000):
        readings=page.evaluate("""async rate=>{
          async function render(mode,freq,phase,level=100,mono=false){
            const n=Math.floor(rate*.3), ctx=new OfflineAudioContext(2,n,rate)
            const data=ctx.createBuffer(mono?1:2,n,rate)
            for(let ch=0;ch<data.numberOfChannels;ch++){
              const x=data.getChannelData(ch)
              for(let i=0;i<n;i++)x[i]=.999*Math.sin(2*Math.PI*freq*i/rate+(ch?phase:0))
            }
            const src=ctx.createBufferSource()
            src.buffer=data
            const fx=speakerTest.speakerStage(ctx,src)
            const volume=ctx.createGain()
            volume.gain.value=level/100
            fx.output.connect(volume).connect(ctx.destination)
            fx.set(mode,level)
            src.start()
            const result=await ctx.startRendering()
            return [result.getChannelData(0),result.getChannelData(1)]
          }
          function measure(x){
            let power=0,peak=0
            const start=rate/10
            for(let i=0;i<x.length;i++){
              peak=Math.max(peak,Math.abs(x[i]))
              if(i>=start)power+=x[i]*x[i]
            }
            return {peak,db:10*Math.log10(2*power/(x.length-start))}
          }
          let peak=0,fold=0,mid=0
          const bands=[]
          for(const f of [65,155,425,1000,3050,8000]){
            const a=await render('wide',f,0)
            const b=await render('wide',f,Math.PI)
            const c=await render('warm',f,1.7)
            const d=await render('wide',f,1.7)
            const m=await render('wide',f,0,100,true)
            for(const x of [...a,...b,...c,...d,...m])peak=Math.max(peak,measure(x).peak)
            for(let i=0;i<a[0].length;i++){
              fold=Math.max(fold,Math.abs(c[0][i]+c[1][i]-d[0][i]-d[1][i]))
              mid=Math.max(mid,Math.abs(a[0][i]-a[1][i]),Math.abs(m[0][i]-m[1][i]),Math.abs(m[0][i]-a[0][i]))
            }
            bands.push([f,measure(a[0]).db,measure(b[0]).db-measure(a[0]).db])
          }
          const ctx=new OfflineAudioContext(2,rate,rate),tone=ctx.createOscillator()
          tone.frequency.value=155
          const fx=speakerTest.speakerStage(ctx,tone)
          fx.output.connect(ctx.destination)
          tone.start()
          const begin=ctx.suspend(.1),suspend=ctx.suspend(.32)
          const job=ctx.startRendering()
          await begin
          fx.set('wide',100)
          await ctx.resume()
          await suspend
          fx.set('off',100)
          await ctx.resume()
          const x=(await job).getChannelData(0)
          let step=0,dryError=0
          for(let i=1;i<x.length;i++){
            step=Math.max(step,Math.abs(x[i]-x[i-1]))
            if(i>rate*.44)dryError=Math.max(dryError,Math.abs(x[i]-Math.sin(2*Math.PI*155*i/rate)))
          }
          // Interrupt the same ramp several times while the user drags volume.
          const rapid=new OfflineAudioContext(2,rate,rate)
          const dc=rapid.createConstantSource()
          dc.offset.value=.8
          const stage=speakerTest.speakerStage(rapid,dc)
          stage.output.connect(rapid.destination)
          dc.start()
          const changes=[['wide',100],['wide',70],['off',70],['warm',97],['off',97]]
          const stops=changes.map((_,i)=>rapid.suspend(.1+.021*i))
          const rendering=rapid.startRendering()
          for(const [i,change] of changes.entries()){
            await stops[i]
            stage.set(...change)
            await rapid.resume()
          }
          const samples=(await rendering).getChannelData(0)
          let jump=0
          for(let i=1;i<samples.length;i++)jump=Math.max(jump,Math.abs(samples[i]-samples[i-1]))
          return {bands,peak,fold,mid,dryError,step,jump}
        }""",rate)
        print(rate,readings,flush=True)
        bands=readings['bands']
        assert bands[1][1]-bands[2][1]>2 and bands[4][1]-bands[2][1]>1
        assert abs(bands[0][2])<.05 and 1<bands[4][2]<1.45
        assert readings['peak']<=1 and readings['mid']<1e-6 and readings['fold']<1e-6
        assert readings['jump']<.003,readings
        assert readings['step']<.025 and readings['dryError']<.00025
    page.close()

def mobile(edge):
    p=edge.new_page(viewport={'width':360,'height':780},is_mobile=True,has_touch=True)
    p.set_default_timeout(4500)
    errors=[]
    p.on('pageerror',lambda e:errors.append(str(e)))
    def route(r):
        if r.request.url==ANDROID+'/reprise.html':r.fulfill(path=SOURCE.resolve(),content_type='text/html')
        elif r.request.url==ANDROID+'/library':r.fulfill(json=[])
        else:r.abort()
    p.route('**/*',route)
    # The old speaker stage is still tested separately by run(). Neither a
    # legacy warm preset nor an output route may activate it in the player.
    p.add_init_script("""
        localStorage.setItem('reprise.speaker.v1','warm')
        const connect=AudioNode.prototype.connect
        AudioNode.prototype.connect=function(dest,...args){
            if(this instanceof BiquadFilterNode && this.type==='highpass' &&
                    this.frequency.value===540 && dest instanceof GainNode)window.widthGain=dest.gain
            if(this instanceof ChannelMergerNode && dest instanceof GainNode)window.wetGain=dest.gain
            return connect.call(this,dest,...args)
        }
    """)
    p.goto(ANDROID+'/reprise.html')
    def host(command):p.evaluate('s=>mock.host.postMessage(s)',command)
    def panel():
        p.evaluate(HOST)
        seed(p)
        p.tap('#play')
        p.locator('body.playing').wait_for()
        p.tap('#toggleLeft')
        p.tap('#showEffects')
        host('route:本机扬声器')
        current=p.locator('#outputsList button[data-current=true]')
        expect(current).to_contain_text('本机扬声器')
        expect(p.locator('#audioEnhance')).to_have_count(0)
        p.evaluate("document.querySelector('#effects .panelBody').scrollTop=2000")
        expect(p.locator('#outputSettings')).to_be_in_viewport(ratio=.95)
        current.tap()
        expect(p.locator('.eqFields input')).to_have_count(10)
        expect(p.locator('#audioEnhance,#speakerChoice,#headphoneTone,#attackChoice,#spatialChoice')).to_have_count(0)

    panel()
    host('speaker:on')
    for theme in ['prism','lines','paper','classic','night']:
        p.evaluate('t=>document.documentElement.dataset.theme=t',theme)
        assert p.locator('#effects .panelBody').evaluate("el=>el.scrollWidth<=el.clientWidth+1")
    field=p.locator('#eq1')
    expect(field).to_have_value('0')
    field.press('ArrowRight')
    expect(field).to_have_value('0.5')
    p.evaluate("document.querySelector('#effects .panelBody').scrollTop=2000")
    expect(p.locator('#effects .dialogTitle')).to_be_in_viewport(ratio=.98)
    expect(p.locator('.eqBand').last).to_be_in_viewport(ratio=.95)
    host('speaker:off')
    host('route:蓝牙 · Test')
    expect(p.locator('#deviceState')).to_contain_text('未在使用')
    field.press('ArrowRight')
    expect(field).to_have_value('1')
    p.tap('#backOutputs')
    p.locator('#outputsList button[data-current=true]').tap()
    expect(field).to_have_value('0')
    host('route:本机扬声器')
    host('speaker:on')
    expect(p.locator('#deviceState')).to_contain_text('未在使用')
    assert not p.evaluate('!!(window.wetGain || window.widthGain)')
    p.reload()
    panel()
    expect(field).to_have_value('1')
    host('speaker:legacy')
    expect(field).to_be_enabled()
    p.tap('#flat')
    expect(field).to_have_value('0')
    assert not p.evaluate('!!(window.wetGain || window.widthGain)')
    assert p.evaluate("localStorage.getItem('reprise.speaker.v1')") == 'warm'
    assert not errors,errors
    print('Android manual speaker EQ, route isolation, restart, old preset bypass and five themes passed')
    p.close()

with sync_playwright() as pw:
    edge=pw.chromium.launch(channel='msedge',args=['--mute-audio'])
    run(edge)
    mobile(edge)
    edge.close()
