"""Hold actual deep-worker replies in isolated Edge profiles with generated songs."""
from hashlib import sha256
from io import BytesIO
import json
from pathlib import Path
import re
import subprocess
import sys
from urllib.parse import parse_qs, urlsplit

import numpy as np
from playwright.sync_api import expect, sync_playwright
import soundfile as sf

ROOT = Path(__file__).resolve().parents[1]
VERSION = json.loads((ROOT / 'package.json').read_text('utf-8'))['version']


def rendered(browser):
    bundle = subprocess.run(['node', '--input-type=module', '-e',
        "import {build} from 'esbuild';"
        "const b=await build({entryPoints:['tests/deep-render.mjs'],bundle:true,"
        "write:false,globalName:'deepRender'});process.stdout.write(b.outputFiles[0].text)"],
        cwd=ROOT, check=True, capture_output=True).stdout.decode('utf-8')
    page = browser.new_page()
    page.add_script_tag(content=bundle)
    output = page.evaluate('()=>deepRender.verifySwitch()')
    print('OfflineAudioContext quick to deep', output, flush=True)
    assert output and all(item['wrong'] == 0 for item in output), output
    page.close()


def songs():
    # Two equal 33 s verses. A strong first pass still leaves most of the
    # song outside the loop, giving the deeper search a reason to run.
    rate = 16000
    rng = np.random.default_rng(3)
    frequency = 165 * 2 ** (rng.integers(0, 26, size=160) / 12)
    t = np.arange(rate * 80) / rate
    u = t % .5
    signal = (.3 * np.sin(2*np.pi*u*frequency[(t*2).astype(int)]) +
              rng.uniform(-.06, .06, len(t))) * np.exp(-5*u)
    signal *= rng.uniform(.1, 1, 160)[(t*2).astype(int)]
    signal[43*rate:76*rate] = signal[10*rate:43*rate]
    data = {}
    for name, level in [('A.mp3', 1), ('B.flac', .9), ('C.mp3', .8)]:
        output = BytesIO()
        y = signal * level
        # Only the FLAC has a 1.16 s reprise before its unique outro.
        if name.endswith('.flac'):
            n = round(rate * 1.16)
            y[76*rate:76*rate+n] = y[10*rate:10*rate+n]
        sf.write(output, y, rate, format=name.split('.')[1].upper())
        audio = output.getvalue()
        data[sha256(audio).hexdigest()] = (name, audio)
    return data


PROBE = """
const p=window.probe={jobs:0,fast:0,writes:[],decodes:0}
const create=AudioContext.prototype.createAnalyser
AudioContext.prototype.createAnalyser=function(){return p.meter=create.call(this)}
const read=BaseAudioContext.prototype.decodeAudioData
BaseAudioContext.prototype.decodeAudioData=function(...args){
  // Output-rate conversion consumes short in-memory float WAV windows.
  // Count only source decodes, independently of the machine's output rate.
  const h=new DataView(args[0])
  if(h.byteLength<44||h.getUint32(0)!==0x52494646||h.getUint16(20,true)!==3)p.decodes++
  return read.apply(this,args)
}
const start=AudioBufferSourceNode.prototype.start
// The editor may create several preview voices. Compare only contiguous
// runs belonging to the original output gain node.
const connect=AudioNode.prototype.connect
const voices=new WeakMap()
AudioNode.prototype.connect=function(to,...args){
  if(this instanceof AudioBufferSourceNode)voices.set(this,to)
  return connect.call(this,to,...args)
}
p.pages=[]
AudioBufferSourceNode.prototype.start=function(time,...args){
  if(args[1] && (this.buffer.duration===4 || (args[0]>0 && args[1]<=2))) {
    p.voice??=voices.get(this)
    if(voices.get(this)===p.voice)p.pages.push([time,args[1]])
  }
  return start.call(this,time,...args)
}
const put=IDBObjectStore.prototype.put
IDBObjectStore.prototype.put=function(value,key,...rest){
  if(this.name==='ends')this.transaction.addEventListener('complete',()=>{
    if(value?.deep===true)p.writes.push(key)
    else p.quickSaved=key
  })
  return put.call(this,value,key,...rest)
}
const post=Worker.prototype.postMessage
Worker.prototype.postMessage=function(data,...args){
  if(data?.samples instanceof Float32Array){p.fast++;p.fastDecodes=p.decodes}
  if(data?.deep===true){
    p.jobs++
    // Simulate an in-flight reply that can race with a track change.
    const receive=this.onmessage
    this.onmessage=event=>{
      p.release=()=>{
        delete p.release
        receive.call(this,event)
      }
    }
    const terminate=this.terminate
    p.cancelled=false
    this.terminate=()=>{p.cancelled=true;terminate.call(this)}
  }
  return post.call(this,data,...args)
}
p.audible=()=>{
  const samples=new Float32Array(p.meter.fftSize)
  p.meter.getFloatTimeDomainData(samples)
  return p.meter.context.state==='running' && samples.some(x=>Math.abs(x)>.001)
}
p.click=id=>document.getElementById(id).click()
"""


