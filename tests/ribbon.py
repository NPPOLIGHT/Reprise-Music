"""Visual and interaction checks for the shared star ribbon and its settings."""
import io
import json
import sys
import re
from pathlib import Path
from PIL import Image,ImageChops
from local_fixture import main_menu,seed
from playwright.sync_api import sync_playwright,expect

ROOT=Path(__file__).resolve().parents[1]
PAGE=ROOT/(sys.argv[1] if len(sys.argv)>1 else ("dist/"+json.loads((ROOT/"package.json").read_text("utf-8"))["version"]+"/Reprise.html"))

def angle(page):
    return page.evaluate("""() => [
        performance.now(),
        (document.querySelector('#play .rimWindow>i')?.getAnimations()[0]?.currentTime??0)/100
    ]""")

def speed(start,end):
    return (end[1]-start[1]+360)%360 * 1000/(end[0]-start[0])

def check(browser,mobile):
    size={'width':390,'height':821} if mobile else {'width':1280,'height':810}
    p=browser.new_page(viewport=size,device_scale_factor=2 if mobile else 1,has_touch=mobile,is_mobile=mobile)
    p.set_default_timeout(9000)
    errors=[]
    p.on('pageerror',lambda error:errors.append(str(error)))
    p.on('request',lambda request:errors.append(request.url) if request.url.startswith(('http:','https:')) else None)
    get=lambda name:p.locator('#'+name)
    click=lambda name:get(name).tap() if mobile else get(name).click()
    def ready():
        p.locator('#dock[aria-busy=false]').wait_for()
        p.wait_for_function("()=>getComputedStyle(document.documentElement).getPropertyValue('--near-stars').includes('blob:')")
    def width(name):
        return get(name).evaluate("e=>parseFloat(getComputedStyle(e.querySelector('.rimWindow')||e,e.querySelector('.rimWindow')?null:'::before').paddingTop)")
    def phase():
        return get('progress').evaluate("""e=>{
            const sky=e.parentElement.querySelector('.rimWindow>i')
            return sky?getComputedStyle(sky).transform:'static'
        }""")
    def capture():
        return Image.open(io.BytesIO(get('moreTools').screenshot())).convert('RGB')

    p.goto(PAGE.resolve().as_uri())
    ready()
    assert get('windowActions').count()==0
    assert width('moreTools')==3 and width('play')==3.5
    main_menu(p);click('appearance')
    expect(get('edgeWidth')).to_have_value('3')
    get('edgeWidth').press('Home')
    assert width('moreTools')==1
    get('edgeWidth').press('End')
    assert width('moreTools')==5
    get('edgeWidth').press('ArrowLeft')
    expect(get('edgeValue')).to_have_text('4.5 px')
    get('dust').press('ArrowLeft')
    expect(get('brightness')).to_have_text('77%')
    expect(get('edgeValue')).to_have_text('4.5 px')
    get('dust').press('ArrowRight')
    expect(get('brightness')).to_have_text('78%')
    p.keyboard.press('Escape')
    p.reload()
    ready()
    seed(p)
    assert width('moreTools')==4.5 and width('play')==5
    main_menu(p);click('appearance')
    for theme in ('classic','paper','lines','night'):
        get('theme').select_option(theme)
        expect(get('edgeWidth')).to_be_hidden()
    get('theme').select_option('prism')
    get('edgeWidth').press('ArrowLeft')
    get('edgeWidth').press('ArrowLeft')
    get('edgeWidth').press('ArrowLeft')
    expect(get('edgeValue')).to_have_text('3 px')
    p.keyboard.press('Escape')
    click('play')
    expect(p.locator('body')).to_have_class(re.compile(r'.*\bheard\b.*'))
    p.mouse.move(2,2)
    p.wait_for_timeout(400)
    start=angle(p)
    a=phase()
    first=capture()
    p.wait_for_timeout(480)
    second=capture()
    playing=speed(start,angle(p))
    assert a!=phase()
    assert first.size==second.size
    w,h=first.size
    # Inspect a safe interior rectangle separately from the moving ring.
    inset=round(h*.275)
    diff=ImageChops.difference(first,second)
    changed=sum(max(diff.getpixel((x,y)))>16 for x in range(w) for y in range(h))
    centre=diff.crop((inset,inset,w-inset,h-inset))
    assert changed>35 and max(pair[1] for pair in centre.getextrema())<=3, (changed,centre.getextrema())
    assert p.evaluate("getComputedStyle(document.querySelector('#moreTools .rimWindow>i')).backgroundPosition !== getComputedStyle(document.querySelector('#play .rimWindow>i')).backgroundPosition")
    if mobile:
        click('expand')
        p.wait_for_timeout(470)
    progress=get('progress')
    r=progress.bounding_box()
    x,y=r['x']+.36*r['width'],r['y']+r['height']/2
    if mobile:p.touchscreen.tap(x,y)
    else:p.mouse.click(x,y)
    p.wait_for_timeout(250)
    assert 300<int(progress.input_value())<460,progress.input_value()
    click('play')
    if mobile:click('collapse')
    p.wait_for_timeout(1650)
    idle=phase()
    start=angle(p)
    p.wait_for_timeout(500)
    assert idle!=phase() and p.locator('.glint').count()==0
    resting=speed(start,angle(p))
    assert 5<resting<15 and playing>resting*1.25, (resting,playing)
    main_menu(p);click('appearance');click('saver')
    p.keyboard.press('Escape')
    frozen=phase()
    click('play')
    p.wait_for_timeout(550)
    assert frozen==phase() and p.locator('.glint').count()==0
    click('play')
    main_menu(p);click('appearance');click('saver')
    get('edgeWidth').press('ArrowRight')
    p.keyboard.press('Escape')
    main_menu(p);click('transferLibrary')
    with p.expect_download() as target:
        click('exportBundle')
    contents=target.value.path().read_bytes()
    assert json.loads(contents)['edgeWidth']=='3.5'
    p.keyboard.press('Escape')
    assert not errors,errors
    print('Mobile' if mobile else 'Desktop','live rim, stable centre, scrub, 1-5 px, theme scope, pause, power and export passed')
    p.close()
    return contents

