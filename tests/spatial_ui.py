"""Offline AV3A UI, duplex MP4 selection and fallback regression.

Use Reprise.html --without-module for the public build (in-memory synthetic MP4).
A build with the optional decoder requires the directory made by vivid_fixtures.py.
No generated files leave the browser or the test process.
"""
import argparse
from pathlib import Path
from playwright.sync_api import expect, sync_playwright
from android_art import ANDROID, HOST
from vivid_fixtures import mux, box, U


def hybrid(data, corrupt=False):
    # Two tracks on the same sample clock. The second is uncompressed PCM so
    # the fallback test is independent of the OS-specific AAC decoder.
    count=96
    raw=data[:2415*count]
    if corrupt:raw=raw[:42]+bytes([raw[42]^1])+raw[43:]
    vivid=mux(raw,2415,44100,2,late=True)
    pcm=b'\x02\x00\x02\x00'*(1024*count)
    second=mux(pcm,4096,44100,2,late=True)
    start=second.index(b'trak')-4
    alt=bytearray(second[start:].replace(b'av3a',b'sowt'))
    index=alt.index(b'tkhd')+16
    alt[index:index+4]=U(2)
    # Each chunk in the second track moves past the first track's payload.
    offset=alt.index(b'stco')+12
    for i in range(int.from_bytes(alt[offset-4:offset],'big')):
        pos=offset+i*4
        alt[pos:pos+4]=U(int.from_bytes(alt[pos:pos+4],'big')+len(raw))
    first=bytearray(vivid[vivid.index(b'moov')+4:])
    index=first.index(b'trak')-8
    first[index:index+4]=U(3)
    return vivid[:vivid.index(b'mdat')-4]+box('mdat',raw,pcm)+box('moov',first,alt)


