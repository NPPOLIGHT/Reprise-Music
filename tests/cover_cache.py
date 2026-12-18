"""Offline thumbnail cache, read-sharing and invalidation on both host origins."""
from pathlib import Path
from subprocess import check_output
from playwright.sync_api import sync_playwright

ROOT=Path(__file__).resolve().parents[1]
BUNDLE=check_output(['node','--input-type=module','-e',"""
import {build} from 'esbuild'
const result=await build({entryPoints:['src/covers.ts'],platform:'browser',target:'chrome105',
  bundle:true,minify:true,write:false,format:'iife',globalName:'art'})
process.stdout.write(result.outputFiles[0].contents)
"""],cwd=ROOT).decode('utf8')

PROBE="""
async () => {
  window.reads=[]
  window.underrun=false
  window.covers=new art.Covers(()=>window.underrun)
  HTMLCanvasElement.prototype.toDataURL=()=>{throw Error('synchronous JPEG encoding')}
  covers.jacket('placeholder')
  const bytes=new Uint8Array(8044),d=new DataView(bytes.buffer)
  for(const [i,name] of [[0,'RIFF'],[8,'WAVEfmt '],[36,'data']])bytes.set(new TextEncoder().encode(name),i)
  for(const [i,v] of [[4,8036],[16,16],[24,8000],[28,16000],[40,8000]])d.setUint32(i,v,true)
  for(const [i,v] of [[20,1],[22,1],[32,2],[34,16]])d.setUint16(i,v,true)
  const image=async color=>{
    const canvas=document.createElement('canvas'),ctx=canvas.getContext('2d')
    canvas.width=canvas.height=600
    ctx.fillStyle=color
    ctx.fillRect(0,0,600,600)
    return new Promise(resolve=>canvas.toBlob(resolve,'image/png'))
  }
  const red=await image('#ff0000'),blue=await image('#0000ff')
  window.newArt=false
  window.fetch=async path=>{
    reads.push(path)
    await new Promise(resolve=>setTimeout(resolve,12))
    if(path.startsWith('/cover/'))return new Response(newArt?blue:red)
    const q=new URL(path,location.href).searchParams
    const start=+q.get('offset')
    return new Response(bytes.slice(start,start+Number(q.get('count'))))
  }
  const stamp=n=>location.host==='reprise.invalid'?String(n):'f'.repeat(64)+':'+n
  window.songs=Array.from({length:10},(_,n)=>{
    const id=n.toString(16).padStart(64,'0')
    return {id,localRef:id,name:'private song '+n,key:'reprise.v1.'+id,size:bytes.length,kind:'WAV',coverRef:stamp(100)}
  })
  window.mount=async()=>{
    const start=performance.now()
    const hero=new Image(150,150)
    hero.id='collectionCover'
    const rows=songs.map(()=>new Image(48,48))
    document.body.replaceChildren(hero,...rows)
    covers.bind(hero,songs[0],undefined,true)
    rows.forEach((img,i)=>covers.bind(img,songs[i]))
    await waitFor(()=>hero.naturalWidth===512 && rows.every(img=>img.naturalWidth===144))
    return Math.round(performance.now()-start)
  }
  window.waitFor=async predicate=>{
    for(let i=0;i<300;i++){
      if(predicate())return
      await new Promise(resolve=>setTimeout(resolve,10))
    }
    throw Error('Images failed to load')
  }
  window.cache=await new Promise((resolve,reject)=>{
    const req=indexedDB.open('reprise-covers')
    req.onerror=reject
    req.onsuccess=()=>resolve(req.result)
  })
  window.counts=async fill=>{
    const tx=cache.transaction(['small','large'],'readwrite')
    const results=[]
    for(const [name,n] of [['small',512],['large',96]]){
      const store=tx.objectStore(name)
      if(fill)for(let i=0;i<n;i++)store.put({at:0,url:''},'stale-'+i)
      const count=store.count()
      count.onsuccess=()=>results.push(count.result)
    }
    await new Promise((resolve,reject)=>{tx.oncomplete=resolve;tx.onabort=reject})
    return results
  }
  window.shared=async()=>{
    const fetchFile=window.fetch
    let unblock,aborted=false,fetchStarted=false
    const gate=new Promise(resolve=>{unblock=resolve})
    window.fetch=async(path,options)=>{
      fetchStarted=true
      if(options.signal)options.signal.addEventListener('abort',()=>{aborted=true},{once:true})
      await gate
      return fetchFile(path,options)
    }
    const img=new Image(40,40),hero=new Image(144,144)
    document.body.append(img,hero)
    const id='e'.repeat(64)
    const entry={...songs[0],id,localRef:id,key:'reprise.v1.'+id}
    covers.bind(img,entry)
    covers.bind(hero,entry,undefined,true)
    await waitFor(()=>fetchStarted)
    await counts(false)
    covers.releaseImage(hero)
    unblock()
    await waitFor(()=>img.naturalWidth===144)
    window.fetch=fetchFile
    return !aborted && !hero.hasAttribute('src')
  }
  window.damagedPair=async()=>{
    // A playlist tile and a visible row can share the same corrupt JPEG.
    const tx=cache.transaction('small','readwrite')
    const store=tx.objectStore('small')
    const keys=await new Promise(resolve=>{
      const request=store.getAllKeys()
      request.onsuccess=()=>resolve(request.result)
    })
    const id=keys.find(key=>key.startsWith(songs[0].key))
    store.put({url:'data:image/jpeg;base64,/9j/AA==',at:Date.now()},id)
    await new Promise(resolve=>tx.oncomplete=resolve)
    covers.release(document.body)
    covers.reset()
    const pair=[new Image(40,40),new Image(48,48)]
    document.body.replaceChildren(...pair)
    const before=reads.length
    pair.forEach(img=>covers.bind(img,songs[0]))
    await waitFor(()=>pair.every(img=>img.naturalWidth===144))
    // The cached 512px version also avoids reopening the music file.
    return pair[0].src===pair[1].src && reads.length===before
  }
  window.derive=async()=>{
    // Evict small covers and simulate a cold process with a 512px disk hit.
    covers.release(document.body)
    covers.reset()
    await new Promise((resolve,reject)=>{
      const tx=cache.transaction('small','readwrite')
      tx.objectStore('small').clear()
      tx.oncomplete=resolve
      tx.onabort=reject
    })
    const img=new Image(48,48)
    document.body.replaceChildren(img)
    const before=reads.length
    covers.bind(img,songs[0])
    await waitFor(()=>img.naturalWidth===144)
    return before===reads.length
  }
  window.stress=async()=>{
    covers.release(document.body)
    const source=window.fetch
    const pending=new Set(),started=[]
    let aborted=0,slow=true,peak=0
    window.fetch=async(path,{signal})=>{
      started.push(path)
      if(slow)await new Promise((resolve,reject)=>{
        const cancel=()=>{
          pending.delete(cancel)
          aborted++
          reject(signal.reason)
        }
        pending.add(cancel)
        peak=Math.max(peak,pending.size)
        signal.addEventListener('abort',cancel,{once:true})
      })
      return source(path)
    }
    const list=document.createElement('main')
    list.style.cssText='height:320px;overflow:auto'
    const rows=Array.from({length:163},(_,i)=>{
      const id=(i+100).toString(16).padStart(64,'0')
      const img=new Image(54,54)
      img.style.display='block'
      list.append(img)
      covers.bind(img,{...songs[0],id,localRef:id,key:'reprise.v1.'+id})
      return img
    })
    document.body.replaceChildren(list)
    await waitFor(()=>pending.size===1)
    // Even a movement shorter than a row must stop a read.
    list.scrollTop=12
    await waitFor(()=>aborted===1 && pending.size===0)
    for(const i of [12,24,36,48,60,72,84,96,108,120,132,144]) {
      list.scrollTop=54*i
      await new Promise(resolve=>setTimeout(resolve,108))
    }
    const idle=started.length===1
    await waitFor(()=>pending.size===1)
    // An audio page may need the bridge after playback has started.
    window.underrun=true
    await waitFor(()=>aborted===2)
    await new Promise(resolve=>setTimeout(resolve,260))
    const yielded=started.length===2 && !pending.size
    window.underrun=false
    await waitFor(()=>pending.size===1)
    const end=covers.prioritizeAudio()
    const newer=covers.prioritizeAudio()
    end()
    end()
    const before=started.length
    const warm=new Image(48,48)
    document.body.append(warm)
    covers.bind(warm,songs[0])
    list.scrollTop=54*150
    await waitFor(()=>warm.naturalWidth===144)
    await new Promise(resolve=>setTimeout(resolve,1050))
    const blocked=started.length===before && pending.size===0
    slow=false
    newer()
    await new Promise(resolve=>setTimeout(resolve,300))
    const grace=started.length===before
    await waitFor(()=>rows[150].naturalWidth===144)
    const stale=rows.slice(0,150).some(img=>img.hasAttribute('src'))
    const fresh=started.slice(before).every(path=>rows.slice(150,156).some(img=>path.includes(img.dataset.cover)))
    covers.release(list)
    window.fetch=source
    return {aborted,peak,idle,yielded,blocked,grace,stale,fresh}
  }
  window.failures=async()=>{
    const bitmap=window.createImageBitmap
    let started=false,unblock
    const gate=new Promise(resolve=>{unblock=resolve})
    window.createImageBitmap=async(...args)=>{
      started=true
      await gate
      return bitmap(...args)
    }
    const images=[new Image(48,48),new Image(48,48)]
    document.body.replaceChildren(...images)
    const gone=images[0],live=images[1]
    images.forEach((img,i)=>{
      const id=(300+i).toString(16).padStart(64,'0')
      covers.bind(img,{...songs[i],id,localRef:id,key:'reprise.v1.'+id})
    })
    await waitFor(()=>started)
    covers.releaseImage(gone)
    const before=reads.length
    await new Promise(resolve=>setTimeout(resolve,280))
    const serial=before===reads.length
    unblock()
    await waitFor(()=>live.naturalWidth===144)
    window.createImageBitmap=async()=>{throw Error('bad image')}
    const id='d'.repeat(64)
    covers.bind(gone,{...songs[0],id,localRef:id,key:'reprise.v1.'+id})
    await waitFor(()=>reads.some(path=>path.includes('/cover/'+id)))
    await new Promise(resolve=>setTimeout(resolve,100))
    window.createImageBitmap=bitmap
    return serial && gone.naturalWidth>0 && gone.src===covers.jacket('placeholder')
  }
  window.changed=async()=>{
    const img=document.images[2]
    const old=img.src
    window.newArt=true
    songs[1].coverRef=stamp(101)
    covers.reset()
    const hero=document.images[0],oldHero=hero.src
    covers.bind(img,songs[1])
    covers.bind(hero,songs[1],undefined,true)
    await waitFor(()=>img.src!==old && img.naturalWidth===144 && hero.src!==oldHero && hero.naturalWidth===512)
    return hero.src===covers.peek(songs[1])
  }
  window.override=async()=>{
    const img=document.images[3]
    const custom=document.images[0].src
    songs[2].coverRef=stamp(102)
    covers.bind(img,songs[2])
    await waitFor(()=>reads.some(path=>path.includes(songs[2].id)))
    covers.releaseImage(img)
    img.src=custom
    await new Promise(resolve=>setTimeout(resolve,150))
    return img.src===custom && !img.hasAttribute('data-cover')
  }
}
"""

