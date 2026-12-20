"""Synthetic FLAC, blind comparison, timed lyrics and date-specific privacy checks."""
from pathlib import Path
import json
import io
import struct
import sys
from local_fixture import tracks,main_menu
import numpy as np
import soundfile as sf
from playwright.sync_api import sync_playwright, expect

ROOT=Path(__file__).resolve().parents[1]
PLAYER=ROOT/(sys.argv[1] if len(sys.argv)>1 else ("dist/"+json.loads((ROOT/"package.json").read_text("utf-8"))["version"]+"/Reprise.html"))

def flac_fixture():
    # Replace only Vorbis comments in this synthetic in-memory test recording.
    rate=48000
    t=np.arange(rate*14)/rate
    tone=.23*np.sin(2*np.pi*331*t)
    audio=io.BytesIO()
    sf.write(audio,np.column_stack((tone,np.roll(tone,7))),rate,format='FLAC')
    raw=audio.getvalue()
    comments=['TITLE=同舟','ALBUM=夜阑','ARTIST=余韵测试','LYRICS=[00:00.00]船灯\n[00:02.00]天色',
        'REPLAYGAIN_TRACK_GAIN=-4.0 dB','REPLAYGAIN_TRACK_PEAK=0.74',
        'REPLAYGAIN_ALBUM_GAIN=-7.0 dB','LOOPSTART=24000','LOOPLENGTH=192000']
    def field(value):
        encoded=value.encode('utf8')
        return struct.pack('<I',len(encoded))+encoded
    tags=field('test')+struct.pack('<I',len(comments))+b''.join(map(field,comments))
    end=4
    while True:
        last=raw[end]&128
        end+=4+int.from_bytes(raw[end+1:end+4],'big')
        if last:
            break
    assert raw[:4]==b'fLaC' and int.from_bytes(raw[5:8],'big')==34
    return raw[:4]+b'\x00'+raw[5:42]+b'\x84'+len(tags).to_bytes(3,'big')+tags+raw[end:]

