"""Import the same local audio as MP3 and FLAC. Cache tests use no external media."""
from hashlib import sha256
from io import BytesIO
import json
from pathlib import Path
import sys

from playwright.sync_api import sync_playwright, expect
import soundfile

ROOT=Path(__file__).resolve().parents[1]
VERSION=json.loads((ROOT/'package.json').read_text('utf-8'))['version']
PROBE="""
const logs=window.probe={jobs:0,decodes:0,starts:[]}
const post=Worker.prototype.postMessage
Worker.prototype.postMessage=function(data,...args){
  if(data?.samples instanceof Float32Array){
    logs.jobs++
    if(window.stallNext){
      window.stallNext=false
      window.releaseReview=()=>post.call(this,data,...args)
      return
    }
  }
  return post.call(this,data,...args)
}
const decode=BaseAudioContext.prototype.decodeAudioData
BaseAudioContext.prototype.decodeAudioData=function(...args){
  // Output-rate conversion consumes short in-memory float WAV windows.
  // Count only source decodes, independently of the machine's output rate.
  const h=new DataView(args[0])
  if(h.byteLength<44||h.getUint32(0)!==0x52494646||h.getUint16(20,true)!==3)logs.decodes++
  return decode.apply(this,args)
}
const start=AudioBufferSourceNode.prototype.start
const ids=new WeakMap()
let seq=0
const read=AudioBuffer.prototype.getChannelData
AudioBuffer.prototype.getChannelData=function(i){
  if(this.duration===4&&i===0&&!logs.starts.length&&!logs.raw)logs.raw=this
  return read.call(this,i)
}
AudioBufferSourceNode.prototype.start=function(...args){
  if(!ids.has(this.buffer))ids.set(this.buffer,++seq)
  const buffer=args[1]>0&&this.buffer.duration<.5&&logs.raw?logs.raw:this.buffer
  if(!ids.has(buffer))ids.set(buffer,++seq)
  logs.starts.push({id:ids.get(buffer),seconds:buffer.duration})
  return start.apply(this,args)
}
"""

def fixtures():
    original=ROOT/'assets/tide.mp3'
    y,rate=soundfile.read(original)
    sink=BytesIO()
    soundfile.write(sink,y,rate,format='FLAC')
    return [
        dict(name='A.mp3',mimeType='audio/mpeg',buffer=original.read_bytes()),
        dict(name='B.flac',mimeType='audio/flac',buffer=sink.getvalue())
    ]

def verify(p,files):
    a,b=['reprise.v1.'+sha256(f['buffer']).hexdigest() for f in files]
    def ready():
        p.locator('#dock[aria-busy=false]').wait_for()
    def choose(key,playing=True):
        if playing:
            p.evaluate('probe.raw=null;probe.starts=[]')
            p.locator('#songs li[data-id="'+key+'"] .songButton').click()
        expect(p.locator('#songs li.current')).to_have_attribute('data-id',key)
        ready()
        if playing:
            p.wait_for_function('()=>probe.starts.length>0')
            return p.evaluate('probe.starts[0]')
    ready()
    p.evaluate("""key=>{
        const custom={name:'saved',rate:48000,selection:{a:96000,b:2400000,fade:2400}}
        localStorage.setItem(key,JSON.stringify({selected:'saved',shift:0,presets:[custom]}))
    }""",b)
    p.locator('#files').set_input_files(files)
    choose(a,False)
    first=choose(a)
    assert first['seconds']>60
    # Standard playback performs no background review. Even when the worker
    # is blocked, the editor and its controls remain available.
    assert p.evaluate('[probe.jobs,probe.decodes]')==[0,1]
    p.evaluate('window.stallNext=true')
    p.locator('#customize').click()
    p.wait_for_function('()=>typeof window.releaseReview==="function"')
    expect(p.locator('#choiceText')).to_have_text('自动选点中')
    expect(p.locator('#a')).to_be_editable()
    p.evaluate('window.releaseReview()')
    expect(p.locator('#choiceText')).to_have_text('自动匹配')
    p.locator('#cancel').click()
    baseline=p.evaluate('[probe.jobs,probe.decodes]')
    assert baseline==[1,1],baseline
    head=choose(b)
    assert head['seconds']==4
    p.wait_for_timeout(350)
    assert p.evaluate('[probe.jobs,probe.decodes]')==baseline
    assert choose(a)==first
    assert choose(b)==head
    assert p.evaluate('[probe.jobs,probe.decodes]')==baseline

    # A migration back to automatic starts just one review, shared by the editor.
    p.evaluate("""key=>{
        localStorage.removeItem(key)
        window.dispatchEvent(new Event('reprise-settings'))
    }""",b)
    p.locator('#customize').click()
    expect(p.locator('#choiceText')).to_have_text('自动匹配')
    assert p.evaluate('probe.jobs')==2
    p.locator('#cancel').click()
    choose(a)
    choose(b)
    p.locator('#customize').click()
    expect(p.locator('#choiceText')).to_have_text('自动匹配')
    assert p.evaluate('probe.jobs')==2
    p.locator('#cancel').click()
    p.locator('#play').click()

    # Page restart drops PCM. Only peaks and verified automatic choices persist.
    p.reload()
    ready()
    p.locator('#files').set_input_files(files)
    choose(b,False)
    choose(a)
    choose(b)
    p.locator('#customize').click()
    expect(p.locator('#choiceText')).to_have_text('自动匹配')
    assert p.evaluate('[probe.jobs,probe.decodes]')==[0,1]
    p.locator('#cancel').click()
    p.locator('#play').click()

    # Synchronous IndexedDB failures must not disable automatic analysis.
    p.add_init_script("""
      const open=IDBFactory.prototype.open
      IDBFactory.prototype.open=function(name,...args){
        if(name==='reprise-analysis')throw new DOMException('denied','SecurityError')
        return open.call(this,name,...args)
      }
    """)
    p.reload()
    ready()
    p.locator('#files').set_input_files(files)
    choose(a)
    p.locator('#customize').click()
    expect(p.locator('#choiceText')).to_have_text('自动匹配')
    assert p.evaluate('probe.jobs')==1
    print('MP3 and FLAC reuse PCM, manual playback skips analysis, restart and storage denial passed')

def main():
    source=ROOT/(sys.argv[1] if len(sys.argv)>1 else 'dist/'+VERSION+'/Reprise.html')
    with sync_playwright() as pw:
        browser=pw.chromium.launch(channel='msedge',headless=True,args=['--mute-audio'])
        p=browser.new_page()
        errors=[]
        p.on('pageerror',lambda e:errors.append(str(e)))
        p.on('request',lambda req:errors.append(req.url) if req.url.startswith(('http://','https://')) else None)
        p.add_init_script(PROBE)
        p.set_default_timeout(12000)
        p.goto(source.resolve().as_uri())
        verify(p,fixtures())
        assert not errors,errors
        browser.close()

if __name__=='__main__':
    main()
