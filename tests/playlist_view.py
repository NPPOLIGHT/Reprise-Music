"""Offline regression for in-page navigation, stable play targets and artwork."""
import sys,json
from pathlib import Path
from playwright.sync_api import sync_playwright, expect
import io,wave,struct,math
def clip(i):
 with io.BytesIO() as buf:
  with wave.open(buf,'wb') as f:
   f.setparams((1,2,8000,0,'NONE',''))
   f.writeframes(b''.join(struct.pack('<h',int(4200*math.sin(math.tau*n*(200+i)/8000))) for n in range(8000))*8)
  return {'name':f'演奏家 - 曲目 {i:02d}.wav','mimeType':'audio/wav','buffer':buf.getvalue()}
pw=sync_playwright().start()
b=pw.chromium.launch(channel='msedge',headless=True,args=['--mute-audio'])
p=b.new_page(viewport=dict(width=1280,height=825))
p.set_default_timeout(6500)
errors=[]
p.on("pageerror",lambda e:errors.append(str(e)))
root=Path(__file__).resolve().parents[1]
version=json.loads((root/'package.json').read_text('utf8'))['version']
player=root/(sys.argv[1] if len(sys.argv)>1 else f'dist/{version}/Reprise.html')
p.goto(player.resolve().as_uri())
p.wait_for_selector('#dock[aria-busy=false]')
d=p.locator
t=p.evaluate
def tap(i):d('#'+i).click()
def settle():
 p.wait_for_selector('#dock[aria-busy=false]');p.wait_for_timeout(130)
d('#files').set_input_files([clip(i)for i in range(65)])
expect(d('#songs .song')).to_have_count(65)
settle()
expect(d('#contextRail')).to_be_visible()
tap('selectMany');d('#batch button').first.click();tap('batchPlaylist')
d('#enterText input').fill('雨夜协奏曲')
tap('confirmName')
expect(d('#heading')).to_have_text('雨夜协奏曲')
for theme,x,y in [('prism',1280,820),('classic',1230,725),('night',1150,760),('paper',810,670),('lines',820,640),('prism',360,760),('paper',380,690),('night',320,645),('lines',385,700),('classic',380,760)]:
 p.set_viewport_size(dict(width=x,height=y))
 t("theme=>document.documentElement.dataset.theme=theme",theme)
 p.wait_for_timeout(90)
 for index in [36,63]:
  row=d('#songs .songButton').nth(index)
  row.evaluate("(n)=>{n.scrollIntoView({block:'center'});window.clicked=n}")
  p.wait_for_timeout(45)
  pos="()=>['main','.table'].map(s=>document.querySelector(s).scrollTop)"
  before=t(pos)
  row.click()
  settle()
  after=t(pos)
  same=t('clicked.isConnected')
  if index==36 or before!=after:print(theme,x,index,before,after,same,flush=True)
  assert max(before)>500
  assert same and before==after and t('clicked.closest("li").classList.contains("current")'),(theme,x,index,before,after)
print('errors',errors)
t("document.documentElement.dataset.theme='prism';document.querySelector('main').scrollTop=0")
from base64 import b64decode
# Select a wide striped local photo. The left crop is intentionally distinct.
pic=t("""()=>{const c=document.createElement('canvas');c.width=480;c.height=180
const g=c.getContext('2d')
for(const [i,v] of ['red','lime','blue'].entries()){g.fillStyle=v;g.fillRect(i*160,0,160,180)}
return c.toDataURL().split(',')[1]}""")
def choose():
 with p.expect_file_chooser() as fc:tap('pickArt')
 fc.value.set_files(dict(name='choice.png',mimeType='image/png',buffer=b64decode(pic)))
 expect(d('#saveArt')).to_be_enabled()
def image_url():return d('#collectionCover').get_attribute('src')
p.set_viewport_size(dict(width=360,height=720))
expect(d('#playlistRows')).to_be_visible()
tap('editPlaylistCover')
choose()
p.keyboard.press('Escape')
assert not t("JSON.parse(localStorage['reprise.playlists.v2'])[0].art")
tap('editPlaylistCover')
choose()
target=d('#coverEditor canvas')
zoom=d('#coverEditor input[type=range]')
zoom.press('End')
r=target.bounding_box()
for _ in range(4):
 p.mouse.move(r['x']+5,r['y']+20);p.mouse.down()
 p.mouse.move(r['x']+r['width']*.9,r['y']+20,steps=6);p.mouse.up()
pixel=target.evaluate("c=>Array.from(c.getContext('2d').getImageData(256,256,1,1).data)")
assert pixel[0]>235 and pixel[1]<20,pixel
tap('saveArt')
expect(d('#coverEditor')).to_have_count(0)
expect(d('#collectionCover')).to_have_attribute('data-art',__import__('re').compile('.+'))
p.wait_for_timeout(150)
custom=image_url()
assert custom and custom==d('#playlistRows img').get_attribute('src')
tap('managePlaylists')
d('.listCard button[title=重命名]').first.click()
d('#enterText input').fill('晚风 · Acoustic')
tap('confirmName')
expect(d('#heading')).to_have_text('晚风 · Acoustic')
p.reload()
settle()
tap('mobileLists')
expect(d('#heading')).to_have_text('晚风 · Acoustic')
expect(d('#collectionCover')).to_have_attribute('src',custom)
tap('editPlaylistCover')
expect(d('#coverEditor input[type=range]')).to_have_value('400')
tap('resetArt')
expect(d('#coverEditor')).to_have_count(0)
assert not t("JSON.parse(localStorage['reprise.playlists.v2'])[0].art")
assert image_url()!=custom
assert not errors,errors
print('Playlist artwork save, drag, cancel, reload, rename and removal passed')
b.close();pw.stop()