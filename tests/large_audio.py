"""Long-file playback and rapid track changes with synthetic signals only.

By default a dedicated temporary directory gets 4 generated fixtures. The
optional --fixtures argument can reuse a previous run's dedicated test set.
"""
import argparse
import hashlib
from pathlib import Path
import json
import tempfile
from playwright.sync_api import sync_playwright,expect

ROOT=Path(__file__).resolve().parents[1]
MEDIA=[
    ('剧场90分.wav',5400,22050,1),
    ('fixtures/长录音.wav',1500,44100,2),
    ('fixtures/无损现场.flac',1601,48000,2),
    ('fixtures/长歌曲.mp3',1330,32000,2)
]

def generate(folder):
    import numpy as np
    import soundfile as sf
    (folder/'fixtures').mkdir()
    for name,seconds,rate,channels in MEDIA:
        t=np.arange(rate)/rate
        tone=.18*np.sin(np.pi*2*231*t)+.09*np.sin(np.pi*2*371*t)
        if channels==2:
            tone=np.column_stack((tone,np.roll(tone,19)))
        with sf.SoundFile(folder/name,mode='x',samplerate=rate,channels=channels) as f:
            for _ in range(seconds):
                f.write(tone)
        print('Fixture',name,(folder/name).stat().st_size,flush=True)

def digest(path):
    h=hashlib.sha256()
    with path.open('rb') as file:
        for block in iter(lambda:file.read(1024*1024),b''):
            h.update(block)
    return h.hexdigest()

def check(player,folder):
    with sync_playwright() as pw:
        browser=pw.chromium.launch(channel='msedge',headless=True,args=['--mute-audio'])
        p=browser.new_page(viewport={'width':1260,'height':830})
        p.set_default_timeout(30000)
        errors=[]
        p.on('pageerror',lambda e:errors.append(str(e)))
        p.on('request',lambda r:errors.append(r.url) if r.url.startswith(('http://','https://')) else None)
        p.add_init_script("""
          const original=AudioContext.prototype.createAnalyser
          AudioContext.prototype.createAnalyser=function(){
            const a=original.call(this);window.monitor=a;return a
          }
          const decode=AudioContext.prototype.decodeAudioData
          window.bulk=[]
          AudioContext.prototype.decodeAudioData=function(...args){
            window.bulk.push(args[0].byteLength)
            return decode.apply(this,args)
          }
          window.peak=()=>{
            const m=window.monitor, samples=new Float32Array(m.fftSize)
            m.getFloatTimeDomainData(samples)
            return Math.max(...samples.map(Math.abs))
          }
        """)
        p.goto(player.resolve().as_uri())
        find=lambda key:p.locator('#'+key)
        click=lambda key:find(key).click()
        def ready():
            p.locator('#dock[aria-busy=false]').wait_for()
        def audible(after=-1):
            # The analyser may still hold samples from before a seek.
            # Require the new cursor to advance and both peak checks to pass.
            p.wait_for_function("""after=>{
              const [m,s]=document.querySelector('#elapsed').innerText.split(':').map(Number)
              return 60*m+s>after && window.peak()>.001
            }""",arg=after,timeout=12000)
            p.wait_for_timeout(260)
            assert p.evaluate('peak()')>.001
        def set_value(key,value):
            find(key).fill(str(value))
            find(key).press('Tab')
        def seek(value):
            find('progress').evaluate("(q,v)=>{q.value=v;q.dispatchEvent(new Event('change'))}",str(value))
        ready()
        p.evaluate('window.bulk=[]')
        titles=[Path(x[0]).stem for x in MEDIA]
        for name,seconds,rate,channels in MEDIA:
            src=folder/name
            find('files').set_input_files(src.resolve())
            expect(find('title')).to_have_text(src.stem,timeout=40000)
            ready()
            m,s=map(int,find('duration').inner_text().split(':'))
            assert abs(60*m+s-seconds)<=1,(name,m,s)
            find('mode').select_option('whole')
            click('play')
            audible()
            seek(655)
            audible(seconds*.655)
            click('play')
            assert p.evaluate('window.bulk')==[],name
            print('Paged',name,'seconds',m*60+s,'no whole-file decoder calls',flush=True)
        # All three larger formats must remain usable during overlapping loads.
        p.evaluate("""async names=>{
          for(let i=1;i<=16;i++) {
            const title=names[i%names.length]
            document.querySelector('#songs .songButton[title="'+title+'"]').click()
            await new Promise(done=>setTimeout(done,36))
          }
        }""",[Path(m[0]).name for m in MEDIA])
        expect(find('title')).to_have_text(titles[0],timeout=20000)
        ready()
        audible()
        click('play')
        click('customize');click('duplicate')
        set_value('a','61:40.500');set_value('b','89:58.000');set_value('repeatCount',2)
        click('save')
        expect(find('mode')).to_have_value('whole')
        expect(find('infinite')).to_have_attribute('aria-pressed','false')
        click('infinite')
        expect(find('infinite')).to_have_attribute('aria-pressed','true')
        for j in range(15):
            seek((j*127)%985)
        seek(999) # 89:54.600
        click('play')
        audible()
        p.wait_for_function("()=>document.querySelector('#elapsed').innerText.startsWith('61:')",timeout=15000)
        audible()
        click('play')
        session=p.evaluate("JSON.parse(localStorage.getItem('reprise.session'))")
        assert 3700.49<=session['time']<3704 and session['remaining']==1,session
        assert not errors,errors
        assert p.evaluate('window.bulk')==[]
        print('16 rapid changes, 15 seeks, loop 89:58 -> 61:40.500, cursor',round(session['time'],3))
        browser.close()

def main():
    args=argparse.ArgumentParser()
    args.add_argument('player',nargs='?',default=("dist/"+json.loads((ROOT/"package.json").read_text("utf-8"))["version"]+"/Reprise.html"))
    args.add_argument('--fixtures',type=Path)
    options=args.parse_args()
    base=ROOT/'build'
    if options.fixtures:
        folder=options.fixtures.resolve()
    else:
        base.mkdir(exist_ok=True)
        folder=Path(tempfile.mkdtemp(dir=base,prefix='long-audio-')).resolve()
        print('Synthetic files in',folder,flush=True)
        generate(folder)
    files=[folder/row[0] for row in MEDIA]
    before=[digest(path) for path in files]
    check(ROOT/options.player,folder)
    assert before==[digest(path) for path in files]
    print('Original audio hashes unchanged')
    if not options.fixtures:
        assert folder.parent==base.resolve() and folder.name.startswith('long-audio-')
        assert all(path.resolve()==path and path.is_relative_to(folder) for path in files)
        for path in files:
            path.unlink()
        (folder/'fixtures').rmdir()
        folder.rmdir()

if __name__=='__main__':
    main()
