"""Offline tests for the themed controls with real pointer and keyboard input."""
from pathlib import Path
import json
import sys
from local_fixture import main_menu
import wave
import io
from playwright.sync_api import sync_playwright,expect

ROOT=Path(__file__).resolve().parents[1]
VERSION=json.loads((ROOT/'package.json').read_text('utf-8'))['version']
PAGE=ROOT/(sys.argv[1] if len(sys.argv)>1 else 'dist/'+VERSION+'/Reprise.html')

def fixture(name,level):
    buf=io.BytesIO()
    with wave.open(buf,'wb') as out:
        out.setparams((1,2,8000,0,'NONE',''))
        out.writeframes(bytes([level,0,0,0])*32000)
    return {'name':name+'.wav','mimeType':'audio/wav','buffer':buf.getvalue()}

def run(b,mobile):
    p=b.new_page(viewport={'width':320,'height':588} if mobile else {'width':1246,'height':786},
                 has_touch=mobile,is_mobile=mobile)
    errors=[]
    p.on('pageerror',lambda e:errors.append(str(e)))
    p.on('request',lambda r:errors.append(r.url) if r.url.startswith(('http://','https://')) else None)
    p.set_default_timeout(7000)
    p.goto(PAGE.resolve().as_uri())
    p.locator('#dock[aria-busy=false]').wait_for()
    sel=lambda key:p.locator('#'+key)
    def click(el):
        if isinstance(el,str):el=sel(el)
        if mobile:el.tap()
        else:el.click()
    def back():
        if mobile:assert p.evaluate("window.repriseBack()")
        else:p.keyboard.press('Escape')
        p.wait_for_timeout(75)
    def popup(key):
        click(key)
        menu=p.locator('#choicePopup.placed')
        menu.wait_for()
        p.wait_for_timeout(180)
        assert menu.get_attribute('role')=='listbox'
        assert sel(key).get_attribute('aria-expanded')=='true'
        assert menu.evaluate("""e=>{
          const r=e.getBoundingClientRect()
          return r.left>=0 && r.right<=innerWidth+1 && r.top>=0 && r.bottom<=innerHeight+1
        }"""),(key,menu.bounding_box())
        return menu
    def choose(key,value):
        menu=popup(key)
        click(menu.locator('[data-value="'+value+'"]'))
        expect(sel(key)).to_have_value(value)
        expect(sel('choicePopup')).to_have_count(0)
    def tools(key):
        main_menu(p);click(key)

    click(p.locator(('.tabs' if mobile else 'aside')+' [data-view=local]'))
    palette=set()
    for theme in ('night','classic','paper','lines','prism'):
        tools('appearance');choose('theme',theme);back()
        expect(p.locator('html')).to_have_attribute('data-theme',theme)
        a=sel('emptyAdd').bounding_box();d=sel('addFolder').bounding_box()
        assert all(abs(a[k]-d[k])<.75 for k in ['y','height','width']),(theme,a,d)
        assert a['x']+a['width']<d['x'] and d['x']+d['width']<=p.viewport_size['width']
        assert sel('emptyAdd').locator('svg').bounding_box()['width']<=19
        assert sel('addFolder').locator('svg').bounding_box()['width']<=19
    # Keep a malformed NCM in the catalog without queuing it.
    sel('files').set_input_files([{'name':'External - Sample.ncm','mimeType':'application/octet-stream',
        'buffer':b'placeholder'},fixture('Original',1),fixture('Second',2)])
    expect(sel('title')).to_have_text('Original',timeout=14000)
    for theme in ('night','classic','paper','lines','prism'):
        tools('appearance');choose('theme',theme);back()
        if mobile:click('expand')
        choose('mode','shuffle')
        menu=popup('mode')
        options=menu.locator('[role=option]')
        assert options.count()==4
        assert options.evaluate_all('rows=>rows.map(row=>row.dataset.value)')==['list','whole','shuffle','once']
        expect(menu.locator('[data-value=whole]')).to_have_text('单曲循环')
        expect(menu.locator('[aria-selected=true]')).to_have_text('随机播放')
        back()
        assert sel('mode').input_value()=='shuffle'
        if mobile:assert sel('detail').is_visible()
        choose('mode','whole')
        expect(sel('infinite')).to_have_attribute('aria-pressed','false')
        click('infinite')
        expect(sel('infinite')).to_have_attribute('aria-pressed','true')
        expect(sel('mode')).to_have_value('whole')
        click('infinite')
        expect(sel('infinite')).to_have_attribute('aria-pressed','false')
        expect(sel('mode')).to_have_value('whole')
        # Explicitly selecting the underlying mode also releases A/B.
        click('infinite')
        expect(sel('infinite')).to_have_attribute('aria-pressed','true')
        choose('mode','whole')
        expect(sel('infinite')).to_have_attribute('aria-pressed','false')
        choose('mode','list')
        if mobile:click('collapse')
        tools('showEffects')
        expect(sel('normalize')).not_to_be_checked()
        click('normalize')
        expect(sel('normalize')).to_be_checked()
        click('normalize')
        click(p.locator('#outputsList button[data-current=true]'))
        expect(sel('gainMode')).to_have_count(0)
        expect(p.locator('.eqFields input')).to_have_count(10)
        click('backOutputs')
        level=sel('level')
        expect(level).to_be_visible()
        palette.add(level.evaluate("e=>getComputedStyle(e).getPropertyValue('--track-paint')"))
        bar=level.bounding_box()
        x=bar['x']+.37*bar['width'];y=bar['y']+bar['height']/2
        if mobile:p.touchscreen.tap(x,y)
        else:p.mouse.click(x,y)
        saved=level.input_value()
        assert level.get_attribute("max")=="100" and 33<=int(saved)<=41
        expect(sel('volume')).to_have_value(saved)
        expect(sel('loudness')).to_have_text(saved+'%')
        back()
        if not mobile:
            click('mute');expect(sel('volume')).to_have_value('0')
            click('mute');expect(sel('volume')).to_have_value(saved)
        print(theme,'mobile' if mobile else 'desktop','controls and alignment passed',flush=True)
    assert len(palette)==5,palette
    if not mobile:
        sel('mode').focus();p.keyboard.press('Enter')
        sel('choicePopup').wait_for()
        p.keyboard.press('End');p.keyboard.press('Enter')
        expect(sel('mode')).to_have_value('once')
        sel('mode').press('ArrowUp');p.keyboard.press('Escape')
        expect(sel('mode')).to_have_value('once')
        p.keyboard.press('Enter');p.keyboard.press('Home');p.keyboard.press('Enter')
        expect(sel('mode')).to_have_value('list')
        expect(sel('infinite')).to_have_attribute('aria-pressed','false')
    else:click('expand')
    click('customize')
    popup('preset');back()
    assert sel('custom').is_visible()
    if mobile:
        slider=sel('fade').bounding_box()
        bottom=p.locator('#custom .bottom').bounding_box()
        assert slider['y']+slider['height']<bottom['y'],(slider,bottom)
    click('cancel')
    if mobile:click('collapse')
    tools('showTimer');choose('endAction','pause');back()
    tools('stats');choose('period','range');choose('rankBy','artist');back()
    expect(sel('summary')).to_contain_text('3 首歌曲')
    expect(p.locator('.external .formatTag')).to_have_text('NCM')
    click(p.locator('#songs .external .songButton'))
    expect(sel('message')).to_contain_text('网易云')
    click('playAll')
    expect(p.locator('body.playing')).to_have_count(1)
    expect(sel('total')).to_have_text('2')
    click('play')
    p.evaluate('window.oldRow=document.querySelector("#songs li.current")')
    click('play');p.wait_for_timeout(220);click('play')
    assert p.evaluate('window.oldRow && window.oldRow===document.querySelector("#songs li.current")')
    assert not errors,errors
    print('Dialog menus, broken NCM skip and stable list nodes passed')
    p.close()

if __name__=='__main__':
    with sync_playwright() as pw:
        b=pw.chromium.launch(channel='msedge',headless=True,args=['--mute-audio'])
        run(b,False);run(b,True)
        b.close()
