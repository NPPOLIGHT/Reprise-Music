"""Offline stereo PCM regression for Transport, including its real meter worker.

Run python -X utf8 -B tests/gain_transition.py with Edge and Playwright.
"""
from pathlib import Path
import subprocess

from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parents[1]


def transport_script():
    # Only hide the visualizer. Use the shipped scheduling, normalization,
    # EQ and output graph, with no live audio device or external media.
    js = """
    import {buildSync} from 'esbuild'
    const bundle=(name,options)=>buildSync({
        entryPoints:['src/'+name+'.ts'],bundle:true,write:false,platform:'browser',
        target:'chrome105', ...options
    }).outputFiles[0].text
    const worker=bundle('worker',{format:'iife'})
    const app=bundle('transport',{format:'cjs',external:['./motion.ts']})
    process.stdout.write('const ANALYSIS_WORKER='+JSON.stringify(worker)+';'+app)
    """
    return subprocess.check_output(['node', '--input-type=module', '-e', js], cwd=ROOT).decode('utf8')


RENDER = """async ({rate,mode})=>{
    localStorage.clear()
    const ctx=new OfflineAudioContext(2,Math.ceil(rate*1.25),rate)
    // Transport normally wakes a real device. This offline clock must
    // advance only after all actions at the suspended boundary are queued.
    const resume=ctx.resume.bind(ctx)
    ctx.resume=async()=>{}
    const t=new module.exports.Transport(ctx,()=>{},()=>{})
    const song=ctx.createBuffer(2,rate*2,rate)
    const key=name=>'reprise.loudness.v1.'+[name,'',rate,2,song.length].join(':')
    const save=(name,lufs,peak)=>localStorage.setItem(key(name),JSON.stringify({lufs,peak}))
    const events=[]
    const at=(time,action)=>events.push([ctx.suspend(time),action])
    const first=song.getChannelData(0), second=song.getChannelData(1)
    const manual=mode==='manual', eq=mode==='eq', cold=mode==='pending'
    // DC left exposes gain discontinuities. Right encodes the playhead in
    // four amplitude ranges, so silence or a failed seek cannot pass.
    first.fill(.50)
    for(let i=0;i<second.length;i++) {
        const v=i<rate*.16?.57:i<rate*.31?.73:i<rate*.44?.66:.82
        second[i]=manual?-.25:(i%64<32?v:-v)
    }
    const tone=(i,ch)=>.7*Math.sin(2*Math.PI*(ch?100:1000)*i/rate)
    if(eq)for(let i=0;i<song.length;i++) {
        first[i]=tone(i,0)
        second[i]=tone(i,1)
    }
    const loop={a:Math.round(.10*rate),b:Math.round(.40*rate),fade:0}
    let adjustment=10**(-6/20), switchFrame=0
    t.setNormalize(!eq)
    if(!cold)save('song',-4,.90)
    t.setVolume(eq?1:.80)
    t.load(song,undefined,'song')
    if(eq) {
        const boost=db=>t.setEQ([0,0,db,0,0])
        at(.10,()=>boost(12))
        at(.30,()=>boost(0))
        at(.31,()=>boost(12))
        at(.50,()=>boost(0))
    } else if(manual){
        at(.09,()=>t.setVolume(.2))
        at(.10,()=>t.setVolume(.7))
        at(.24,()=>t.setVolume(.4))
        at(.39,()=>t.setNormalize(false))
        at(.55,()=>t.setNormalize(true))
        at(.72,()=>t.setVolume(0))
        at(.90,()=>t.setVolume(1))
    } else {
        at(.09,async()=>{
            if(cold) {
                // Wait for the real background result while still playing.
                // It must not be committed by seek, configure or preview.
                await new Promise((resolve,reject)=>{
                    const timeout=setTimeout(()=>reject(Error('meter did not finish')),6000)
                    const read=()=>{
                        const record=JSON.parse(localStorage.getItem(key('song')))
                        if(!record)return
                        adjustment=record.lufs>-7 ? 10**((-10-record.lufs)/20) : 1
                        clearTimeout(timeout)
                        resolve()
                    }
                    t.onNormalizationChange=read
                    read()
                })
            }
            t.seek(Math.round(.60*rate))
        })
        at(.20,()=>t.configure(loop))
        at(.65,()=>t.preview(loop))
        at(.80,()=>{
            if(!t.previewing)throw Error('missing preview')
            t.stopPreview()
        })
        at(.90,()=>{t.pause();t.play()})
        at(1.03,()=>{
            switchFrame=Math.round(ctx.currentTime*rate)
            const other=ctx.createBuffer(2,song.length,rate)
            other.getChannelData(0).fill(-.31)
            other.getChannelData(1).fill(.15)
            if(!cold)save('other',-24,.31)
            t.onNormalizationChange=undefined
            t.load(other,undefined,'other')
            t.play()
        })
    }
    t.play()
    const render=ctx.startRendering()
    for(const [stop,action] of events) {
        await stop
        await action()
        await resume()
    }
    const out=await render
    const a=out.getChannelData(0),b=out.getChannelData(1)
    let peak=0,step=0,error=0,releaseRise=0
    for(let i=0;i<a.length;i++) {
        peak=Math.max(peak,Math.abs(a[i]),Math.abs(b[i]))
        if(i>.03*rate)step=Math.max(step,Math.abs(a[i]-a[i-1]))
    }
    const check=(from,to,gain,left,right)=>{
        for(let i=Math.ceil(from*rate);i<to*rate;i++) {
            error=Math.max(error,Math.abs(a[i]-left*gain),
                Math.abs((manual?b[i]:Math.abs(b[i]))-right*gain))
        }
    }
    if(eq) {
        // The 1 kHz boost is accompanied by fixed preamp headroom.
        // Only the off-band 100 Hz tone should end up much quieter.
        let center=0,other=0,restored=0
        for(let i=0;i<a.length;i++) {
            if(i>.22*rate && i<.28*rate) {
                center=Math.max(center,Math.abs(a[i]))
                other=Math.max(other,Math.abs(b[i]))
            }
            if(i>.9*rate)restored=Math.max(restored,Math.abs(b[i]))
        }
        return {peak,step,center,other,restored,adjustment,error,releaseRise}
    }
    if(manual) {
        for(const [time,gain] of [[.05,.8*adjustment],[.215,.7*adjustment],
              [.365,.4*adjustment],[.52,.4],[.68,.4*adjustment],[.86,0],[1.04,adjustment]])
            check(time,time+.012,gain,.5,-.25)
    } else {
        const live=.8*(cold?1:adjustment)
        check(.03,.075,live,.5,.57)
        check(.125,.18,live,.5,.82) // seek beyond B
        check(.29,.34,live,.5,.73)  // loop entered at A
        check(.58,.63,live,.5,.73)  // after a full B -> A return
        check(.69,.74,live,.5,.57)  // preview
        check(.83,.845,live,.5,.73) // restored playhead
        check(.95,.97,.8*adjustment,.5,.66)
        check(1,1.01,.8*adjustment,.5,.57)
        check(1.06,1.22,.8,-.31,.15)
        for(let i=switchFrame;i<switchFrame+.006*rate;i++)
            releaseRise=Math.max(releaseRise,a[i]-a[i-1])
    }
    t.load() // Abort any deferred measurement of the final cold track.
    return {peak,step,error,releaseRise,adjustment}
}"""


