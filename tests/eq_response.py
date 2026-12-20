"""Cross-check the sparse production headroom estimate against a dense sweep."""
from pathlib import Path
from playwright.sync_api import sync_playwright
import subprocess

ROOT=Path(__file__).resolve().parents[1]
CHECK="""rate=>{
    const ctx=new OfflineAudioContext(2,1024,rate), probe=ctx.createBiquadFilter()
    const reserve=eq.curveReserve(ctx)
    const hz=Float32Array.from({length:16385},(_,i)=>i*rate/32768)
    const mag=new Float32Array(hz.length), phase=new Float32Array(hz.length)
    const test=curve=>{
        const expected=new Float64Array(hz.length)
        curve.forEach((gain,i)=>{
            if(!gain)return
            eq.configureFilter(probe,i,rate)
            probe.gain.value=gain
            probe.getFrequencyResponse(hz,mag,phase)
            for(let j=0;j<hz.length;j++)expected[j]+=20*Math.log10(mag[j])
        })
        const peak=Math.max(0,...expected)
        const headroom=reserve(curve)
        if(!Number.isFinite(headroom+peak)||headroom+.005<peak)throw Error(JSON.stringify({rate,curve,headroom,peak}))
        return {headroom,peak}
    }
    const all=test(Array(10).fill(3))
    test(Array(10).fill(12))
    test([6,6,0,0,0,0,0,0,0,0])
    test([6,0,0,0,0,0,0,0,0,6])
    for(let k=0;k<10;k++){
        const values=Array(10).fill(0)
        values[k]=11.5
        if(test(values).headroom!==11.5)throw Error('single band')
    }
    for(let k=0;k<40;k++)test(Array.from({length:10},(_,i)=>
        ((k*37+i*13+k*i*3)%49)*.5-12))
    const baseline=reserve([1,4,0,-2,3])
    const flat=reserve(Array(10).fill(0))
    return {all,baseline,flat}
}"""
if __name__=='__main__':
    code=subprocess.check_output(['node','-e',"""
      process.stdout.write(require('esbuild').buildSync({entryPoints:['src/equalizer.ts'],
          format:'iife',globalName:'eq',bundle:true,write:false}).outputFiles[0].text)
    """],cwd=ROOT).decode('utf8')
    with sync_playwright() as pw:
        b=pw.chromium.launch(channel='msedge',args=['--mute-audio'])
        p=b.new_page()
        p.add_script_tag(content=code)
        for rate in [44100,48000,96000]:
            values=p.evaluate(CHECK,rate)
            print(rate,values,flush=True)
            assert values['flat']==0 and values['baseline']==8
            assert 3<values['all']['headroom']<8
        b.close()
