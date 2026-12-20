"""Measure scrolling, cache reuse, and album return with generated audio only."""
import sys
import json
from pathlib import Path
from playwright.sync_api import sync_playwright, expect

ROOT=Path(__file__).resolve().parents[1]
VERSION=json.loads((ROOT/'package.json').read_text('utf8'))['version']
PLAYER=ROOT/(sys.argv[1] if len(sys.argv)>1 else 'dist/'+VERSION+'/Reprise.html')
COUNT=156

PREPARE="""async count=>{
 const files=new DataTransfer(), c=document.createElement('canvas'),g=c.getContext('2d')
 c.width=c.height=360
 for(let i=0;i<count;i++){
   const bytes=new Uint8Array(i===0?480044:8044),d=new DataView(bytes.buffer)
   for(const [pos,tag] of [[0,'RIFF'],[8,'WAVEfmt '],[36,'data']])
     bytes.set(new TextEncoder().encode(tag),pos)
   for(const [pos,val] of [[4,bytes.length-8],[16,16],[24,8000],[28,16000],[40,bytes.length-44]])
     d.setUint32(pos,val,true)
   for(const [pos,val] of [[20,1],[22,1],[32,2],[34,16],[44,i+1]])d.setUint16(pos,val,true)
   const name='Album '+String(i).padStart(3,'0')
   files.items.add(new File([bytes],name+'.wav',{type:'audio/wav'}))
   const gradient=g.createLinearGradient(0,0,360,360)
   for(let j=0;j<15;j++)gradient.addColorStop(j/14,'hsl('+(i+j*12)+',75%,50%)')
   g.fillStyle=gradient;g.fillRect(0,0,360,360)
   g.fillStyle='#fff';g.font='28px sans-serif';g.fillText(name,52,165)
   const jpg=await new Promise(r=>c.toBlob(r,'image/jpeg'))
   files.items.add(new File([jpg],name+'.jpg',{type:'image/jpeg'}))
 }
 const input=document.getElementById('files')
 input.files=files.files;input.dispatchEvent(new Event('change'))
 window.tiles=()=>[...document.querySelectorAll('#albumGrid .albumTile')]
 window.port=()=>[document.querySelector('.table'),document.querySelector('main')].find(el=>el.scrollHeight>el.clientHeight+30)
 window.visible=()=>tiles().filter(node=>{
   const r=node.getBoundingClientRect()
   return r.top>140 && r.bottom<innerHeight-95
 })
 window.ready=el=>{
   const im=el.querySelector('img')
   return im.complete && im.naturalWidth>=144 && im.src.startsWith('data:image/jpeg')
 }
 window.reads=[]
 const bitmap=window.createImageBitmap
 window.createImageBitmap=(...args)=>{reads.push(args[0].name);return bitmap(...args)}
}"""

