"""Exercise the offline album view and local NCM playback with original demos only."""
import base64
from hashlib import sha256
from io import BytesIO
import json
from pathlib import Path
import subprocess
import sys
import soundfile
from local_fixture import main_menu
from PIL import Image
from playwright.sync_api import sync_playwright, expect

ROOT=Path(__file__).resolve().parents[1]
VERSION=json.loads((ROOT/'package.json').read_text('utf-8'))['version']
NAMES=['潮汐之外','玻璃花房','凌晨快车']

def fixtures(page):
    # Build the artwork independently of the empty production library.
    jacket=BytesIO()
    Image.new('RGB',(512,512),(55,87,110)).save(jacket,format='JPEG')
    cover=base64.b64encode(jacket.getvalue()).decode('ascii')
    songs=[]
    src="""import {demoWrapper} from './tests/album-fixtures.mjs'
import {readFileSync} from 'node:fs'
const {index,art,flac}=JSON.parse(readFileSync(0,'utf8'))
const opts=flac?{data:Buffer.from(flac,'base64')}:{}
process.stdout.write(demoWrapper(index,Buffer.from(art,'base64'),opts))
"""
    for i,title in enumerate(NAMES):
        flac=''
        if i==1:
            y,rate=soundfile.read(ROOT/'assets/glass.mp3')
            buff=BytesIO()
            soundfile.write(buff,y,rate,format='FLAC')
            flac=base64.b64encode(buff.getvalue()).decode('ascii')
        data=json.dumps(dict(index=i,art=cover if i!=2 else '',flac=flac)).encode()
        content=subprocess.run(['node','--input-type=module','-e',src],cwd=ROOT,input=data,stdout=subprocess.PIPE,check=True).stdout
        songs.append({'name':str(i+1)+' '+title+'.ncm','mimeType':'application/octet-stream','buffer':content})
    songs.append(dict(name='3 凌晨快车.jpg',mimeType='image/jpeg',buffer=jacket.getvalue()))
    return songs

def ready(page):
    page.locator('#dock[aria-busy=false]').wait_for()

def visit(p,files,mobile):
    sel=lambda x:p.locator('#'+x)
    def click(e):
        if mobile:e.tap()
        else:e.click()
    keys=['reprise.v1.'+sha256(item['buffer']).hexdigest() for item in files[:3]]
    sel('files').set_input_files(files)
    expect(sel('heading')).to_have_text('本地音乐')
    expect(sel('title')).to_have_text(NAMES[0],timeout=16000)
    ready(p)
    expect(sel('songs').locator('li.external')).to_have_count(0)
    expect(sel('songs').locator('.formatTag')).to_have_count(3)
    assert sel('songs').locator('li').evaluate_all('rows=>rows.map(row=>row.dataset.id)')==keys
    assert '.ncm' in sel('files').get_attribute('accept')
    p.wait_for_function("()=>[...document.querySelectorAll('#songs .albumLink img')].every(img=>img.naturalWidth>0)")
    p.wait_for_function("()=>document.querySelector('#collectionCover').naturalWidth===512")
    for theme in ['classic','night','lines','paper','prism']:
        main_menu(p)
        click(sel('appearance'))
        sel('theme').select_option(theme)
        p.evaluate('repriseBack()')
        sel('find').fill('玻璃')
        expect(sel('songs').locator('li')).to_have_count(1)
        click(p.locator('#songs .albumLink').first)
        expect(sel('heading')).to_have_text('暮色航线')
        expect(sel('albumCredit')).to_have_text('余韵')
        expect(sel('songs').locator('li')).to_have_count(3)
        assert sel('collectionCover').is_visible()
        assert sel('albumBack').is_visible()
        assert sel('playAll').is_visible()
        assert p.evaluate("""()=>['body','main','.table','#library'].every(
            s=>{const e=document.querySelector(s);return e.scrollWidth<=e.clientWidth+1})"""),theme
        assert p.evaluate("!document.body.classList.contains('playing')")
        expect(sel('title')).to_have_text(NAMES[0])
        if mobile:assert p.evaluate("window.repriseBack()")
        else:p.keyboard.press('Escape')
        expect(sel('find')).to_have_value('玻璃')
        expect(sel('heading')).to_have_text('本地音乐')
        sel('find').fill('')
    click(sel('songs').locator('.albumLink').first)
    click(sel('playAll'))
    expect(p.locator('body.playing')).to_have_count(1)
    expect(sel('total')).to_have_text('3')
    if mobile:click(sel('expand'))
    for i in range(3):
        if i:click(sel('next'))
        expect(sel('title')).to_have_text(NAMES[i],timeout=18000)
        ready(p)
        p.wait_for_function("()=>energy()>.0003",timeout=6000)
        p.wait_for_function("()=>document.querySelector('#miniArt').naturalWidth>0")
        assert 'NCM' in sel('spec').text_content()
        click(sel('customize'))
        expect(sel('custom')).to_be_visible()
        expect(sel('a')).not_to_have_value('00:00.000')
        expect(sel('previewState')).to_be_visible()
        expect(sel('previewState')).to_contain_text('循环试听中')
        click(sel('cancel'))
        expect(sel('songs').locator('.current')).to_have_attribute('data-id',keys[i])
        p.wait_for_function("()=>JSON.parse(localStorage.getItem('reprise.session')).song===document.querySelector('li.current').dataset.id")
    click(sel('play'))
    if mobile:click(sel('collapse'))
    click(sel('albumBack'))
    click(sel('queue'))
    click(sel('tracks').locator('.albumLink').last)
    expect(sel('heading')).to_have_text('暮色航线')
    assert not sel('drawer').is_visible()
    assert p.evaluate('repriseBack()')
    print('Tap' if mobile else 'Pointer','5 themes, album return, NCM MP3 & FLAC, artwork, original IDs, queue and preview passed',flush=True)

def main():
    path=ROOT/(sys.argv[1] if len(sys.argv)>1 else 'dist/'+VERSION+'/Reprise.html')
    with sync_playwright() as pw:
        browser=pw.chromium.launch(channel='msedge',headless=True,args=['--mute-audio'])
        for mobile in (False,True):
            p=browser.new_page(viewport={'width':390,'height':844} if mobile else {'width':1300,'height':820},
                has_touch=mobile,is_mobile=mobile)
            errors=[]
            p.on('pageerror',lambda e:errors.append(str(e)))
            p.on('request',lambda req:errors.append(req.url) if req.url.startswith(('http://','https://')) else None)
            p.add_init_script("""
              const make=AudioContext.prototype.createAnalyser
              AudioContext.prototype.createAnalyser=function(){return window.probe=make.call(this)}
              window.energy=()=>{const a=new Float32Array(probe.fftSize)
                probe.getFloatTimeDomainData(a);return Math.max(...a.map(Math.abs))}
            """)
            p.set_default_timeout(10000)
            p.goto(path.resolve().as_uri())
            ready(p)
            visit(p,fixtures(p),mobile)
            assert not errors,errors
            p.close()
        browser.close()

if __name__=='__main__':main()