def check(browser,origin):
    page=browser.new_page(viewport=dict(width=960,height=640))
    errors=[]
    page.on('pageerror',lambda e:errors.append(str(e)))
    page.route('**/*',lambda r:r.fulfill(content_type='text/html',body='<!doctype html><body></body>'))
    def fresh():
        page.goto(origin+'/cache-test')
        page.add_script_tag(content=BUNDLE)
        page.evaluate(PROBE)
        return page.evaluate('mount()')
    cold=fresh()
    attempts=page.evaluate("reads.filter(path=>path.startsWith('/cover/')).length")
    assert attempts==10,attempts
    old=page.evaluate('[...document.images].map(img=>img.src)')
    assert page.evaluate('covers.peek(songs[0])===document.images[0].src')
    assert page.evaluate('counts(false)')==[10,1]
    warm=fresh()
    assert not page.evaluate('reads'),page.evaluate('reads')
    assert old==page.evaluate('[...document.images].map(img=>img.src)')
    page.evaluate('counts(true)')
    assert page.evaluate('changed()')
    assert page.evaluate('counts(false)')==[512,96]
    assert page.evaluate('override()')
    assert page.evaluate('shared()')
    assert page.evaluate('damagedPair()')
    assert page.evaluate('derive()')
    measured=page.evaluate('stress()')
    assert measured==dict(aborted=3,peak=1,idle=True,yielded=True,blocked=True,grace=True,stale=False,fresh=True),measured
    assert page.evaluate('failures()')
    assert not errors,errors
    print('Shared source remained readable. Fast scroll and overlapping audio loads',measured)
    print(origin,'cold',cold,'ms, warm',warm,'ms. 10 sidecar reads -> 0. New artwork and manual override passed.')
    page.close()

if __name__=='__main__':
    with sync_playwright() as pw:
        browser=pw.chromium.launch(channel='msedge',headless=True)
        for origin in ['https://reprise.invalid','https://appassets.androidplatform.net']:
            check(browser,origin)
        browser.close()
