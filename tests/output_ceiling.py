"""Offline stress test. No real destination, media files or recording permissions.

Run python -X utf8 -B tests/output_ceiling.py with Edge, Playwright, scipy,
numpy and the project's Node modules installed. JSON metrics go to stdout.
"""
import base64
import json
from pathlib import Path
import subprocess

import numpy as np
from playwright.sync_api import sync_playwright
from scipy.signal import resample_poly

ROOT = Path(__file__).resolve().parents[1]
BUNDLE = """
import {build} from 'esbuild'
const source="export * from './src/speaker.ts';export * from './src/equalizer.ts';"
const r=await build({stdin:{contents:source,resolveDir:process.cwd()},
  write:false,bundle:true,globalName:'fx'})
process.stdout.write(r.outputFiles[0].text)
"""
RENDER = r"""async ({unit,route,rate,volume})=>{
  // Synthetic stereo *after* scene rendering. Keep both channels in [-1,1].
  const n=rate*2, ctx=new OfflineAudioContext(2,n,rate)
  const source=ctx.createBufferSource(), tau=2*Math.PI
  const buffer=source.buffer=ctx.createBuffer(2,n,rate)
  const l=buffer.getChannelData(0),r=buffer.getChannelData(1)
  for(let i=0;i<n;i++){
    const t=i/rate
    if(t<.1||t>=1.95)continue
    // Sustained bass, transient-rich stereo, asymmetric peaks and a
    // phase-shifted quarter-rate tone to expose inter-sample overshoots.
    if(t<.55){
      l[i]=r[i]=.97*Math.sin(tau*82*t)
    } else if(t<1.25){
      const u=(t-.55)%.14
      const kick=.67*Math.exp(-21*u)*Math.sin(tau*(87*u+1.4*(1-Math.exp(-57*u))))
      const harmony=.18*Math.sin(tau*330*t)
      const side=.14*Math.sin(tau*3279*t)*Math.exp(-3*u)
      l[i]=kick+harmony+side
      r[i]=kick+harmony-side
    } else if(t<1.55){
      const k=i%4096
      l[i]=k===127?1:.15*Math.sin(tau*181*t)
      r[i]=k===128?-1:.12*Math.sin(tau*450*t)
    } else {
      l[i]=r[i]=.94*(i%4<2?1:-1)
    }
  }
  const pre=source.connect(ctx.createGain())
  let last=pre,reserve=0,attack=0
  if(route==='headphones'){
    const curve=fx.headphoneCurve(Array(10).fill(0),'spatial')
    reserve=fx.curveReserve(ctx)(curve)
    pre.gain.value=10**(-reserve/20)
    for(const [i,value] of curve.entries()){
      const eq=ctx.createBiquadFilter()
      fx.configureFilter(eq,i,rate)
      eq.gain.value=value
      if(i===0)fx.spatialCentre(ctx,pre,eq).gain.value=.30
      last=last.connect(eq)
    }
    attack=2
  } else if(route==='phone'){
    const sum=pre.connect(ctx.createGain())
    fx.spatialCentre(ctx,pre,sum).gain.value=.17
    const profile=fx.speakerStage(ctx,sum)
    profile.set('wide',volume,true)
    last=profile.output
    reserve=2
    attack=2
  }
  // Windows flat external output with device enhancement off uses no EQ.
  const master=last.connect(ctx.createGain())
  master.gain.value=.96
  await ctx.audioWorklet.addModule('data:text/javascript;charset=utf-8,'+encodeURIComponent(unit))
  const limiter=new AudioWorkletNode(ctx,'reprise-output',{
    channelCount:2,channelCountMode:'explicit', outputChannelCount:[2],
    parameterData:{db:4+.12*(volume-100)-20*Math.log10(.96),
                   reserve:Math.min(reserve,2),attack}
  })
  master.connect(limiter).connect(ctx.destination)
  source.start()
  const out=await ctx.startRendering()
  return [0,1].map(c=>{
    const bytes=new Uint8Array(out.getChannelData(c).buffer)
    let s=''
    for(let i=0;i<bytes.length;i+=8192)s+=String.fromCharCode(...bytes.subarray(i,i+8192))
    return btoa(s)
  })
}"""


def variants():
    source = (ROOT / 'src/output-limiter.js').read_text('utf8')
    # Vary just the final guard in memory. Preserve the way the slider,
    # program budget, linked envelope and attack work in all three arms.
    rule = 'const safe=max>.96 ? .96/max : 1'
    assert source.count(rule) == 1
    return {'stock': source,
            'unity': source.replace(rule, 'const safe=max>1 ? 1/max : 1'),
            'bypass': source.replace(rule, 'const safe=1')}


def metrics(samples, rate):
    assert np.isfinite(samples).all() and samples.shape == (2, rate*2)
    peak = float(np.max(np.abs(samples)))
    # A diagnostic approximation only. Not a BS.1770 compliance meter.
    approx = resample_poly(samples.astype('float64'), 4, 1, axis=-1,
                           window=('kaiser', 8.6))
    def part(start, end):
        block = samples[:, round(rate*start):round(rate*end)]
        return round(float(np.max(np.abs(block))), 6)
    return dict(peak=round(peak, 7), count=int(np.count_nonzero(np.abs(samples)>1.000001)),
                over4=round(float(np.max(np.abs(approx))), 6),
                bass=part(.18, .5), beats=part(.58, 1.245), impulse=part(1.27, 1.54))


def main():
    bundle = subprocess.check_output(['node', '--input-type=module', '-e', BUNDLE],
                                     cwd=ROOT).decode('utf8')
    with sync_playwright() as pw:
        edge = pw.chromium.launch(channel='msedge', args=['--mute-audio'])
        page = edge.new_page()
        page.route('**/*', lambda req: req.fulfill(content_type='text/html', body='<!doctype html>'))
        page.goto('https://speaker.invalid/')
        page.add_script_tag(content=bundle)
        for route,rate in [('headphones',48000), ('phone',48000), ('external',96000)]:
            for volume in (100,200):
                result = {}
                for mode,unit in variants().items():
                    encoded = page.evaluate(RENDER, dict(unit=unit,route=route,
                                                         rate=rate,volume=volume))
                    audio = np.stack([np.frombuffer(base64.b64decode(b), '<f4') for b in encoded])
                    result[mode] = metrics(audio, rate)
                print(json.dumps(dict(route=route, rate=rate, volume=volume, **result)),
                      flush=True)
                assert .80 < result['stock']['peak'] <= .96001
                assert result['stock']['count'] == result['unity']['count'] == 0
                assert result['unity']['peak'] <= 1.00001
                if volume == 200:
                    assert result['bypass']['count'] > 0
        edge.close()


if __name__ == '__main__':
    main()
