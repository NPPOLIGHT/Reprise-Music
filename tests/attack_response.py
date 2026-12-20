"""Render the actual lookahead processor on deterministic mixed drum/string attacks."""
from playwright.sync_api import sync_playwright
from master_volume import bundle

PROBE = """async ({rate,mode,vol,kind})=>{
  const ctx=new OfflineAudioContext(2,Math.ceil(4.6*rate),rate)
  let loading
  const add=ctx.audioWorklet.addModule.bind(ctx.audioWorklet)
  ctx.audioWorklet.addModule=url=>loading=add(url)
  const node=ctx.createGain()
  const set=master.volumeControl(ctx,node,ctx.destination)
  set(vol/100)
  set.setAttack(mode)
  const signal=ctx.createBuffer(2,ctx.length,rate)
  const a=signal.getChannelData(0), b=signal.getChannelData(1)
  const tau=2*Math.PI
  const sine=t=>Math.sin(tau*t)
  let peakIn=0
  for(let i=0;i<ctx.length;i++){
    const t=i/rate,u=(t-.6)%.32
    const bed=.09*sine(98*t)+.06*sine(196*t)+.05*sine(246.94*t)+.045*sine(329.63*t)
    let hit=0
    if(kind!=='steady' && u>=0 && t>=.6 && t<3.8){
      const bass=.83*sine(52*u+3.6*(1-Math.exp(-u/.025)))*Math.exp(-u/.078)
      const tap=.14*(sine(2381*u)+sine(3493*u))*Math.exp(-u/.006)
      let chord=0
      for(const hz of [164.81,246.94,329.63])
        for(let k=1;k<=16;k++)
          chord+=.14*Math.cos(tau*hz*k*u)*Math.exp(-u*(4+2.8*k))/k**.87
      hit=(1-Math.exp(-u/.00028))*(kind==='kick'?bass+tap:chord+tap)
    }
    a[i]=bed+hit
    peakIn=Math.max(peakIn,Math.abs(a[i]))
  }
  for(let i=0;i<ctx.length;i++){
    if(kind==='steady'){
      // Two sustained tones well below the ceiling even at 200%.
      a[i]=.09*sine(50*i/rate)
      b[i]=.04*sine(3000*i/rate)
    }else{
      a[i]*=.94/peakIn
      b[i]=-.37*a[i]
    }
  }
  const voice=ctx.createBufferSource()
  voice.buffer=signal
  voice.connect(node)
  voice.start()
  if(loading){await loading;await new Promise(done=>setTimeout(done,0))}
  const buffer=await ctx.startRendering()
  const l=buffer.getChannelData(0),r=buffer.getChannelData(1)
  const first=loading?Math.ceil(rate*.004):0
  let peak=0,err=0
  if(kind==='steady'){
    const target=vol===200 ? 10**.8 : .75*10**.2
    for(let i=rate*2;i<ctx.length;i++){
      err=Math.max(err,Math.abs(l[i]-target*a[i-first]),Math.abs(r[i]-target*b[i-first]))
    }
    return {err}
  }
  for(let i=0;i<ctx.length;i++){
    peak=Math.max(peak,Math.abs(l[i]),Math.abs(r[i]))
    err=Math.max(err,Math.abs(r[i]+.37*l[i]))
  }
  function rms(start,end) {
    let sum=0,count=0
    for(let j=0;j<10;j++){
      const at=Math.round(rate*(.6+.32*j))+first
      for(let i=Math.round(start*rate);i<Math.round(end*rate);i++){
        sum+=l[at+i]**2
        count++
      }
    }
    return 10*Math.log10(sum/count)
  }
  return {contrast:rms(0,.018)-rms(.07,.15), initial:rms(0,.018),peak,err}
}"""

def probe():
    with sync_playwright() as pw:
        browser = pw.chromium.launch(channel='msedge',args=['--mute-audio'])
        page = browser.new_page()
        page.route('**/*',lambda r:r.fulfill(body='<html></html>',content_type='text/html'))
        page.goto('https://offline.invalid/')
        page.add_script_tag(content=bundle())
        for rate in (44100,48000,96000):
            for vol in (55,75,100,150,200):
                for kind in ('kick','pick'):
                    values=[]
                    for mode in range(3):
                        data=page.evaluate(PROBE,dict(rate=rate,mode=mode,vol=vol,kind=kind))
                        assert data['peak']<=.96001 and data['err']<1.e-6, data
                        values.append(data['contrast'])
                    off,natural,vivid=values
                    assert off+.2 < natural < vivid-.2, (rate,vol,kind,values)
                    assert vivid-off > (.5 if kind=='kick' else 1.9), values
                    print(rate, vol, kind, *(round(n,2) for n in values), flush=True)
            for vol in (75,200):
                steady=page.evaluate(PROBE,dict(rate=rate,mode=2,vol=vol,kind='steady'))
                assert steady['err']<1e-6, steady
                print('steady',rate,vol,steady)
        browser.close()

if __name__=='__main__':
    probe()
