"""Verify incremental hashing, an update, a move and a reconnection of synthetic files."""
from pathlib import Path
import json
import sys
ROOT=Path(__file__).resolve().parents[1]
PLAYER=ROOT/(sys.argv[1] if len(sys.argv)>1 else ("dist/"+json.loads((ROOT/"package.json").read_text("utf-8"))["version"]+"/Reprise.html"))
import time
from playwright.sync_api import sync_playwright,expect
with sync_playwright() as pw:
 b=pw.chromium.launch(channel='msedge',headless=True,args=['--mute-audio'])
 p=b.new_page(viewport={'width':1240,'height':820})
 p.set_default_timeout(14000)
 errors=[]
 p.on("pageerror",lambda e:errors.append(str(e)))
 p.goto(PLAYER.resolve().as_uri())
 p.locator('#dock[aria-busy=false]').wait_for()
 p.evaluate("""() => {
   const origin=File.prototype.arrayBuffer
   window.readFiles=[]
   File.prototype.arrayBuffer=function(...a){
    window.readFiles.push(this.name)
    return origin.apply(this,a)
   }
   window.grantRound=n=>{
    const list=new DataTransfer()
    window.readFiles=[]
    for(let id=0;id<512+(n>=2?1:0);id++){
      if(id===117 && n===2)continue
      const size=8000,head=new Uint8Array(44),dv=new DataView(head.buffer)
      for(const [at,label] of [[0,'RIFF'],[8,'WAVEfmt '],[36,'data']])
        head.set(new TextEncoder().encode(label),at)
      for(const [at,num] of [[4,size+36],[16,16],[24,8000],[28,16000],[40,size]])dv.setUint32(at,num,true)
      for(const [at,num] of [[20,1],[22,1],[32,2],[34,16]])dv.setUint16(at,num,true)
      const pcm=new Int16Array(size/2)
      pcm[123]=id+1
      const changed=n>=2 && id===97
      if(changed)pcm[148]=888
      const file=new File([head,pcm],(n>=2&&id===41?'改名':'乐曲')+id+'.wav',{type:'audio/wav',lastModified:changed?6876:1111})
      Object.defineProperty(file,'webkitRelativePath',{value:'试听/第'+(id%16+1)+'张/'+file.name})
      list.items.add(file)
    }
    const input=document.getElementById('folderFiles')
    input.files=list.files;input.dispatchEvent(new Event('change'))
   }
 }""")
 for n,count in enumerate([512,0,3,0]):
  start=time.monotonic()
  p.evaluate("n=>grantRound(n)",n)
  p.locator('#libraryState').wait_for(state='hidden')
  p.locator('#dock[aria-busy=false]').wait_for()
  if not p.locator('#contextRail').is_visible():p.locator('#moreTools').click()
  stats=p.locator('#contextRail .fine').inner_text()
  reads=p.evaluate('readFiles')
  print(n,stats,'full digest reads',len(reads),'rows',p.locator('#songs li').count(),round(time.monotonic()-start,2),flush=True)
  if n==2:assert set(reads)=={'改名41.wav','乐曲97.wav','乐曲512.wav'}
  assert len(reads)==count
  if n==1:assert '未变 512' in stats
  if n==2:assert all(q in stats for q in ['新增 1','更新 1','未变 509','重连 1','离线 1'])
  if n==3:assert '重连 1' in stats and '离线 0' in stats
  p.keyboard.press('Escape')
  p.wait_for_timeout(95)
 assert not errors,errors
 b.close()
