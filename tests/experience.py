"""End-to-end offline tests with isolated local player profiles."""
from pathlib import Path
import io
import json
import math
import struct
import subprocess
import sys
from local_fixture import main_menu,tracks
import wave
from playwright.sync_api import sync_playwright,expect

ROOT=Path(__file__).resolve().parents[1]
player=ROOT/(sys.argv[1] if len(sys.argv)>1 else ("dist/"+json.loads((ROOT/"package.json").read_text("utf-8"))["version"]+"/Reprise.html"))

def example(name,frequency):
    sr=16000
    with io.BytesIO() as sink:
        with wave.open(sink,'wb') as w:
            w.setparams((1,2,sr,0,'NONE',''))
            w.writeframes(b''.join(struct.pack('<h',int(6500*math.sin(math.tau*i*frequency/sr))) for i in range(sr))*9)
        return {'name':name+'.wav','mimeType':'audio/wav','buffer':sink.getvalue()}

def audio_checks(browser):
    code=subprocess.run(['node','--input-type=module','-e',
        "import {build} from 'esbuild';const b=await build({entryPoints:['tests/advanced-render.mjs'],bundle:true,"
        "globalName:'Verify',write:false});process.stdout.write(b.outputFiles[0].text)"],
        check=True,capture_output=True,cwd=ROOT).stdout.decode('utf8')
    p=browser.new_page()
    p.add_script_tag(content=code)
    checks=p.evaluate("async()=>[...await Verify.verifyAdvanced(),...await Verify.segmentedOracle()]")
    assert all(c['wrong']==0 for c in checks),checks
    print('Finite and paged PCM verification',len(checks),'passed')
    p.close()

def choice(name,value):
    find(name).select_option(value)

def file_input(trigger,name,data):
    with p.expect_file_chooser() as chooser:
        click(trigger)
    chooser.value.set_files({'name':name,'mimeType':'application/octet-stream','buffer':data})

def download(trigger):
    with p.expect_download() as save:
        click(trigger)
    return save.value.path().read_bytes()

def dialog():
    return p.locator('dialog[open]').last

def esc():
    p.keyboard.press('Escape')
    p.wait_for_timeout(75)

def settle():
    p.locator('#dock[aria-busy=false]').wait_for()
    p.wait_for_timeout(200)

def update(field,val):
    item=find(field)
    item.fill(str(val))
    item.press('Tab')

def new_profile(browser):
    global p,find,click
    p=browser.new_page(viewport={'width':1270,'height':820})
    p.set_default_timeout(6500)
    p.on('pageerror',lambda e:errors.append(str(e)))
    p.on('request',lambda r:errors.append(r.url) if r.url.startswith(('https://','http://')) else None)
    p.goto(player.resolve().as_uri())
    settle()
    find=lambda i:p.locator('#'+i)
    click=lambda i:find(i).click()

def begin(browser,local_name):
    new_profile(browser)
    lrc={'name':local_name+'.lrc','mimeType':'text/plain','buffer':b'[00:00.00]zero\n[00:01.00]one\n[00:03.00]three\n[00:05.00]outro'}
    find('files').set_input_files([example(local_name,211),example('Tree',323),example('Broken sky',366),lrc])
    expect(find('title')).to_have_text(local_name)
    settle()

def make_preset(title,a,b,repeat):
    click('customize')
    click('duplicate')
    update('presetName',title)
    update('a',a);update('b',b)
    update('repeatCount',repeat)
    click('save')

def tools(which):
    if which=='showLyrics':
        click('expand');click('moreNow')
    elif which in ('selectMany', 'exportM3u'):
        if not find('contextRail').is_visible():click('moreTools')
    else:
        main_menu(p)
    click(which)

def area(sel):
    box=p.locator(sel).first.bounding_box()
    return (box['x']+box['width']/2,box['y']+box['height']/2)

