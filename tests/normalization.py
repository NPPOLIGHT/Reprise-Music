"""Exercise the packaged Transport with synthetic WAV files. No phone or speaker needed."""
from hashlib import sha256
from io import BytesIO
import json
import math
from pathlib import Path
import struct
import sys
import wave

from playwright.sync_api import expect, sync_playwright


ROOT = Path(__file__).resolve().parents[1]
VERSION = json.loads((ROOT / 'package.json').read_text('utf8'))['version']
PACKAGE = Path(sys.argv[1]) if len(sys.argv) > 1 else ROOT / 'dist' / VERSION / 'Reprise.html'
ANDROID = 'https://appassets.androidplatform.net'
WINDOWS = 'https://reprise.invalid'


def fixture(name, amplitude):
    # Identical sample format and duration make cache aliasing observable.
    raw = BytesIO()
    with wave.open(raw, 'wb') as stream:
        stream.setparams((2, 2, 48000, 0, 'NONE', ''))
        period = b''.join(struct.pack('<hh', *([round(amplitude*32767*math.sin(math.tau*i/48))]*2))
                          for i in range(48))
        stream.writeframes(period*20000)
    return dict(name=name+'.wav', mimeType='audio/wav', buffer=raw.getvalue())


# Observe the actual final Web Audio connection. Do not replace any filters.
TRACE = """
  const prefix='reprise.loudness.v1.'
  window.cache=()=>Object.keys(localStorage).filter(k=>k.startsWith(prefix))
    .map(k=>[k,JSON.parse(localStorage[k])])
  window.saved=[]
  const setItem=Storage.prototype.setItem
  Storage.prototype.setItem=function(k,v){
    if(k.startsWith(prefix))saved.push(k)
    return setItem.call(this,k,v)
  }
  const connect=AudioNode.prototype.connect
  AudioNode.prototype.connect=function(target,...args){
    if(target instanceof AudioDestinationNode&&this.context instanceof AudioContext){
      const meter=window.outputMeter=this.context.createAnalyser()
      meter.fftSize=4096
      connect.call(this,meter)
    }
    return connect.call(this,target,...args)
  }
  window.amplitude=()=>{
    if(!window.outputMeter)return 0
    const x=new Float32Array(outputMeter.fftSize)
    outputMeter.getFloatTimeDomainData(x)
    return Math.max(...x)
  }
"""

# A WebView host acknowledges consumption in source frames. Measure the PCM
# *and* the track's master gain, since software EQ and native gain are separate.
HOST = """
() => {
  const {port1:host,port2}=new MessageChannel()
  const send=s=>host.postMessage(s)
  let voice
  window.amplitude=()=>voice?voice.peak*voice.gain:0
  host.onmessage=({data})=>{
    if(typeof data!=='string'||!data.startsWith('pcm:'))return
    const [,op,id,val,vol]=data.split(':')
    if(op==='open'){
      voice={id,rate:Number(val),gain:Number(vol),peak:0,sent:0,played:0}
      send('pcm:ready:'+id)
    } else if(voice?.id===id){
      if(op==='stop')voice=null
      if(op==='gain')voice.gain=Number(val)
      if(op==='data'){
        const x=new Float32Array(Uint8Array.from(atob(val),c=>c.charCodeAt(0)).buffer)
        voice.sent+=x.length/2
        voice.peak=Math.max(...x)
      }
      if(op==='end')voice.end=true
    }
  }
  setInterval(()=>{
    if(!voice)return
    voice.played=Math.min(voice.sent,voice.played+Math.floor(voice.rate/10))
    const op=voice.end&&voice.played===voice.sent?'done':'head'
    send('pcm:'+op+':'+voice.id+':'+voice.played)
    if(op==='done')voice=null
  },100)
  window.postMessage('reprise-audio','*',[port2])
  send('pcm:available')
}
"""


