"""Exercise staged loop auditions using the normal demo player with synthetic review results."""
from pathlib import Path
from local_fixture import seed
import json
import subprocess
import sys

from playwright.sync_api import expect, sync_playwright

ROOT = Path(__file__).resolve().parents[1]
VERSION = json.loads((ROOT/'package.json').read_text('utf-8'))['version']

# Expose only the review boundary. The editor, preset book, transport and
# UI all run together, without depending on the demo's current ranking.
HARNESS = r"""
import {build} from 'esbuild'
import {readFileSync} from 'node:fs'
const review = `
// The player's ordinary demo path uses the Web Audio clock. Record the
// actual scheduled duration, ignoring early cancellation of a prior voice.
window.heard=[]
const starts=new WeakMap()
const start=AudioBufferSourceNode.prototype.start,stop=AudioBufferSourceNode.prototype.stop
AudioBufferSourceNode.prototype.start=function(at,...args) {
  starts.set(this,at)
  return start.call(this,at,...args)
}
AudioBufferSourceNode.prototype.stop=function(at,...args) {
  const duration=at-starts.get(this)
  if(this.loop && duration>.1)window.heard.push(duration)
  starts.delete(this)
  return stop.call(this,at,...args)
}
window.review = (mode='all',trim=false)=>{
  cancelDeep()
  const rate=track.data.sampleRate
  const pick=(tier,method,start,seconds,bars=0,beatsPerBar=4)=>({
    kind:'match',tier,method,strong:tier==='strict'||tier==='natural',
    a:start*rate,b:(start+seconds)*rate,fade:0,bars,beatsPerBar
  })
  const strict=pick('strict','wave',8,16,8), natural=pick('natural','bar',6,24,16,3)
  const alternate=pick('natural','phrase',9,26),long=pick('long','rhythm',5,32,16)
  const wide={...pick('wide','spectrum',2,40),continuation:'diverges'}
  const more=Array.from({length:7},(_,i)=>pick(undefined,'pickup',i+1,41+i))
  more[6].continuation='short'
  const breath={...pick(undefined,'breath',8,48),fade:Math.round(2.125*rate)}
  track.choices=mode==='all'?[strict,natural,alternate,long,wide,...more]:
    mode==='breath'?[strict,natural,breath]:
    mode==='brief'?[pick('strict','wave',6,2)]:
    mode==='sparse'?[natural,long]:mode==='tag'?[{...natural,kind:'tag',tier:undefined}]:[]
  track.fallback=trim?{points:{a:rate*1.25,b:track.data.length-2*rate,fade:0},source:'edges'}:
    {points:{a:0,b:track.data.length,fade:0},source:'full'}
  track.deep=mode==='sparse'
  publishReview(track)
}
window.audit=()=>({previewing:transport.previewing,frame:transport.mainPosition,
  playing:transport.playing,book:JSON.parse(localStorage.getItem(track.key)??'null')})
`
const result=await build({
  entryPoints:['src/main.ts'],bundle:true,write:false,platform:'browser',target:'chrome105',
  plugins:[{name:'tier-editor',setup(b){
    b.onLoad({filter:/[/\\]app\.ts$/},({path})=>({contents:readFileSync(path,'utf8')+'\n'+review,loader:'ts'}))
  }}]
})
process.stdout.write(result.outputFiles[0].text)
"""


def fixture(source):
    html = source.read_text('utf-8')
    app = subprocess.check_output(['node', '--input-type=module', '-e', HARNESS], cwd=ROOT).decode('utf-8')
    start = html.index(';\n', html.index('const REPRISE_VERSION='))+2
    return html[:start]+app.replace('</script', '<\\/script')+html[html.index('</script>', start):]