with sync_playwright() as pw:
    browser=pw.chromium.launch(channel='msedge',headless=True,args=['--mute-audio'])
    audio_checks(browser)
    errors=[]
    begin(browser,'Song')
    make_preset('主体',1.2,4.5,2)
    make_preset('只听副歌',1.1,2.2,2)
    click('customize')
    assert find('preset').locator('option').count()==3
    choice('preset','0')
    assert find('repeatCount').input_value()=='2'
    assert find('a').input_value()=='00:01.200'
    click('cancel')
    click('expand');click('currentLine')
    expect(find('lyricLines')).to_contain_text('three')
    click('later')
    assert find('lyricOffset').input_value()=='100'
    esc();click('collapse')
    tools('selectMany')
    p.locator('#songs li input').nth(0).click()
    p.locator('#songs li input').nth(1).click()
    click('batchPlaylist')
    find('enterText').locator('input').fill('夜间歌单')
    click('confirmName')
    expect(find('heading')).to_have_text('夜间歌单')
    rows=p.locator('#songs .songButton')
    assert rows.count()==2
    start=area('#songs li:nth-child(2) .grip')
    end=area('#songs li:nth-child(1) .grip')
    p.mouse.move(*start);p.mouse.down()
    p.mouse.move(start[0],start[1]-9,steps=3)
    p.wait_for_timeout(220)
    p.mouse.move(end[0],end[1]-10,steps=15)
    p.wait_for_timeout(280);p.mouse.up();p.wait_for_timeout(230)
    assert rows.first.get_attribute('title')=='Tree.wav',rows.all_text_contents()
    if not find('contextRail').is_visible():click('moreTools')
    m3u=download('exportM3u')
    assert m3u.startswith(b'#EXTM3U') and m3u.count(b'#EXTINF')==2
    click('like')
    tools('transferLibrary')
    package=download('exportBundle')
    b=json.loads(package)
    assert len(b['lists'][0]['ids'])==2 and len(b['likes'])==1
    assert len(next(iter(b['songs'].values()))['presets'])==2
    assert b'.wav' not in package and b'zero' not in package and b'\\Users' not in package
    esc()
    print('Named presets, LRC, batch, drag ordering, local-only JSON/M3U8 verified')
    expect(find('infinite')).to_have_attribute('aria-pressed','false')
    expect(find('mode')).to_have_value('list')
    click('infinite')
    expect(find('infinite')).to_have_attribute('aria-pressed','true')
    # In a file-only browser the entire folder becomes offline on reload.
    # Keep the parked session even across a second cold start, then re-grant
    # the same content under a different name and in a different order.
    find('progress').evaluate("""e=>{e.value=String(Math.floor(+e.max*.18));e.dispatchEvent(new Event('change'))}""")
    last=p.evaluate("JSON.parse(localStorage.getItem('reprise.session'))")
    assert 1.55<last['time']<1.7 and last['remaining']==2, last
    for _ in range(2):
        p.reload();settle()
        expect(find('summary')).to_contain_text('3 首离线')
        assert p.evaluate("JSON.parse(localStorage.getItem('reprise.session'))")==last
    find('files').set_input_files([example('Tree',323),example('Moved',211)])
    expect(find('title')).to_have_text('Moved')
    settle()
    now=p.evaluate("JSON.parse(localStorage.getItem('reprise.session'))")
    assert all(last[k]==now[k] for k in ('song','ids','past','future','pending','mode'))
    assert abs(last['time']-now['time'])<.001
    assert find('play').get_attribute('aria-label')=='播放'
    expect(find('infinite')).to_have_attribute('aria-pressed','false')
    expect(find('mode')).to_have_value('list')
    click('infinite')
    expect(find('infinite')).to_have_attribute('aria-pressed','true')
    resumed=p.evaluate("JSON.parse(localStorage.getItem('reprise.session'))")
    assert resumed['remaining']==last['remaining']==2
    assert abs(last['time']-resumed['time'])<.001
    click('customize')
    expect(find('a')).to_have_value('00:01.100')
    expect(find('b')).to_have_value('00:02.200')
    expect(find('repeatCount')).to_have_value('2')
    click('cancel')
    print('Offline starts and content-based session restore verified')
    begin(browser,'Renamed')
    make_preset('主体',1.5,6,0)
    tools('transferLibrary')
    file_input('importBundle','Exchange.json',package)
    expect(find('matchCount')).to_contain_text('冲突 1 项')
    click('cancelTransfer')
    click('customize');assert find('a').input_value()=='00:01.500';click('cancel')
    tools('transferLibrary')
    file_input('importBundle','Exchange.json',package)
    expect(find('strategy')).to_have_value('keep')
    p.locator('#conflicts summary').first.click()
    expect(find('conflicts')).to_contain_text('00:01.500')
    expect(find('conflicts')).to_contain_text('00:01.200')
    expect(find('conflicts')).to_contain_text('只听副歌')
    p.locator('#conflicts select').first.select_option('merge')
    click('applyTransfer')
    click('customize')
    assert find('preset').locator('option').count()==4,find('preset').inner_text()
    click('cancel')
    tools('showLyrics')
    expect(find('lyricOffset')).to_have_value('100')
    esc();click('collapse')
    expect(find('playlistRows')).to_be_visible()
    p.locator('#playlistRows .playlistRow').first.click()
    assert not p.locator('dialog[open]').count()
    assert p.locator('#songs .songButton').count()==2
    assert 'Renamed' in find('songs').inner_text()
    main_menu(p)
    file_input('importM3u','copy.m3u8',m3u)
    expect(find('matchM3u')).to_contain_text('匹配 2 首')
    click('makeImported');click('confirmName')
    assert find('heading').inner_text()=='copy'
    print('Conflict preview, cancel, merge and path-independent import passed')
    new_profile(browser)
    album=tracks()
    fields=b''
    for key,value in [(b'TPE1',b'Ensemble'),(b'TALB',b'First Album')]:
        field=bytes(1)+value
        fields+=key+len(field).to_bytes(4,'big')+bytes(2)+field
    for item in album:
        item['buffer']=b'ID3'+bytes([3,0,0,0,0,0,len(fields)])+fields+item['buffer']
    find('files').set_input_files(album)
    expect(find('title')).to_have_text('潮汐之外')
    p.locator('#songs .songButton').first.click();settle()
    choice('mode','shuffle')
    first=find('title').text_content()
    click('next');settle()
    assert find('title').text_content()!=first
    click('prev');settle()
    assert find('title').text_content()==first
    p.locator('#songs .rowMore').nth(2).click()
    click('nextUp')
    click('next');settle()
    assert find('title').text_content()=='凌晨快车'
    click('play')
    click('queue')
    original=find('tracks').inner_text()
    click('close')
    p.reload();settle()
    find('files').set_input_files(album)
    expect(find('title')).to_have_text('凌晨快车')
    settle()
    assert find('mode').input_value()=='shuffle'
    click('queue');assert find('tracks').inner_text()==original;click('close')
    print('Shuffle, play-next and queue restore passed')
    tools('appearance')
    click('saver')
    assert p.locator('html').get_attribute('data-power')=='low'
    click('autoTheme');choice('nightTheme','lines');choice('dayTheme','lines')
    assert find('theme').input_value()=='lines'
    click('autoTheme');click('saver');esc()
    tools('showEffects')
    p.locator('#outputsList button[data-current=true]').click()
    expect(find('gainMode')).to_have_count(0)
    find('eq2').press('ArrowRight')
    assert find('value2').inner_text()=='+0.5'
    click('flat');assert find('value2').inner_text()=='0'
    click('backOutputs')
    expect(find('normalize')).not_to_be_checked()
    click('normalize')
    expect(find('normalize')).to_be_checked()
    click('normalize')
    esc()
    tools('stats')
    find('calendar').locator('summary').click()
    assert find('calendarGrid').locator('button').count()>=28
    assert len(download('statExport'))>50
    for category in ['artist','album']:
        choice('rankBy',category)
        expect(find('ranking')).to_contain_text('Ensemble' if category=='artist' else 'First Album')
    click('statClear');esc()
    assert '回跳' in find('ranking').inner_text()
    click('statClear');click('confirmActionButton')
    expect(find('statTime')).to_have_text('0 秒')
    esc()
    click('play')
    click('timer');update('minutes',0);update('seconds',3)
    click('noRanking');click('arm')
    p.locator("body.playing").wait_for(state="detached")
    tools('stats')
    find('statTime').wait_for()
    p.wait_for_timeout(300)
    assert find('statTime').inner_text() in ['0 秒','不足 1 秒','1 秒']
    print('Appearance, EQ, calendar, CSV, privacy and scoped clear passed')
    esc()
    p.evaluate("""() => {
      window.analysisCount=0
      window.Worker=new Proxy(window.Worker,{construct(C,args){
        window.analysisCount++
        return Reflect.construct(C,args)
      }})
      // 7 minutes, mono 16 kHz. The body stays in the browser's File.
      const size=420*16000*2, head=new Uint8Array(44), v=new DataView(head.buffer)
      for(const [at,label] of [[0,'RIFF'],[8,'WAVEfmt '],[36,'data']])
        head.set(new TextEncoder().encode(label),at)
      for(const [at,num] of [[4,size+36],[16,16],[24,16000],[28,32000],[40,size]])v.setUint32(at,num,true)
      for(const [at,num] of [[20,1],[22,1],[32,2],[34,16]])v.setUint16(at,num,true)
      const file=new File([head,new Uint8Array(size)],'Concert.wav',{type:'audio/wav'})
      const data=new DataTransfer()
      data.items.add(file)
      document.querySelector('#files').files=data.files
      document.querySelector('#files').dispatchEvent(new Event('change'))
    }""")
    expect(find('title')).to_have_text('Concert',timeout=15000)
    settle()
    assert p.evaluate('window.analysisCount')==0
    click('customize')
    expect(find('choiceText')).to_have_text('整曲保留',timeout=15000)
    assert p.evaluate('window.analysisCount')==1
    click('cancel')
    p.locator('#songs .songButton[title="潮汐之外.mp3"]').click()
    expect(find('title')).to_have_text('潮汐之外')
    settle();click('play')
    count=p.evaluate('window.analysisCount')
    p.locator('aside button[data-view=local]').click()
    p.locator('#songs .songButton[title="Concert.wav"]').click()
    expect(find('title')).to_have_text('Concert')
    settle()
    click('customize')
    expect(find('choiceText')).to_have_text('整曲保留')
    assert p.evaluate('window.analysisCount')==count
    click('cancel')
    print('Paged audio reopened without recomputing analysis')
    assert not errors, errors
    browser.close()