def check(browser,html,raw,mobile,without_module,legacy):
    site=ANDROID if mobile else 'https://reprise.invalid'
    viewport=dict(width=320,height=720) if mobile else dict(width=1330,height=820)
    p=browser.new_page(viewport=viewport,is_mobile=mobile,has_touch=mobile)
    p.set_default_timeout(6000)
    errors=[]
    p.on('pageerror',lambda e:errors.append(str(e)))
    def route(r):
        if r.request.url==site+'/reprise.html':r.fulfill(path=html,content_type='text/html')
        elif r.request.url==site+'/library':r.fulfill(json=[])
        else:r.abort()
    p.route('**/*',route)
    p.add_init_script("""
      const send=Worker.prototype.postMessage
      window.batches=[]
      Worker.prototype.postMessage=function(data,...args) {
        if(data?.frames && typeof data.mode==='number')batches.push([data.mode,data.frames.length])
        return send.call(this,data,...args)
      }
    """)
    p.goto(site+'/reprise.html')
    if mobile:p.evaluate(HOST)
    get=p.locator
    get('#dock[aria-busy=false]').wait_for()
    def load(corrupt):
        get('#files').set_input_files(dict(name=('bad' if corrupt else 'music')+'.m4a',
            mimeType='audio/mp4',buffer=hybrid(raw,corrupt)))
    def settings():
        if mobile:get('#toggleLeft').click()
        get('#showEffects').click()
        expect(get('#effects')).to_be_visible()
        expect(get('#normalize')).to_be_visible()
        expect(get('#audioEnhance')).to_have_count(0)
        get('#outputsList button[data-current=true]').click()
        expect(get('#backOutputs')).to_be_visible()
        expect(get('#effects .eqFields input[type=range]')).to_have_count(10)
        expect(get('#effects :is(#audioEnhance,#spatialChoice,#speakerChoice,#headphoneTone,#attackChoice)')).to_have_count(0)
    def dismiss():get('#effects .dialogTitle button[aria-label^=关闭]').click()
    load(False)
    expect(get('#songs li.current')).to_have_count(1)
    settings()
    if without_module:
        expect(get('#spec')).to_contain_text('兼容音轨 · PCM-S16')
        assert not p.evaluate('batches')
    else:
        expect(get('#spec')).to_contain_text('AV3A')
        expect(get('#spec')).to_contain_text('12 声道')
        if not legacy:expect(get('#spec')).to_contain_text('7.1.4')
        expect(get('#spec')).to_contain_text('兼容混音' if legacy else '扬声器空间')
        assert p.evaluate('batches.some(b=>b[1]>1)')
        # The default speaker route no longer consults obsolete per-song controls.
        assert p.evaluate('batches[0][0]')==1
    for theme in ['prism','classic','paper','night','lines']:
        p.evaluate('v=>document.documentElement.dataset.theme=v',theme)
        assert get('#effects .eqFields').evaluate("""el=>[el,el.closest('.panelBody')].every(
            b=>b.clientWidth+1>=b.scrollWidth)"""),theme
    dismiss()
    get('#expand').click()
    get('#moreNow').click()
    expect(get('#songFormat')).to_contain_text(get('#spec').text_content())
    print(site,'selected',get('#songFormat').text_content(),flush=True)
    p.evaluate('repriseBack()')
    get('#collapse').click()
    load(True)
    expect(get('#title')).to_have_text('bad')
    expect(get('#spec')).to_contain_text('兼容音轨 · PCM-S16')
    if without_module:
        if not get('body.playing').count():get('#play').click()
        expect(get('#elapsed')).to_have_text('00:01')
        assert not p.evaluate('batches')
        p.evaluate('pauseReprise()')
    print(site,'fallback',get('#spec').text_content(),flush=True)
    if not without_module and not legacy:
        # Delay coordinates until page 2. The renderer sees one transport
        # channel but the header identifies a moving object, not a mono master.
        from spatial_objects import scene
        encoded=scene(48000)
        units=[bytes.fromhex(encoded[name]) for name in ('missing','left','right','centre')]
        raw=b''.join(frame*32 for frame in units)
        p.evaluate('''()=>{
            const start=AudioBufferSourceNode.prototype.start
            window.pan=[]
            AudioBufferSourceNode.prototype.start=function(...args){
              const [a,b]=[0,1].map(i=>this.buffer.getChannelData(i))
              // A single scheduled buffer can span both sides of the move.
              // Measure short windows inside the portion actually scheduled.
              const rate=this.buffer.sampleRate
              const from=Math.round((args[1]||0)*rate)
              const end=Math.min(a.length,from+Math.round((args[2]||this.buffer.duration)*rate))
              for(let j=from;j+4096<=end;j+=4096){
                let l=0,r=0
                for(let i=j;i<j+4096;i++){l+=a[i]*a[i];r+=b[i]*b[i]}
                if(l+r>1e-9)pan.push((l-r)/(l+r))
              }
              return start.apply(this,args)
            }
        }''')
        get('#files').set_input_files(dict(name='object.m4a',mimeType='audio/mp4',
                buffer=mux(raw,len(units[0]),48000,1)))
        expect(get('#title')).to_have_text('object')
        get('#play').click()
        expect(get('#spec')).to_contain_text('最多定位 1/1 个对象')
        get('#expand').click()
        get('#moreNow').click()
        expect(get('#songFormat')).to_contain_text('最多定位 1/1 个对象')
        for _ in range(45):
            trajectory=p.evaluate('pan')
            if any(v<-.5 for v in trajectory):break
            p.wait_for_timeout(100)
        print(site,'object pan range',min(trajectory),max(trajectory),flush=True)
        assert any(v>.5 and min(trajectory[i:])<-.5 for i,v in enumerate(trajectory)),trajectory
    assert not errors,errors
    p.close()


if __name__=='__main__':
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('html',type=Path)
    parser.add_argument('fixtures',type=Path,nargs='?')
    parser.add_argument('--without-module',action='store_true')
    parser.add_argument('--legacy',action='store_true')
    args=parser.parse_args()
    if args.fixtures is None and not args.without_module:
        parser.error('Provide private decoder fixtures or use --without-module for the public build')
    # The public build must find the second track without reading AV3A packets.
    raw=(args.fixtures/'mc.av3a').read_bytes() if args.fixtures else bytes(2415*96)
    with sync_playwright() as pw:
        browser=pw.chromium.launch(channel='msedge',args=['--mute-audio'])
        for mobile in [True,False]:
            check(browser,args.html.resolve(),raw,mobile,args.without_module,args.legacy)
        browser.close()