def exercise(browser, mobile):
    p=browser.new_page(viewport=dict(width=412 if mobile else 1350,height=850),
                       has_touch=mobile,is_mobile=mobile)
    p.set_default_timeout(8500)
    errors=[]
    p.on('pageerror',lambda err:errors.append(str(err)))
    p.goto(PLAYER.resolve().as_uri())
    p.locator('#dock[aria-busy=false]').wait_for()
    p.evaluate(PREPARE,COUNT)
    expect(p.locator('#songs .song')).to_have_count(COUNT)
    p.locator('#dock[aria-busy=false]').wait_for()
    p.locator('#play').click()
    p.locator('body.playing').wait_for()
    p.locator('[data-view=albums]:visible').first.click()
    expect(p.locator('#albumGrid .albumTile')).to_have_count(COUNT)
    p.wait_for_timeout(100)
    p.evaluate('()=>{port().scrollTop=port().scrollHeight*.62;window.start=performance.now()}')
    p.wait_for_timeout(200)
    p.wait_for_function('()=>visible().length>=2 && visible().every(ready)')
    ms=p.evaluate('Math.round(performance.now()-start)')
    images=p.evaluate("""()=>{
      window.before=visible().map(n=>[n,n.querySelector('img').src])
      window.watched=new Set(before.map(([el])=>el.querySelector('strong').textContent+'.jpg'))
      window.readsBefore=reads.length
      window.oldY=port().scrollTop
      window.changed=0
      for(const [el] of before)new MutationObserver(records=>changed+=records.length)
        .observe(el.querySelector('img'),{attributes:true,attributeFilter:['src']})
      return before.length
    }""")
    p.evaluate('()=>port().scrollTop=0')
    p.wait_for_timeout(160)
    p.evaluate('()=>port().scrollTop=oldY')
    p.wait_for_timeout(140)
    hot=p.evaluate('()=>[before.every(([n,url])=>ready(n)&&n.querySelector("img").src===url),changed,reads.slice(readsBefore).filter(name=>watched.has(name)).length]')
    assert p.evaluate('reads.some(name=>watched.has(name))')
    print('mobile' if mobile else 'desktop',images,'visible. Cold',ms,'ms; hot (valid, src mutations, new decodes)',hot,flush=True)
    p.locator('#play').click()
    positions=[]
    for theme in ['prism','night','classic','paper','lines']:
        p.evaluate('theme=>document.documentElement.dataset.theme=theme',theme)
        p.wait_for_timeout(150)
        for amount in [0.43,0.75]:
            p.evaluate('amount=>port().scrollTop=port().scrollHeight*amount',amount)
            p.wait_for_timeout(240)
            index,y=p.evaluate("""()=>{
              const tile=visible()[0]
              return [tiles().indexOf(tile),tile.getBoundingClientRect().top]
            }""")
            tile=p.locator('#albumGrid .albumTile').nth(index)
            (tile.tap if mobile else tile.click)()
            back=p.locator('#albumBack')
            (back.tap if mobile else back.click)()
            p.wait_for_timeout(200)
            positions.append(abs(tile.bounding_box()['y']-y))
        print(theme,positions[-2:],flush=True)
    assert not errors,errors
    if '--measure' not in sys.argv:
        assert max(positions)<1.1,positions
        assert hot==[True,0,0],hot
        # Off-screen image elements must remain bounded even if the
        # compressed thumbnail store can hold the complete collection.
        assert p.evaluate('''()=>tiles().filter(n=>{
          const r=n.getBoundingClientRect()
          return ready(n) && (r.bottom<0||r.top>innerHeight)
        }).length<=24''')
    p.close()

def persistent(browser):
    # Exercise the actual precompiled thumbnail layer on host origins.
    # Clear all in-memory state by reopening the page, then deny any
    # unnoticed second cover read by checking every request.
    from cover_cache import BUNDLE, PROBE
    for origin in ("https://appassets.androidplatform.net","https://reprise.invalid"):
        p=browser.new_page(viewport=dict(width=900,height=680))
        p.route('**/*',lambda r:r.fulfill(content_type='text/html',body='<!doctype html><body></body>'))
        counts=[]
        for version in (100,100,101):
            p.goto(origin+'/albums')
            p.add_script_tag(content=BUNDLE)
            p.evaluate(PROBE)
            reads=p.evaluate("""async version=>{
              document.body.className='playing'
              if(version===101)songs[1].coverRef=songs[1].coverRef.replace(/100$/,'101')
              const all=songs.map(s=>{
                const img=new Image(150,150)
                document.body.append(img)
                covers.bindPreview(img,s,{id:s.id,tracks:[s]})
                return img
              })
              await waitFor(()=>all.every(i=>i.naturalWidth===256))
              await counts(false)
              return window.reads.filter(p=>p.startsWith('/cover/')).length
            }""",version)
            counts.append(reads)
        assert counts==[10,0,1],(origin,counts)
        print(origin,'cold / hot / changed preview opens',counts,flush=True)
        p.close()

if __name__=='__main__':
    with sync_playwright() as pw:
        browser=pw.chromium.launch(channel='msedge',args=['--mute-audio'])
        for mobile in (True,False):
            exercise(browser,mobile)
        if '--measure' not in sys.argv:persistent(browser)
        browser.close()
