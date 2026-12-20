"""Touch regression for reversible sweep selection and per-playlist editing."""
from pathlib import Path
import json
import struct
import sys

from playwright.sync_api import expect,sync_playwright
from browser import fixture
from local_fixture import seed,main_menu

ROOT=Path(__file__).resolve().parents[1]
VERSION=json.loads((ROOT/'package.json').read_text(encoding='utf8'))['version']
PAGE=ROOT/(sys.argv[1] if len(sys.argv)>1 else 'dist/'+VERSION+'/Reprise.html')

def check(browser):
    page=browser.new_page(has_touch=True,is_mobile=True,device_scale_factor=2,
                          viewport={'width':390,'height':835})
    page.set_default_timeout(6500)
    errors=[]
    page.on('pageerror',lambda e:errors.append(str(e)))
    page.on('request',lambda r:errors.append(r.url) if r.url.startswith('http') else None)
    page.goto(PAGE.resolve().as_uri())
    q=page.locator
    run=page.evaluate
    wait=page.wait_for_timeout
    seed(page)
    tone=fixture(False)
    data=[dict(name=f'测试曲 {i:02d}.wav',mimeType='audio/wav',
               buffer=tone[:46]+struct.pack('<h',i+3)+tone[48:]) for i in range(33)]
    q('#files').set_input_files(data)
    expect(q('#songs li')).to_have_count(36)
    q('#dock[aria-busy=false]').wait_for()
    wait(220)

    # Chromium delivers native pointer, touch, scrolling and synthesized click
    # events. Dispatching pointermove alone would miss touch cancellation.
    session=page.context.new_cdp_session(page)
    def touch(phase,x=0,y=0):
        points=[] if phase=='End' else [dict(x=x,y=y,id=1,radiusX=2,radiusY=2,force=.6)]
        session.send('Input.dispatchTouchEvent',dict(type='touch'+phase,touchPoints=points))
    def centre(locator):
        r=locator.bounding_box()
        return round(r['x']+r['width']/2),round(r['y']+r['height']/2)
    def target(sel,minimum=25):
        r=q(sel).bounding_box()
        assert r and r['width']>=minimum and r['height']>=minimum,(sel,r)
        assert q(sel).evaluate("""n=>{const r=n.getBoundingClientRect()
          return n.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2))}"""),(sel,r)
    def start(row):
        touch('Start',*centre(row))
        wait(465)
    def drag(row):
        touch('Move',*centre(row))
        wait(90)
    def end():
        touch('End')
        wait(130)
    def song(i):return q('#songs li .songButton').nth(i)
    def pool(i):return q('#songPool label').nth(i)
    def ids(sel='#songs li'):
        return q(sel).evaluate_all("nodes=>nodes.map(n=>n.dataset.id)")
    def selected(root='#songs li'):
        return q(root).evaluate_all("""nodes=>nodes.map((n,i)=>n.querySelector('input')?.checked?i:-1)
          .filter(i=>i>=0)""")
    def expect_rows(want,sel='#songs li'):
        got=selected(sel)
        assert got==want,(got,want)
    source=ids()
    current=q('#songs li.current').get_attribute('data-id')
    assert current and len(set(source))==36

    # Ordinary scrolling must never create a selection or start playback.
    x,y=centre(song(4))
    touch('Start',x,y)
    for step in range(1,7):
        touch('Move',x,y-28*step)
        wait(18)
    wait(140)
    end()
    wait(180)
    position="document.querySelector('main').scrollTop"
    assert run(position)>50 and not q('#batch').is_visible()
    assert q('#songs li.current').get_attribute('data-id')==current
    run(position+'=450')
    wait(190)
    original_y=centre(song(8))[1]
    start(song(8))
    assert abs(centre(song(8))[1]-original_y)<=1
    expect_rows([8])
    end()
    expect_rows([8])
    page.keyboard.press('Escape')
    expect(q('#batch')).to_be_hidden()
    assert abs(centre(song(8))[1]-original_y)<=1
    start(song(8))
    drag(song(10))
    expect_rows([8,9,10])
    drag(song(9))
    end()
    expect_rows([8,9])
    target('#batchPlaylist')
    expect(q('#batchPlaylist')).to_have_text('加入歌单 · 2')
    # Extend across a preselected item, retreat, then cross the start.
    start(song(7))
    drag(song(10))
    expect_rows([7,8,9,10])
    drag(song(6))
    end()
    expect_rows([6,7,8,9])
    # Starting on a selected row clears a range. Retraction restores old picks.
    start(song(7))
    drag(song(10))
    expect_rows([6])
    drag(song(8))
    end()
    expect_rows([6,9])
    # Hold over the progress rail, which overlaps the bottom of the scrollport.
    scroll=run(position)
    start(song(8))
    touch('Move',175,centre(q('#progress'))[1])
    wait(420)
    moved=run(position)
    range_ids=selected()
    assert moved>scroll+65 and max(range_ids)>=13 and range_ids==[6,*range(8,max(range_ids)+1)],(scroll,moved,range_ids)
    # Return past the sticky title and retract through the initial range.
    touch('Move',175,190)
    wait(320)
    assert run(position)<moved
    drag(song(9))
    end()
    expect_rows([6,8,9])
    stopped=run(position)
    wait(130)
    assert run(position)==stopped and q('#songs li.current').get_attribute('data-id')==current
    assert not run("document.body.classList.contains('playing')")
    print('Native scroll, anchored activation, selection, deselection, reversal and edge auto-scroll passed',flush=True)

    # Use the current selection to create a playlist. Only local files enter the pool.
    q('#batchPlaylist').tap()
    q('#enterText input').fill('回放验证')
    q('#confirmName').tap()
    expect(q('#heading')).to_have_text('回放验证')
    expect(q('#batch')).to_be_hidden()
    assert set(ids())=={source[i] for i in (6,8,9)}
    before=ids()
    target('#playlistAdd')
    target('#playlistRemove')
    q('#playlistAdd').tap()
    expect(q('#songPool label')).to_have_count(33)
    wait(290)
    pool_ids=ids('#songPool label')
    assert set(pool_ids)==set(source)-set(before)
    start(pool(1))
    drag(pool(4))
    expect_rows([1,2,3,4],'#songPool label')
    drag(pool(3))
    end()
    expect_rows([1,2,3],'#songPool label')
    expect(q('#poolAdd')).to_have_text('添加 · 3')
    q('#poolQuery').fill('测试曲 1')
    expect(q('#songPool label')).to_have_count(10)
    filtered=ids('#songPool label')
    q('#poolAll').tap()
    expect_rows(list(range(10)),'#songPool label')
    q('#poolQuery').fill('')
    expect(q('#songPool label')).to_have_count(33)
    chosen=set(pool_ids[1:4])|set(filtered)
    assert {pool_ids[i] for i in selected('#songPool label')}==chosen
    q('#poolAdd').tap()
    expect(q('#pickSongs')).to_be_hidden()
    inserted=ids()
    assert inserted[:len(before)]==before and set(inserted[len(before):])==chosen
    assert len(inserted)==len(set(inserted))
    q('#playlistAdd').tap()
    expect(q('#songPool label')).to_have_count(len(source)-len(inserted))
    assert not set(ids('#songPool label')).intersection(inserted)
    q('#poolAll').tap()
    page.keyboard.press('Escape')
    expect(q('#pickSongs')).to_be_hidden()
    assert ids()==inserted
    print('Playlist creation, direct multi-add, search, duplicate filtering and cancel passed',flush=True)

    q('#playlistRemove').tap()
    expect(q('#batch')).to_be_visible()
    q('#batch').evaluate('n=>n.scrollLeft=0')
    run(position+'=340')
    wait(160)
    first=song(4)
    row_y=centre(first)[1]
    start(first)
    drag(song(6))
    end()
    expect_rows([4,5,6])
    assert abs(centre(first)[1]-row_y)<=1
    remove=q('#batch').get_by_role('button',name='移出歌单')
    remove.tap()
    expect(q('#confirmAction')).to_be_visible()
    page.keyboard.press('Escape')
    expect(q('#confirmAction')).to_be_hidden()
    expect_rows([4,5,6])
    assert ids()==inserted
    remove.tap()
    q('#confirmActionButton').tap()
    remaining=inserted[:4]+inserted[7:]
    expect(q('#batch')).to_be_hidden()
    assert ids()==remaining
    assert run("JSON.parse(localStorage.getItem('reprise.playlists.v2'))[0].ids")==remaining
    q('.tabs [data-view=local]').tap()
    expect(q('#heading')).to_have_text('本地音乐')
    assert ids()==source
    assert current==q('#songs li.current').get_attribute('data-id')
    q('#mobileLists').tap()
    expect(q('#heading')).to_have_text('回放验证')
    assert ids()==remaining
    print('Delete confirmation, cancellation, original library and persisted membership passed',flush=True)

    for theme,w,h in [('classic',320,640),('lines',390,790),('night',360,740),
                      ('paper',380,710),('prism',393,838)]:
        page.set_viewport_size({'width':w,'height':h})
        main_menu(page)
        q('#appearance').tap()
        q('#theme').select_option(theme)
        page.keyboard.press('Escape')
        expect(q('#looks')).to_be_hidden()
        run(position+'=0')
        wait(220)
        for sel in ['.toolbar .brand','#moreTools','#playAll','#playlistAdd','#playlistRemove']:
            target(sel)
        q('#playlistAdd').tap()
        expect(q('#pickSongs')).to_be_visible()
        wait(250)
        pool(0).tap()
        for sel in ['#poolAll','#poolAdd','#poolQuery']:
            target(sel)
        expect_rows([0],'#songPool label')
        expect(q('#poolAdd')).to_be_enabled()
        page.keyboard.press('Escape')
        q('#playlistRemove').tap()
        expect(q('#batch')).to_be_visible()
        q('#batch').evaluate('n=>n.scrollLeft=0')
        q('#batchToggle').tap()
        expect_rows(list(range(len(remaining))))
        target('#batch button:nth-child(2)')
        q('#batchToggle').tap()
        expect_rows([])
        expect(q('#batchPlaylist')).to_be_disabled()
        run(position+'=520')
        wait(180)
        target('#batchToggle')
        expect(q('#batch').get_by_role('button',name='移出歌单')).to_be_disabled()
        assert run("""()=>['main','.toolbar','.table','#library'].every(sel=>{
          const e=document.querySelector(sel);return e.scrollWidth<=e.clientWidth+1})"""),theme
        before_cancel=centre(song(6))[1]
        page.keyboard.press('Escape')
        expect(q('#batch')).to_be_hidden()
        assert abs(centre(song(6))[1]-before_cancel)<=1,theme
        assert ids()==remaining
        print(theme,w,'menu, add, remove, select all, cancel, sticky controls passed',flush=True)

    # Night and paper layouts scroll the table instead of the main column.
    q('.tabs [data-view=local]').tap()
    page.set_viewport_size({'width':1140,'height':760})
    for theme in ('night','paper'):
        main_menu(page)
        q('#appearance').tap()
        q('#theme').select_option(theme)
        page.keyboard.press('Escape')
        expect(q('#looks')).to_be_hidden()
        wait(230)
        song(13).evaluate("n=>n.scrollIntoView({block:'center'})")
        wait(140)
        assert run("document.querySelector('.table').scrollTop")>120
        previous=centre(song(13))[1]
        start(song(13))
        end()
        expect_rows([13])
        assert abs(centre(song(13))[1]-previous)<=1,theme
        page.keyboard.press('Escape')
        expect(q('#batch')).to_be_hidden()
        assert abs(centre(song(13))[1]-previous)<=1,theme
    print('Independent desktop scrollports retained song positions',flush=True)
    assert not errors,errors
    page.close()

if __name__=='__main__':
    with sync_playwright() as pw:
        b=pw.chromium.launch(channel='msedge',headless=True,args=['--mute-audio'])
        check(b)
        b.close()
        print('Sweep and playlist regression passed')
