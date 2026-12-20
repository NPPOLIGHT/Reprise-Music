"""Prism slider registration and transient response on the packaged page."""
import io
import json
import sys
from pathlib import Path

import numpy as np
from PIL import Image
from playwright.sync_api import sync_playwright
from local_fixture import seed

root=Path(__file__).resolve().parents[1]
version=json.loads((root/'package.json').read_text('utf8'))['version']
page=root/(sys.argv[1] if len(sys.argv)>1 else f'dist/{version}/Reprise.html')

def test_thumb(b,doc,mobile,scale):
    p=b.new_page(viewport=dict(width=390 if mobile else 1400,height=820),has_touch=mobile,is_mobile=mobile,device_scale_factor=scale)
    p.goto(doc.resolve().as_uri())
    p.locator('#dock[aria-busy=false]').wait_for()
    p.evaluate("""() => {
  document.body.classList.toggle('expanded',true)
  const rail=document.getElementById('progress')
  rail.disabled=false
  rail.max='10000'
  rail.step=1
 }""")
    p.add_style_tag(content="""#dock #progress {height:40px!important;width:314px!important}
 #dock #progress::-webkit-slider-runnable-track{background:#111!important}
 #progress:focus{outline:0}
 .timeline, .timeline .railSlot, #dock .centerControls {background:#111!important}
 .timeline .rimWindow {display:none!important}
 #dock, #dock *{opacity:1!important}
 *{animation:none!important;transition:none!important}
 """)
    p.wait_for_timeout(200)
    p.mouse.move(0,0)
    rail=p.locator('#progress')
    dif=[]
    for i in range(20):
        rail.evaluate("(el,n)=>el.value=String(n)",4000+i*8)
        box=rail.bounding_box()
        pic=Image.open(io.BytesIO(p.screenshot(clip=dict(x=box['x']+95,y=box['y'],width=70,height=box['height'])))).convert('RGB')
        z=np.asarray(pic,dtype='float64')
        # Contour of the light disc by blue channel and centroid of violet ink
        # (green channel deficit). Dark surroundings are deliberately neutral.
        ys,xs=np.where(z[:,:,2]>139)
        if not len(xs):raise AssertionError((box,scale,z.max()))
        ix=(xs.min()+xs.max())/2;iy=(ys.min()+ys.max())/2
        y,x=np.ogrid[:z.shape[0],:z.shape[1]]
        ink=np.maximum(z[:,:,2]-z[:,:,1]-4,0)
        ink[((x-ix)**2+(y-iy)**2)>(scale*(8 if mobile else 7))**2]=0
        if ink.sum()<=0:raise AssertionError((box,scale,z.max()))
        cx=(x*ink).sum()/ink.sum();cy=(y*ink).sum()/ink.sum()
        dif.append((cx-ix,cy-iy))

    p.close()
    d=np.array(dif)
    print(doc.name,scale,mobile,'median=',np.median(d,axis=0).round(2),'span=',np.ptp(d,axis=0).round(2),'max abs=',np.max(np.abs(d),axis=0).round(2),'sigma=',np.std(d,axis=0).round(2),flush=True)
    # Anti-aliasing at fractional DPR can move either estimate slightly.
    assert np.max(np.abs(d))<.58 and np.ptp(d[:,0])<.75,d

def pulse(b,doc):
    p=b.new_page(viewport=dict(width=390,height=820),has_touch=True,is_mobile=True,device_scale_factor=2)
    p.goto(doc.resolve().as_uri())
    seed(p)
    p.evaluate("""()=>{
  window.kick=false
  AnalyserNode.prototype.getFloatTimeDomainData=function(x){x.fill(.25)}
  AnalyserNode.prototype.getFloatFrequencyData=function(x){
    x.fill(-38)
    x[2]=-18
    if(kick)x[5]=-16
  }
  const ctx=document.querySelector('.soundRing').getContext('2d')
  const move=ctx.moveTo,draw=ctx.lineTo
  let sx=0,sy=0
  window.sizes=[]
  ctx.moveTo=function(x,y){sx=x;sy=y;move.call(this,x,y)}
  ctx.lineTo=function(x,y){
    sizes.push([Math.hypot(x-sx,y-sy),Math.hypot(x-400,y-400)])
    draw.call(this,x,y)
  }
  window.rail=()=>document.querySelector('.timeline .rimWindow i').getAnimations()[0]
 }""")
    p.locator('#play').tap()
    p.locator('#expand').tap()
    p.wait_for_timeout(1500)
    result=p.evaluate("""async()=>{
  const wait=n=>new Promise(r=>setTimeout(r,n))
  const read=()=>{
    const rows=sizes.splice(0)
    const width=document.querySelector('.soundRing').getBoundingClientRect().width
    return [rail().playbackRate,
      Math.max(...rows.map(s=>s[0]))*width/800,
      Math.max(...rows.map(s=>s[1]))]
  }
  const out=[]
  for(let n=0;n<3;n++){
    sizes.length=0
    await wait(160)
    const base=read()
    kick=true
    await wait(135)
    kick=false
    await wait(55)
    const peak=read()
    out.push([base,peak])
    await wait(600)
  }
  return out
 }""")
    print(doc.parent,[[[round(v,2) for v in pair]for pair in s]for s in result],flush=True)
    p.close()
    # Keep a loud bass note going. A second kick at another frequency
    # should affect the ribbon even if the loudest FFT bin barely changes.
    assert max(peak[2] for _,peak in result)<397,result
    assert sum(peak[0]-base[0]>=3 and peak[1]-base[1]>6 for base,peak in result)>=2,result

if __name__=='__main__':
    with sync_playwright() as pw:
        b=pw.chromium.launch(channel='msedge',headless=True,args=['--mute-audio'])
        for mobile,scale in [(True,2.75),(False,1.25),(True,2),(False,1)]:
            test_thumb(b,page,mobile,scale)
        pulse(b,page)
        b.close()
