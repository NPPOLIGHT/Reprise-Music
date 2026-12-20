"""Check the AV3A Worker against the local decoder's continuous and seek output.

Usage: python -B tests/vivid_pcm.py /path/to/reprise_av3a.wasm /path/to/avs3a-rust [--full]
Use the checkout pinned in codec/av3a/build.py. Neither the module nor its
test recording is copied to the repository by this test.
"""
import argparse
import base64
import hashlib
import json
from pathlib import Path
import subprocess
from playwright.sync_api import sync_playwright
import vivid_fixtures as fixtures

ROOT = Path(__file__).resolve().parents[1]
BUNDLE = """
const result = require('esbuild').buildSync({
  entryPoints:['src/stream.ts'], platform:'browser', format:'iife',
  globalName:'streamTest', bundle:true, write:false, target:'chrome105'
})
process.stdout.write(result.outputFiles[0].text)
"""

FULL = """
const data=require('fs').readFileSync(0)
const wasmSize=Number(process.argv[1])
const codec=new WebAssembly.Instance(new WebAssembly.Module(data.subarray(0,wasmSize))).exports
const raw=data.subarray(wasmSize)
codec.set_mode?.(Number(process.argv[2]))
let energy=0, peak=0, clipped=0, n=0
for(let i=0;i<raw.length;i+=2415) {
  const ptr=codec.input()
  new Uint8Array(codec.memory.buffer,ptr,2415).set(raw.subarray(i,i+2415))
  if(codec.decode(2415)!==1024 || codec.channels()!==12 || codec.rate()!==44100)throw Error('bad frame')
  const out=codec.output()
  for(const x of new Float32Array(codec.memory.buffer,out,2048)){
    if(!Number.isFinite(x))throw Error('invalid PCM')
    if(Math.abs(x)>=1)clipped++
    peak=Math.max(peak,Math.abs(x))
    energy+=x*x
    n++
  }
}
console.log(JSON.stringify({peak,clipped,n,rms:Math.sqrt(energy/n)}))
"""

CHECK = """async ({raw, mp4, unit, sr, channels, mode})=>{
  const bytes = s=>Uint8Array.from(atob(s), c=>c.charCodeAt(0))
  const source=bytes(raw), file=bytes(mp4)
  const frames=source.length/unit, length=frames*1024
  const d=(await WebAssembly.instantiate(bytes(VIVID_WASM),{})).instance.exports
  d.set_mode?.(mode)
  function decode(a,b) {
    d.reset()
    const pcm=[new Float32Array(1024*(b-a)),new Float32Array(1024*(b-a))]
    for(let i=a;i<b;i++) {
      const ptr=d.input()
      new Uint8Array(d.memory.buffer,ptr,unit).set(source.subarray(i*unit,(i+1)*unit))
      if(d.decode(unit)!==1024 || d.rate()!==sr || d.channels()!==channels)throw Error('decode '+i)
      const out=d.output()
      for(let c=0;c<2;c++)
        pcm[c].set(new Float32Array(d.memory.buffer,out+c*4096,1024),1024*(i-a))
    }
    return pcm
  }
  const all=decode(0,frames)
  let clipped=0,peak=0,power=0
  for(const ch of all)for(const v of ch) {
    if(!Number.isFinite(v))throw Error('invalid PCM')
    peak=Math.max(peak,Math.abs(v))
    if(Math.abs(v)>=1)clipped++
    power+=v*v
  }
  const open=()=>streamTest.PagedAudio.open({
    size:file.length,kind:'M4A',read:async(a,b)=>file.slice(a,b)
  }, new AbortController().signal)
  const measure=()=>({n:0,changed:0,max:0,energy:0})
  const compare=(buffer,ref,offset,metric)=>{
    for(let c=0;c<2;c++) {
      const data=buffer.getChannelData(c)
      for(let i=0;i<data.length;i++) {
        const err=data[i]-ref[c][offset+i]
        if(!Number.isFinite(err))throw Error('invalid PCM output')
        if(err)metric.changed++
        metric.max=Math.max(metric.max,Math.abs(err))
        metric.energy+=err*err
        metric.n++
      }
    }
  }
  const regular=measure(), seek=measure(), sameReset=measure()
  const song=await open()
  if(song.length!==length || song.sampleRate!==sr || song.vividChannels!==channels)
    throw Error('container / frame mismatch')
  if (d.render_mode && d.render_mode()!==(channels===2?0:mode))throw Error('render mode')
  const page=song.block
  // Cover all samples using arbitrary cuts across page boundaries.
  let at=0
  while(at<length) {
    const n=Math.min(length-at,at===0?page-1777:page+33)
    compare(await song.read(at,n),all,at,regular)
    at+=n
  }
  song.dispose()
  // Independent seeks leave no pages cached near the requested offsets.
  // Compare both with unbroken playback and the codec's own pre-roll path.
  const around=await open()
  const pre=Math.ceil(sr*.14/1024)
  for(const index of [12,5,9,2]) {
    const start=index*page+405
    const n=page+2247
    const part=await around.read(start,n)
    const begin=index*page/1024-pre
    const reference=decode(begin,Math.ceil((start+n)/1024))
    compare(part,reference,start-begin*1024,sameReset)
    compare(part,all,start,seek)
  }
  around.dispose()
  return {length,channels,sr,peak,clipped,rms:Math.sqrt(power/(2*length)),
          regular,seek,sameReset}
}"""