def test(browser, source, files, mobile):
    origin = 'https://appassets.androidplatform.net' if mobile else 'https://reprise.invalid'
    options = {}
    if mobile:
        options = dict(viewport=dict(width=390, height=844), is_mobile=True, has_touch=True,
                       user_agent='Mozilla/5.0 (Linux; Android 14) Chrome/134.0 Mobile')
    page = browser.new_page(**options)
    page.set_default_timeout(15000)
    errors = []
    page.on('pageerror', lambda e: errors.append(str(e)))

    def route(r):
        url = urlsplit(r.request.url)
        digest = url.path.split('/')[-1]
        if r.request.url == origin + '/reprise.html':
            r.fulfill(path=source, content_type='text/html')
        elif url.path == '/library':
            r.fulfill(json=[dict(id=k, name=name, modified=1, size=len(audio))
                            for k, (name, audio) in files.items()])
        elif url.path.startswith('/digest/'):
            r.fulfill(body=digest)
        elif url.path.startswith('/part/'):
            query = parse_qs(url.query)
            start, count = (int(query[key][0]) for key in ('offset', 'count'))
            r.fulfill(body=files[digest][1][start:start+count])
        else:
            r.abort()

    page.route('**/*', route)
    page.add_init_script(PROBE)
    page.goto(origin + '/reprise.html')
    a, b, c = ['reprise.v1.' + digest for digest in files]

    def current(key):
        expect(page.locator('#songs li.current')).to_have_attribute('data-id', key)
        page.wait_for_selector('#dock[aria-busy=false]')

    def play(*ids):
        page.evaluate('ids=>{probe.start=performance.now();ids.forEach(probe.click)}', ids)
        return page.wait_for_function(
            '()=>probe.audible() && Math.ceil(performance.now()-probe.start)').json_value()

    def period():
        def seconds(field):
            m, s = page.locator('#' + field).input_value().split(':')
            return int(m) * 60 + float(s)
        return round(seconds('b') - seconds('a'), 2)

    def open_editor():
        result = page.evaluate("""()=>{
            const start=performance.now()
            probe.click('customize')
            if(!document.getElementById('custom').open || !document.getElementById('loading').hidden)
                throw Error('Editor waited for analysis')
            return performance.now()-start
        }""")
        expect(page.locator('#a')).to_be_editable()
        return round(result, 1)

    current(a)
    manual = dict(selected='手动', shift=0, presets=[
        dict(name='手动', rate=16000, selection=dict(a=32000, b=800000, fade=320))])
    page.evaluate('([key,x])=>localStorage.setItem(key,JSON.stringify(x))', [c, manual])
    first = play('play')
    expect(page.locator('#elapsed')).not_to_have_text('00:00')
    assert page.evaluate('[probe.fast,probe.jobs]') == [0, 0]
    if mobile:
        page.locator('#expand').tap()
    page.locator('#infinite').click()
    page.wait_for_function('()=>probe.release && probe.audible()')
    assert a in page.evaluate('probe.quickSaved')
    assert not page.evaluate('probe.cancelled')
    editor = open_editor()
    expect(page.locator('#choiceText')).to_have_text('自动匹配')
    page.locator('#cancel').click()
    pause = page.evaluate("""()=>{
        const start=performance.now()
        probe.click('play')
        if(document.body.classList.contains('playing'))throw Error('Pause waited for analysis')
        return performance.now()-start
    }""")
    page.wait_for_function("()=>probe.meter.context.state==='suspended'")
    switch = play('next', 'next')
    current(c)
    assert page.evaluate('probe.cancelled')
    page.evaluate('probe.release()')
    open_editor()
    expect(page.locator('#hint')).not_to_contain_text('后台')
    expect(page.locator('#a')).to_have_value('00:02.000')
    expect(page.locator('#b')).to_have_value('00:50.000')
    page.locator('#cancel').click()
    assert page.evaluate('k=>JSON.parse(localStorage.getItem(k))', c) == manual
    assert page.evaluate('[probe.jobs,probe.writes]') == [1, []]

    # The editor can initiate analysis with normal paged playback continuing.
    page.locator('#infinite').click()
    page.locator('#prev').click()
    current(b)
    open_editor()
    page.wait_for_function('()=>probe.release && probe.audible()')
    expect(page.locator('#choiceText')).to_have_text('自动匹配')
    assert period() == 33
    before = page.evaluate('probe.fastDecodes')
    assert before is not None
    page.locator('#a').fill('3.125')
    page.evaluate('probe.release()')
    page.wait_for_function('key=>probe.writes.some(id=>id.includes(key))', arg=b)
    assert page.evaluate('probe.decodes') == before
    expect(page.locator('#a')).to_have_value('3.125')
    page.locator('#cancel').click()
    page.wait_for_function('()=>probe.audible()')
    assert page.evaluate('probe.jobs') == 2
    times = page.evaluate('probe.pages')
    assert len(times) >= 3, times
    assert np.allclose(np.diff([t for t,d in times]), [d for t,d in times[:-1]], rtol=0, atol=1e-6), times
    assert not page.evaluate('k=>localStorage.getItem(k)', b)

    # Reload loses all PCM and in-memory suggestions. A completed deep cache
    # entry should satisfy the next automatic request on its own.
    page.reload()
    current(b)
    if mobile:
        page.locator('#expand').tap()
    open_editor()
    expect(page.locator('#choiceText')).to_have_text(re.compile('^(深度|自动)匹配$'))
    assert page.evaluate('[probe.fast,probe.jobs]') == [0, 0]
    expect(page.locator('#hint')).to_contain_text('已完成深度分析')
    # The short pickup near the outro must stay available without taking
    # over the stronger whole phrase, even after a full cache round trip.
    assert period() == 33
    assert page.evaluate("()=>Array.from(document.querySelectorAll('#choices option')).some(o=>o.label.includes('频谱') && o.label.includes('01:06'))")
    page.locator('#choices').select_option(label=page.evaluate(
        "()=>Array.from(document.querySelectorAll('#choices option')).find(o=>o.label.includes('频谱') && o.label.includes('01:06')).label"), force=True)
    assert period() == 66
    expect(page.locator('#previewState')).to_be_visible()
    # The MP3 quick result survived the first cancellation. It must not
    # mark the interrupted deep pass complete, even after a restart.
    page.locator('#cancel').click()
    page.locator('#prev').click()
    current(a)
    page.locator('#infinite').click()
    page.wait_for_function('()=>probe.release && probe.audible()')
    page.evaluate('probe.release()')
    page.wait_for_function('key=>probe.writes.some(id=>id.includes(key))', arg=a)
    assert page.evaluate('[probe.fast,probe.jobs]') == [0, 1]
    assert not errors, errors
    print('Android UA' if mobile else 'Windows origin',
          dict(first_pcm_ms=first, double_skip_pcm_ms=switch, editor_handler_ms=editor,
               pause_handler_ms=round(pause, 1)), flush=True)
    assert max(first, switch) < 2500
    page.close()


if __name__ == '__main__':
    source = Path(sys.argv[1]) if len(sys.argv) > 1 else ROOT/'dist'/VERSION/'Reprise.html'
    tracks = songs()
    with sync_playwright() as pw:
        browser = pw.chromium.launch(channel='msedge', args=['--mute-audio'])
        rendered(browser)
        for mobile in [False, True]:
            test(browser, source, tracks, mobile)
        browser.close()