def check(page, html, mobile):
    page.route('**/*', lambda route: route.fulfill(content_type='text/html', body=html))
    page.goto('https://appassets.androidplatform.net/reprise.html')
    page.locator('#dock[aria-busy=false]').wait_for()
    seed(page)
    el = page.locator
    action = page.tap if mobile else page.click

    def tier(key):
        return '#tierChoices [data-tier='+key+']'

    def points():
        return el('#a').input_value(), el('#b').input_value()

    def audit():
        return page.evaluate('audit()')

    if mobile:
        action('#expand')
    action('#customize')
    expect(el('#choiceText')).not_to_have_text('自动选点中')
    page.evaluate('review()')
    expect(el('#choiceText')).to_have_text('自动匹配')
    assert el('#tierChoices small').all_text_contents() == ['00:16','00:24','00:32','00:40']
    expect(el('#hint')).to_contain_text('估计 4 拍 × 8 小节')
    expect(el('#hint')).to_contain_text('波形复现')
    expect(el('#choiceCount')).to_contain_text('12 个候选')
    before = audit()
    def check_length(duration):
        page.wait_for_function('duration=>Math.abs(heard.at(-1)-duration)<.0001',arg=duration)

    def after(seconds):
        el('#previewAfter').fill(str(seconds))
        el('#previewAfter').press('Enter')
    expect(el('#original,#previewLength,#previewShort,#previewLong')).to_have_count(0)
    expect(el('#previewAfter')).to_have_value('4')
    action(tier('strict'))
    check_length(8)
    after(16)
    check_length(20)
    assert audit()['frame']==before['frame']
    action('#preview')
    assert audit()==before
    page.evaluate("review('brief')")
    action(tier('strict'))
    check_length(6)  # Four seconds into B, no second jump for a two-second loop.
    action('#preview')
    assert audit()==before
    page.evaluate('review()')
    action(tier('natural'))
    check_length(20)
    action('#preview')
    action('#blind')
    expect(el('#issues')).to_contain_text('接错乐句')
    for selector in ['#hear1','#hear2']:
        page.evaluate("heard.length=0")
        action(selector)
        check_length(20)
    action('#backToSong')
    action('#leaveBlind')
    assert audit()==before
    after(4)
    action('#preview')
    check_length(8)
    action('#preview')
    assert audit()==before
    for width, height in ([(320,568),(568,320)] if mobile else [(1280,800)]):
        page.set_viewport_size(dict(width=width, height=height))
        for theme in ['classic','night','paper','lines','prism']:
            page.evaluate('theme=>document.documentElement.dataset.theme=theme',theme)
            el('#tierChoices').evaluate("e=>e.scrollIntoView({block:'center'})")
            assert page.evaluate("""()=>{
              const root=document.querySelector('#custom')
              const keys=Array.from(document.querySelectorAll('#tierChoices button'))
              return root.scrollWidth<=root.clientWidth+1 && keys.every(e=>{
                const r=e.getBoundingClientRect()
                return e.offsetTop===keys[0].offsetTop && e.offsetWidth>=44 && e.offsetHeight>=44 &&
                  e.scrollWidth<=e.clientWidth+1 && e.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2))
              })
            }"""), (theme,width,height)
            after(16)
            expect(el('#previewAfter')).to_have_value('16')
            el('#previewRange').evaluate("e=>e.scrollIntoView({block:'center'})")
            assert el('#previewRange').evaluate("""root=>Array.from(root.querySelectorAll('input')).every(e=>{
                const r=e.getBoundingClientRect()
                return r.width>=44 && r.height>=30 && r.left>=0 && r.right<=innerWidth &&
                  e.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2))
            })"""), (theme,width,height)
            after(4)
            action(tier('natural'))
            expect(el('#previewState')).to_be_visible()
            assert points()==('00:06.000','00:30.000')
            expect(el('#hint')).to_contain_text('估计 3 拍 × 16 小节')
            expect(el('#hint')).to_contain_text('小节对齐')
            expect(el(tier('natural'))).to_have_attribute('aria-pressed','true')
            action(tier('long'))
            expect(el('#hint')).to_contain_text('错拍')
            expect(el('#hint')).to_contain_text('节奏相似')
            assert audit()['previewing'] and audit()['frame']==before['frame']
            el('#fade').evaluate("e=>e.scrollIntoView({block:'center'})")
            assert page.evaluate("""()=>['#fadeShort','#fadeLong','#fade','#fadeMs'].every(s=>{
                const e=document.querySelector(s),r=e.getBoundingClientRect()
                return r.width>=44 && r.left>=0 && r.right<=innerWidth &&
                  e.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2))
            })"""), (theme,width,height)
    if mobile:
        page.set_viewport_size(dict(width=320,height=640))

    # A late result changes the available shortcuts only after playback
    # returns, and can neither change A/B nor break the open menu's indices.
    page.evaluate("review('sparse')")
    action(tier('wide'))
    assert points()==('00:02.000','00:42.000')
    assert audit()['previewing']
    expect(el('#hint')).to_contain_text('频谱匹配')
    expect(el('#hint')).to_contain_text('后续乐句不同，仅供试听')
    expect(el(tier('wide'))).to_have_attribute('aria-label', '试听最长 · 频谱匹配 · 00:40 · 后续乐句不同')
    action('#preview')
    assert points()==('00:02.000','00:42.000')
    expect(el(tier('strict'))).to_be_disabled()
    expect(el(tier('wide'))).to_be_disabled()
    expect(el('#hint')).to_contain_text('暂无严选')
    action('#cancel')
    assert audit()==before

    action('#customize')
    expect(el('#choiceText')).to_have_text('自动匹配')
    expect(el('#hint')).to_contain_text('已完成深度分析')
    page.evaluate('review()')
    action('#choices')
    rows = el('#choicePopup .optionText')
    expect(rows).to_have_count(14)
    methods = ['波形复现','保底 · 整曲保留','波形复现','小节对齐','乐句重复','节奏相似','频谱匹配']+['尾段短句']*7
    assert all(method in label for method,label in zip(methods,rows.all_text_contents()))
    expect(rows.nth(6)).to_contain_text('后续乐句不同')
    expect(rows.nth(13)).to_contain_text('后续不足')
    assert rows.evaluate_all("""nodes=>nodes.every(row=>{
        const r=row.getBoundingClientRect()
        return row.clientWidth>=150 && row.scrollWidth<=row.clientWidth+1 &&
          r.height>=35 && r.height<=50 && r.x>=0 && r.right<=innerWidth
    })""")
    page.evaluate("review('sparse')")
    expect(rows).to_have_count(14)
    action('#choicePopup [data-value="11"]')
    assert points()==('00:07.000','00:54.000')
    expect(el('#hint')).to_contain_text('尾段短句')
    expect(el('#hint')).to_contain_text('后续不足，仅供试听')
    action('#preview')
    page.evaluate('review()')
    el('#choices').select_option('2')
    expect(el('#previewState')).to_be_visible()
    expect(el('#choiceText')).to_have_text('自然 2')
    expect(el('#hint')).to_contain_text('乐句重复')
    assert points()==('00:09.000','00:35.000')
    assert audit()['previewing'] and audit()['book']==before['book']
    action('#save')
    saved=audit()
    assert not saved['playing'] and saved['book']['selected']=='主体'
    assert len(saved['book']['presets'])==1
    assert saved['book']['presets'][0]['selection']['a']==9*saved['book']['presets'][0]['rate']
    action('#customize')
    expect(el('#choiceText')).to_have_text('手动设置')
    action(tier('strict'))
    action('#cancel')
    assert audit()==saved
    action('#customize')
    action(tier('natural'))
    action('#reset')
    action('#save')
    assert audit()['book']['presets']==saved['book']['presets'] and not audit()['book']['selected']

    action('#customize')
    action('[data-step="a+"]')
    prev=points()
    page.evaluate("review('sparse')")
    assert points()==prev
    action('#cancel')
    action('#customize')
    for mode,name in [('tag','文件标记'),('none','整曲保留')]:
        page.evaluate('m=>review(m)',mode)
        expect(el('#choiceText')).to_have_text(name)
        expect(el('#tierChoices')).to_be_hidden()
    # The automatic full/trimmed result appears only once. With phrase
    # suggestions available the separate fallback remains directly audible.
    expect(el('#choices option')).to_have_count(1)
    page.evaluate("review('none',true)")
    expect(el('#choices option')).to_have_count(1)
    expect(el('#choiceText')).to_have_text('去除首尾弱声')
    expect(el('#hint')).to_contain_text('保留曲中停顿')
    trimmed = points()
    assert trimmed[0]=='00:01.250'
    page.evaluate("review('all',true)")
    assert points()==('00:08.000','00:24.000')
    action('#choices')
    expect(rows).to_have_count(14)
    fallback = '#choicePopup [data-value="fallback"]'
    expect(el(fallback)).to_contain_text('保底 · 去除首尾弱声')
    assert el(fallback+' .optionText').evaluate(
        'e=>e.scrollWidth<=e.clientWidth+1 && e.getBoundingClientRect().height<=50')
    initial=audit()
    action(fallback)
    expect(el('#previewState')).to_be_visible()
    assert points()==trimmed and audit()['previewing'] and audit()['book']==initial['book']
    expect(el('#hint')).to_contain_text('保留曲中停顿')
    expect(el('#choiceCount')).to_contain_text('12 个候选')
    assert el('#choiceLabel').evaluate('e=>e.scrollWidth<=e.clientWidth+1 && e.getBoundingClientRect().right<=innerWidth')
    page.evaluate("review('sparse')")
    action('#preview')
    assert points()==trimmed
    action('#cancel')
    assert audit()==initial
    action('#customize')
    el('#choices').select_option('fallback')
    expect(el('#previewState')).to_be_visible()
    assert points()[0]=='00:00.000' and audit()['previewing']
    expect(el('#hint')).to_contain_text('保留整曲')
    action('#cancel')
    assert audit()==initial
    action('#customize')
    page.evaluate("review('all',true)")
    el('#choices').select_option('fallback')
    action('#save')
    book=audit()['book']
    user=next(p for p in book['presets'] if p['name']==book['selected'])
    assert user['selection']['a']==1.25*user['rate']
    action('#customize')
    expect(el('#choiceText')).to_have_text('手动设置')
    assert points()==trimmed
    action('#cancel')
    # The long transition is an opt-in audition even with a saved preset.
    initial=audit()
    action('#customize')
    page.evaluate("review('breath')")
    assert points()==trimmed
    expect(el('#choiceText')).to_have_text('手动设置')
    action('#choices')
    option='#choicePopup [data-value="2"]'
    expect(el(option)).to_contain_text('舒展回环 · 交叠 2.125 秒')
    assert el(option+' .optionText').evaluate('e=>e.scrollWidth<=e.clientWidth+1 && e.getBoundingClientRect().height<=50')
    action(option)
    assert points()==('00:08.000','00:56.000')
    expect(el('#choiceText')).to_have_text('舒展回环')
    expect(el('#hint')).to_contain_text('尾奏与前奏交叠 2.125 秒')
    expect(el('#tierChoices [aria-pressed=true]')).to_have_count(0)
    expect(el('#previewState')).to_be_visible()
    expect(el('#fadeLong')).to_have_attribute('aria-pressed','true')
    expect(el('#fade')).to_have_attribute('max','3000')
    expect(el('#fade')).to_have_value('2125')
    expect(el('#fadeMs')).to_have_value('2125')
    action('#cancel')
    assert audit()==initial

    # The short range stays precise. Entering a longer duration selects the
    # extended range without changing the loop points or the saved selection.
    action('#customize')
    action(tier('strict'))
    action('#preview')
    expect(el('#fade')).to_have_attribute('max','250')
    action('#fadeLong')
    expect(el('#fade')).to_have_attribute('max','3000')
    expect(el('#fade')).to_have_value('0')
    el('#fadeMs').fill('2125')
    el('#fadeMs').press('Enter')
    expect(el('#fade')).to_have_value('2125')
    el('#fadeMs').fill('3001')
    el('#fadeMs').press('Enter')
    expect(el('#fadeMs')).to_have_value('2125')
    el('#fade').press('ArrowRight')
    expect(el('#fadeMs')).to_have_value('2126')
    action('#fadeShort')
    expect(el('#fade')).to_have_value('250')
    expect(el('#fade')).to_have_attribute('max','250')
    el('#fadeMs').fill('43')
    el('#fadeMs').press('Enter')
    expect(el('#fade')).to_have_value('43')
    el('#fadeMs').fill('2125')
    el('#fadeMs').press('Enter')
    expect(el('#fade')).to_have_value('2125')
    expect(el('#fadeLong')).to_have_attribute('aria-pressed','true')
    el('#a').fill('0.125')
    el('#a').press('Enter')
    expect(el('#fadeLong')).to_be_disabled()
    expect(el('#fade')).to_have_attribute('max','125')
    expect(el('#fadeMs')).to_have_value('125')
    action('#cancel')
    assert audit()==initial
    action('#customize')
    el('#choices').select_option('2')
    action('#save')
    book=audit()['book']
    user=next(p for p in book['presets'] if p['name']==book['selected'])
    assert abs(user['selection']['fade']/user['rate']-2.125)<.00002
    action('#customize')
    expect(el('#fadeMs')).to_have_value('2125')
    action('#cancel')
    print('Touch' if mobile else 'Desktop', 'five themes, audition switching, late analysis, drafts, fallback and long transitions passed')


def main():
    html = fixture(ROOT / (sys.argv[1] if len(sys.argv)>1 else 'dist/'+VERSION+'/Reprise.html'))
    with sync_playwright() as pw:
        browser = pw.chromium.launch(channel='msedge',headless=True,args=['--mute-audio'])
        for mobile in (False,True):
            page=browser.new_page(viewport=dict(width=320,height=640) if mobile else dict(width=1280,height=800),
                                  is_mobile=mobile,has_touch=mobile)
            page.set_default_timeout(5500)
            errors=[]
            page.on('pageerror',lambda error:errors.append(str(error)))
            check(page,html,mobile)
            assert not errors,errors
            page.close()
        browser.close()


if __name__=='__main__':
    main()