def b64(data):
    return base64.b64encode(data).decode('ascii')


def check(browser, code, wasm, source, full, mode):
    fixtures.source = source
    raw = (source/'tests/fixtures/test.av3a').read_bytes()
    assert hashlib.sha256(raw).hexdigest() == 'e8648fe7a67fdafe94bf6d9653d510a6f6a574aa293a24e29e8fc257d6e01574'
    if full:
        result = subprocess.check_output(['node', '-e', FULL, str(len(wasm)),str(mode)], input=wasm+raw)
        stats = json.loads(result)
        print('Full MC:', stats, flush=True)
        assert stats['n'] == len(raw)//2415*2048 and stats['clipped'] == 0
    worker = (ROOT/'codec/av3a/worker.js').read_text(encoding='utf8')
    for data, size, rate, channels in [
            (raw[2415*2288:2415*(2288+525)], 2415, 44100, 12),
            (fixtures.synthetic()*525, 171, 48000, 2)]:
        page = browser.new_page()
        # Give preferences an isolated origin, with no external network.
        page.route('https://pcm.invalid/**',lambda r:r.fulfill(body='<html></html>',content_type='text/html'))
        page.goto('https://pcm.invalid/')
        page.evaluate("mode=>localStorage.setItem('reprise.vivid.output.v1',String(mode))",mode)
        page.evaluate('o=>Object.assign(window,o) && true', dict(VIVID_WORKER=worker, VIVID_WASM=b64(wasm)))
        page.add_script_tag(content=code)
        fixtures.checked(data, size)
        packed = fixtures.mux(data, size, rate, 2, late=True, wide=True, pad=3)
        report = page.evaluate(CHECK, dict(raw=b64(data), mp4=b64(packed), unit=size, sr=rate, channels=channels, mode=mode))
        print(json.dumps(report), flush=True)
        assert report['regular']['n'] == 2 * report['length']
        assert report['regular']['changed'] == report['sameReset']['changed'] == 0
        assert report['rms'] > 0 and report['clipped'] == 0
        assert report['sameReset']['n'] == report['seek']['n'] > 0
        page.close()


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('wasm', type=Path)
    parser.add_argument('source', type=Path)
    parser.add_argument('--full', action='store_true')
    parser.add_argument('--mode',type=int,choices=[0,1,2,3],default=1)
    args = parser.parse_args()
    wasm = args.wasm.read_bytes()
    code = subprocess.check_output(['node', '-e', BUNDLE], cwd=ROOT).decode('utf8')
    with sync_playwright() as pw:
        edge = pw.chromium.launch(channel='msedge', headless=True, args=['--mute-audio'])
        try:
            check(edge, code, wasm, args.source, args.full, args.mode)
        finally:
            edge.close()