def verify(browser):
    p=browser.new_page(viewport={'width':1230,'height':790})
    p.set_default_timeout(9000)
    errors=[]
    p.on('pageerror',lambda e:errors.append(str(e)))
    p.on('request',lambda r:errors.append(r.url) if r.url.startswith(('https://','http://')) else None)
    p.goto(PLAYER.resolve().as_uri())
    p.locator('#dock[aria-busy=false]').wait_for()
    find=lambda key:p.locator('#'+key)
    click=lambda key:find(key).click()
    def escape():
        p.keyboard.press('Escape')
        p.wait_for_timeout(100)
    def seek(seconds):
        find('progress').evaluate("(q,n)=>{q.value=q.max*n/14;q.dispatchEvent(new Event('change'))}",seconds)
    def tools(key):
        main_menu(p)
        click(key)

    find('files').set_input_files([{'buffer':flac_fixture(),'name':'余韵测试.flac','mimeType':'audio/flac'},tracks()[0]])
    expect(find('title')).to_have_text('同舟')
    expect(find('currentLine')).to_have_text('船灯')
    tools('showEffects')
    # Embedded ReplayGain values must not opt the listener into normalization.
    expect(find('normalize')).not_to_be_checked()
    expect(find('level')).to_have_value('75')
    expect(find('normalizationStatus')).not_to_contain_text('-4.0 dB')
    p.locator('#outputsList button[data-current=true]').click()
    expect(p.locator('#gainMode,#gainReadout')).to_have_count(0)
    assert p.locator('.eqBand input').evaluate_all('els=>els.every(el=>el.valueAsNumber===0)')
    click('backOutputs')
    escape()
    seek(2.6)
    expect(find('currentLine')).to_have_text('天色')
    original=p.evaluate("JSON.parse(localStorage.getItem('reprise.session')).time")
    click('customize')
    assert find('a').input_value()=='00:00.500' and find('b').input_value()=='00:04.500'
    click('blind')
    assert find('reveal').is_disabled()
    click('hear1');p.wait_for_timeout(285)
    assert find('reveal').is_disabled()
    expect(find('currentLine')).to_have_text('天色')
    click('hear2');p.wait_for_timeout(340)
    expect(find('currentLine')).to_have_text('天色')
    click('backToSong')
    expect(find('play')).to_have_attribute('aria-label','播放')
    assert abs(p.evaluate("JSON.parse(localStorage.getItem('reprise.session')).time")-original)<.0001
    # Exercise both possible mappings without judging a real song by ear.
    p.locator('input[name=issues1]').first.check()
    p.locator('input[name=issues2]').last.check()
    find('preference').select_option('0')
    click('reveal')
    expect(find('verdict')).to_contain_text('难以区分')
    history=find('blindHistory').text_content()
    assert '断句' in history and '音量突变' in history
    click('again')
    expect(find('reveal')).to_be_disabled()
    click('leaveBlind');click('cancel')
    tools('stats')
    expect(find('statTime')).to_have_text('0 秒')
    escape()
    # Whole-song repeat must play past the file's embedded 4.5 s end.
    find('mode').select_option('whole')
    expect(find('infinite')).to_have_attribute('aria-pressed','false')
    seek(3.88);click('play')
    expect(find('elapsed')).to_have_text('00:05',timeout=3200)
    expect(find('currentLine')).to_have_text('天色')
    click('play')
    seek(3.88)
    click('infinite')
    expect(find('infinite')).to_have_attribute('aria-pressed','true')
    expect(find('mode')).to_have_value('whole')
    click('play')
    expect(find('currentLine')).to_have_text('船灯',timeout=3200)
    click('play')
    print('Ignored FLAC gain tags, loop markers, synced lyrics, blind return, issue flags and exclusion passed')

    # The test profile contains no user records. Exercise two separate dates
    # so selecting one cannot accidentally wipe the other date's listening.
    p.evaluate("""async()=>{
      const db=await new Promise((y,n)=>{const q=indexedDB.open('reprise-listening')
        q.onsuccess=()=>y(q.result);q.onerror=n})
      const tx=db.transaction('days','readwrite')
      for (const [day,title,ms] of [['2025-05-01','春日',17000],['2025-05-02','船上',25000]]) {
        tx.objectStore('days').put({day,id:'test-'+day,title,artist:'余韵测试',album:'夜阑',ms,returns:1})
      }
      await new Promise((y,n)=>{tx.oncomplete=y;tx.onerror=n})
      db.close()
    }""")
    tools('stats')
    find('period').select_option('range')
    find('dateFrom').fill('2025-05-01');find('dateTo').fill('2025-05-02')
    expect(find('statTime')).to_have_text('42 秒')
    expect(find('statSongs')).to_have_text('2 首')
    find('rankBy').select_option('artist')
    expect(find('ranking').locator('li')).to_have_count(1)
    expect(find('ranking')).to_contain_text('余韵测试')
    find('dateTo').fill('2025-05-01')
    expect(find('statTime')).to_have_text('17 秒')
    with p.expect_download() as save:
        click('statExport')
    content=save.value.path().read_bytes().decode('utf-8-sig')
    assert '春日' in content and '船上' not in content and '17.000' in content
    click('statClear');click('confirmActionButton')
    expect(find('statTime')).to_have_text('0 秒')
    find('dateTo').fill('2025-05-02')
    expect(find('statTime')).to_have_text('25 秒')
    find('period').select_option('0')
    expect(find('statSongs')).to_have_text('2 首')
    before=find('statTime').inner_text()
    recent=p.evaluate("localStorage.getItem('reprise.recent')")
    escape()
    click('timer')
    find('minutes').fill('0');find('seconds').fill('4')
    click('noRanking');click('arm')
    p.locator('#songs .songButton').nth(1).click()
    p.locator('body.playing').wait_for()
    p.locator('body.playing').wait_for(state='detached')
    assert p.evaluate("localStorage.getItem('reprise.recent')")==recent
    tools('stats')
    expect(find('statTime')).to_have_text(before)
    expect(find('statSongs')).to_have_text('2 首')
    assert not errors,errors
    print('Custom date range, date-only CSV, selective clear and private sleep playback passed')

if __name__=='__main__':
    with sync_playwright() as pw:
        browser=pw.chromium.launch(channel='msedge',headless=True,args=['--mute-audio'])
        verify(browser)
        browser.close()
