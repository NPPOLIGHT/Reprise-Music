"""Render the real master volume graph in Edge without a UI, microphone or speakers."""
from pathlib import Path
import json
import math
import subprocess

from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parents[1]


def bundle():
    js = """
        import {buildSync} from 'esbuild'
        const result=buildSync({entryPoints:['src/output-boost.ts'],bundle:true,write:false,
                                format:'iife',globalName:'master'})
        process.stdout.write(result.outputFiles[0].text)
    """
    script = subprocess.check_output(['node', '--input-type=module', '-e', js], cwd=ROOT)
    limiter = (ROOT / 'src/output-limiter.js').read_text('utf8')
    return f'const REPRISE_LIMITER={json.dumps(limiter)};\n' + script.decode('utf8')


RENDER = """async ({rate,mode,slider})=>{
    const ctx=new OfflineAudioContext(2,Math.ceil(rate*.76),rate)
    let pending, attempted=false
    if(mode==='missing')Object.defineProperty(ctx,'audioWorklet',{value:undefined})
    else {
        const add=ctx.audioWorklet.addModule.bind(ctx.audioWorklet)
        ctx.audioWorklet.addModule=url=>{
            attempted=true
            pending=mode==='rejected'?Promise.reject(Error('unsupported')):add(url)
            return pending
        }
    }
    const gain=ctx.createGain()
    const volume=master.volumeControl(ctx,gain,ctx.destination)
    const data=ctx.createBuffer(2,ctx.length,rate)
    const a=data.getChannelData(0), b=data.getChannelData(1)
    const edge=Math.ceil(rate*.27/128)*128
    for(let i=0;i<data.length;i++){
        const v=Math.sin(Math.PI*i/16)
        if(i<rate*.45){
            a[i]=v*(i<rate*.30?.08:.997)
            b[i]=-a[i]*.3
        }else{
            b[i]=v*.997
            a[i]=-b[i]*.3
        }
    }
    // Near-full-scale peaks in opposite channels on both sides of a render boundary.
    b[edge-1]=-.999
    a[edge]=.999
    const src=ctx.createBufferSource()
    src.buffer=data
    src.connect(gain)
    src.start()
    // Two fast slider reversals exercise loading and cancellation before playback.
    for(const v of slider)volume(v/100)
    // Wait for the production module and the following graph connections before
    // allowing the offline clock to advance. No wall-clock delay is assumed.
    if(pending){
        await pending.catch(()=>{})
        await new Promise(resolve=>setTimeout(resolve,0))
    }
    const out=await ctx.startRendering()
    const l=out.getChannelData(0),r=out.getChannelData(1)
    let quiet=0,loudL=0,loudR=0,peak=0,ratioError=0
    for(let i=Math.ceil(rate*.20);i<out.length;i++){
        if(!Number.isFinite(l[i])||!Number.isFinite(r[i]))throw Error('non-finite PCM')
        peak=Math.max(peak,Math.abs(l[i]),Math.abs(r[i]))
        if(i<rate*.24)quiet=Math.max(quiet,Math.abs(l[i]))
        if(i>rate*.33 && i<rate*.42){
            loudL=Math.max(loudL,Math.abs(l[i]))
            ratioError=Math.max(ratioError,Math.abs(.3*l[i]+r[i]))
        }
        if(i>rate*.55 && i<rate*.72){
            loudR=Math.max(loudR,Math.abs(r[i]))
            ratioError=Math.max(ratioError,Math.abs(.3*r[i]+l[i]))
        }
    }
    return {gain:quiet/.08,loudL,loudR,peak,ratioError,attempted}
}"""


def check(page, rate, mode):
    levels = [0, 1, 10, 30, 50, 60, 61, 75, 90, 100, 101, 125, 150, 175, 200]
    gains = {}
    for slider in [[level] for level in levels] + [[200, 25, 75], [200, 61, 0], [0, 200, 100], [200, 100, 200]]:
        v = slider[-1]
        result = page.evaluate(RENDER, dict(rate=rate, mode=mode, slider=slider))
        info = rate, mode, slider, result
        actual = result['gain']
        assert result['ratioError'] < 1e-6, info
        if v == 0:
            assert result['peak'] < 1e-6, info
        if mode == 'native':
            assert result['peak'] <= .96001, info
            if v >= 61:
                assert result['attempted'], info
                for peak in ('loudL', 'loudR'):
                    assert .959 < result[peak] <= .96001, info
            if v > 100:
                assert abs(20*math.log10(actual)-4-.12*(v-100)) < .01, info
            elif v >= 60:
                assert abs(20*math.log10(actual/(v/100))-4) < .01, info
            elif v == 30:
                assert abs(20*math.log10(actual/.3)-2) < .01, info
            elif v == 1:
                assert abs(actual-.01) < .00001, info
        else:
            assert result['peak'] <= 1 and actual <= 1.00001, info
            if v >= 100:
                assert result['attempted'] == (mode == 'rejected'), info
                assert abs(actual-1) < .00001, info
        if len(slider) == 1:
            gains[v] = actual
        else:
            assert abs(gains[v]-actual) < .00001, info
    assert all(gains[a] < gains[b] for a, b in zip(levels, levels[1:]) if mode=="native" or a<100), gains
    print(rate, mode, 'gain', {k: round(v, 5) for k, v in gains.items()}, flush=True)


def run():
    with sync_playwright() as pw:
        browser = pw.chromium.launch(channel='msedge', args=['--mute-audio'])
        page = browser.new_page()
        page.route('**/*', lambda route: route.fulfill(body='<html></html>', content_type='text/html'))
        page.goto('https://offline.invalid/')
        page.add_script_tag(content=bundle())
        for rate in (44100, 48000, 96000):
            check(page, rate, 'native')
        for fallback in ('missing', 'rejected'):
            check(page, 48000, fallback)
        browser.close()


if __name__ == '__main__':
    run()