def check(browser, origin):
    mobile = origin == ANDROID
    dims = dict(width=390, height=844) if mobile else dict(width=1350, height=820)
    page = browser.new_page(viewport=dims, has_touch=mobile, is_mobile=mobile)
    page.set_default_timeout(10000)
    errors = []
    page.on('pageerror', lambda err: errors.append(str(err)))
    page.add_init_script(TRACE)
    html = PACKAGE.read_text('utf8')

    def serve(route):
        url = route.request.url
        if url == origin + '/reprise.html':
            route.fulfill(body=html, content_type='text/html; charset=utf-8')
        elif url == origin + '/library':
            route.fulfill(json=[])
        else:
            route.abort()

    page.route('**/*', serve)
    get = page.locator

    def boot():
        page.goto(origin + '/reprise.html')
        if mobile:
            page.evaluate(HOST)
        get('#dock[aria-busy=false]').wait_for()

    def load(data):
        digest = sha256(data['buffer']).hexdigest()
        get('#files').set_input_files(data)
        expect(get('#songs li.current')).to_have_attribute('data-id', 'reprise.v1.'+digest, timeout=15000)
        get('#dock[aria-busy=false]').wait_for()

    def panel():
        if not get('#leftRail').is_visible():
            get('#toggleLeft').click()
        get('#showEffects').click()
        expect(get('#level')).to_be_visible()

    def dismiss():
        get('#effects .dialogTitle button[aria-label^="关闭"]').click()
        get('#effects').wait_for(state='hidden')

    def playback(on):
        if page.evaluate("document.body.classList.contains('playing')") != on:
            get('#play').click()
        page.wait_for_function("on=>document.body.classList.contains('playing')===on", arg=on)

    def slider(selector, value):
        get(selector).evaluate("""(el,v)=>{
          el.value=String(v)
          el.dispatchEvent(new Event('input',{bubbles:true}))
        }""", value)

    def amplitude(target):
        # Wait past any Web Audio ramps and the native output's queued packets.
        page.evaluate('window.stable=0')
        value=page.wait_for_function("""goal=>{
          const v=amplitude()
          stable=Math.abs(v/goal-1)<.004 ? stable+1 : 0
          return stable>=3 && v
        }""", arg=target, polling=35)
        return value.json_value()

    loud = fixture('loud', .70)
    quiet = fixture('quiet', .025)
    boot()
    load(loud)
    playback(True)
    panel()
    slider('#level',80)

    toggle = get('#normalize')
    status = get('#normalizationStatus')
    expect(toggle).not_to_be_checked()
    expect(status).to_contain_text('已关闭')
    base = amplitude(.70*.80)
    assert page.evaluate('cache()') == []
    toggle.check()
    expect(toggle).to_be_checked()
    expect(status).to_contain_text('已测量，暂停再播放生效',timeout=15000)
    assert page.evaluate("localStorage.getItem('reprise.normalize')") == '1'
    assert abs(page.evaluate('amplitude()')/base-1)<.004
    [(key,reading)] = page.evaluate('cache()')
    rate, channels, frames = map(int, key.split(':')[-3:])
    assert channels == 2 and frames == rate*20, key
    assert abs(reading['lufs']-20*math.log10(.70))<.06,reading
    assert abs(reading['peak']-.70)<.005,reading
    goal = .80*10**(-10/20)
    dismiss()
    playback(False)
    playback(True)
    reduced = amplitude(goal)
    panel()
    expect(status).to_contain_text('整曲 −')
    expect(toggle).to_be_checked()
    get('#outputsList button[data-current=true]').click()
    expect(get('.eqBand')).to_have_count(10)
    slider('#eq5',-6)
    expect(get('#value5')).to_have_text('-6')
    cut = amplitude(goal*10**(-6/20))
    get('#flat').click()
    amplitude(goal)
    get('#backOutputs').click()
    toggle.uncheck()
    amplitude(.70*.80)
    toggle.check()
    expect(status).to_contain_text('整曲 −')
    amplitude(goal)
    assert page.evaluate('saved') == [key]
    dismiss()
    playback(False)
    load(quiet)
    panel()
    expect(status).to_contain_text('保持原幅',timeout=15000)
    page.wait_for_function('()=>cache().length===2',timeout=15000)
    expect(status).to_contain_text('已测量')
    readings=dict(page.evaluate('cache()'))
    assert readings.pop(key)==reading
    [other]=readings.values()
    assert abs(other['lufs']-20*math.log10(.025))<.08,other
    dismiss()
    playback(True)
    soft=amplitude(.025*.80)
    playback(False)
    boot()
    load(loud)
    panel()
    expect(toggle).to_be_checked()
    expect(status).to_contain_text('整曲 −')
    dismiss()
    playback(True)
    amplitude(goal)
    assert page.evaluate('saved') == []
    playback(False)
    assert not errors,errors
    print(origin,dict(dry=base,normalized=reduced,eq=cut,quiet=soft,cache=2),flush=True)
    page.close()
    return base, reduced, cut, soft


if __name__ == '__main__':
    with sync_playwright() as pw:
        browser = pw.chromium.launch(channel='msedge', headless=True, args=['--mute-audio'])
        windows = check(browser, WINDOWS)
        android = check(browser, ANDROID)
        browser.close()
    delta = max(abs(20*math.log10(a/b)) for a,b in zip(windows,android))
    assert delta < .08, (windows, android)
    print(f'Maximum software level difference: {delta:.4f} dB')