def exchange(browser,data):
    p=browser.new_page(reduced_motion='reduce')
    get=lambda name:p.locator('#'+name)
    p.goto(PAGE.resolve().as_uri())
    p.locator('#dock[aria-busy=false]').wait_for()
    seed(p)
    for prefs in [False,True]:
        main_menu(p)
        get('transferLibrary').click()
        with p.expect_file_chooser() as box:
            get('importBundle').click()
        box.value.set_files({'name':'Appearance.json','mimeType':'application/json','buffer':data})
        get('useSettings').set_checked(prefs)
        get('applyTransfer').click()
        assert get('edgeWidth').input_value()==('3.5' if prefs else '3')
    frozen=angle(p)[1]
    get('play').click()
    p.wait_for_timeout(620)
    assert frozen==angle(p)[1]
    assert p.locator('.glint').count()==0
    print('Optional import and system reduced-motion checks passed')
    p.close()

def long_list(browser):
    p=browser.new_page(viewport={'width':1370,'height':855})
    p.set_default_timeout(9000)
    errors=[]
    p.on('pageerror',lambda error:errors.append(str(error)))
    p.goto(PAGE.resolve().as_uri())
    p.locator('#dock[aria-busy=false]').wait_for()
    seed(p)
    p.evaluate("""()=>{
        const row=document.querySelector('#songs li:not(.current)')
        for(let i=0;i<160;i++)row.parentNode.append(row.cloneNode(true))
        const clear=CanvasRenderingContext2D.prototype.clearRect
        window.waves=0
        CanvasRenderingContext2D.prototype.clearRect=function(...args){
            if(this.canvas.classList.contains('soundField'))window.waves++
            clear.apply(this,args)
        }
    }""")
    p.locator('#play').click()
    p.locator('.glint').first.wait_for()
    p.wait_for_timeout(200)
    assert p.evaluate("waves")>1
    assert p.evaluate("""()=>[document.body,document.documentElement].every(el=>
        ['--energy','--response','--kick','--ribbon-phase','--prism-angle'].every(k=>!el.style.getPropertyValue(k)))""")
    p.evaluate("document.querySelector('main').scrollTop=6600")
    p.wait_for_timeout(200)
    assert p.evaluate("document.querySelector('.soundField').getBoundingClientRect().bottom<0")
    first=p.evaluate("waves")
    rim=angle(p)
    p.wait_for_timeout(400)
    assert first==p.evaluate("waves") and angle(p)[1]!=rim[1]
    p.evaluate("document.querySelector('main').scrollTop=0")
    p.wait_for_timeout(400)
    assert p.evaluate("waves")>first
    assert not errors,errors
    p.close()
    print("Long playlist keeps motion local, suspends the offscreen wave and resumes it on return")

if __name__=='__main__':
    with sync_playwright() as pw:
        b=pw.chromium.launch(channel='msedge',headless=True,args=['--mute-audio'])
        data=check(b,False)
        check(b,True)
        exchange(b,data)
        long_list(b)
        b.close()