def run():
    with sync_playwright() as pw:
        browser = pw.chromium.launch(channel='msedge', headless=True, args=['--mute-audio'])
        page = browser.new_page()
        page.route('**/*', lambda r: r.fulfill(body='<!doctype html>', content_type='text/html'))
        page.goto('https://offline.invalid/')
        page.add_script_tag(content="""
            const module={exports:{}}
            const require=id=>{
                if(id!=='./motion.ts')throw Error('unexpected import '+id)
                return {connectMotion:()=>()=>{}}
            }
        """ + transport_script())
        for rate in (44100, 48000, 96000):
            for mode in ('manual', 'cached', 'pending', 'eq'):
                result = page.evaluate(RENDER, dict(rate=rate, mode=mode))
                print(rate, mode, result, flush=True)
                assert 0 < result['adjustment'] < .9 and result['peak'] < 1, result
                if mode == 'eq':
                    assert .68 < result['center'] < .71 and .16 < result['other'] < .20, result
                    assert .69 < result['restored'] < .71 and result['step'] < .12, result
                elif mode == 'manual':
                    assert result['step'] < .001 and result['error'] < 1e-5, result
                else:
                    # At 44.1 kHz the left DC level can move at most .4 over
                    # the 6 ms release. A jump to near silence is a failure.
                    assert result['error'] < 1e-5 and result['releaseRise'] < 1e-5, result
                    assert result['step'] < .002, result
        browser.close()


if __name__ == '__main__':
    run()
