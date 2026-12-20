"""A local live design sampler. Both responsive views run the same real UI."""
from pathlib import Path
import json
import sys

root = Path(__file__).resolve().parents[1]
source=(root/sys.argv[1]).resolve()
target=(root/sys.argv[2]).resolve()
assert source.is_relative_to(root) and target.is_relative_to(root) and not target.exists()
markup = r"""<!doctype html><html lang="zh-CN">
<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>余韵 · 五种外观</title>
<style>
*{box-sizing:border-box}
body{background:#e6e8ec;color:#1b2029;margin:0;font:15px "Segoe UI","Microsoft YaHei UI",sans-serif}
header,nav,#stage{display:flex;align-items:center}
header{height:84px;justify-content:center;gap:50px;padding:0 17px}
nav{gap:6px;background:#d8dce3;padding:5px;border-radius:13px}
button{border:0;color:#475064;font:inherit;padding:9px 18px;border-radius:9px;background:transparent;cursor:pointer}
button:hover{background:#ffffff78}button[aria-pressed=true]{color:#161a21;background:white;box-shadow:0 2px 6px #252c3e1c}
b{font-size:20px;letter-spacing:1px}
main{margin:auto;overflow:hidden;}
#stage{transform-origin:0 0;gap:24px;width:1622px;height:790px}
iframe{display:block;flex:none;border:0;border-radius:14px;background:white}#phone{border-radius:29px}
@media(max-width:950px){header{gap:13px;}button{font-size:13px;padding:10px}}
@media(max-width:680px){#pc,b{display:none}#stage{width:390px}header{height:68px;padding:0 4px}nav{gap:2px}button{padding:9px 6px}}
</style>
<header><b>余韵 · 外观</b><nav aria-label="选择风格">
<button data-s="classic">A 云白</button><button data-s="night">B 夜航</button>
<button data-s="paper">C 唱片店</button><button data-s="lines">D 素线</button><button data-s="prism">E 光谱</button>
</nav></header>
<main><div id="stage"><iframe title="电脑" id="pc" width="1208" height="790"></iframe>
<iframe title="手机" id="phone" width="390" height="790"></iframe></div></main>
<script>
const app=__PAYLOAD__;
const frames=[...document.querySelectorAll("iframe")],choices=[...document.querySelectorAll("button")];
function layout(){
 const mobile=innerWidth<=680,width=mobile?390:1622;
 const scale=Math.min((innerWidth-(mobile?12:32))/width,Math.max(.3,(innerHeight-(mobile?78:100))/790),1.4);
 document.querySelector("main").style.cssText="width:"+width*scale+"px;height:"+790*scale+"px";
 document.querySelector("#stage").style.transform="scale("+scale+")";
}
let active="prism";
function show(s){
 active=s;
 for (const b of choices) b.setAttribute("aria-pressed",String(s===b.dataset.s));
 for(const f of frames){
  const doc=f.contentDocument;
  const sel=doc?.getElementById("theme");
  if(!sel) continue;
  sel.value=s;
  doc.documentElement.dataset.theme=s;
  const picker=doc.getElementById("appearance");
  if(picker) picker.title="界面风格 · "+sel.selectedOptions[0].label;
 }
}
for(const b of choices)b.onclick=()=>show(b.dataset.s);
for(const f of frames){
 f.onload=()=>{
  show(active);
  const doc=f.contentDocument;
  // Keep gallery choices local when the player re-reads its settings on tab resume.
  doc.addEventListener("visibilitychange",()=>{if(!doc.hidden)show(active)});
  doc.getElementById("theme").addEventListener("change",e=>show(e.target.value));
  const other=frames.find(g=>g!==f)
  f.contentWindow.addEventListener('reprise-meter',event=>{
    const dest=other.contentWindow
    if(!dest?.document?.body)return;
    if(event.detail.alive && dest.document.body.classList.contains("playing")) dest.pauseReprise?.()
    dest.dispatchEvent(new CustomEvent('reprise-monitor',{detail:event.detail}))
  })
  if(f.id==="phone"){
   const dock=doc.getElementById("dock")
   const expand=doc.getElementById("expand")
   // Empty libraries also report ready. Leave the import controls visible until a track has loaded.
   const open=()=>{
    if(dock.getAttribute("aria-busy")!=="false" || expand.closest("[inert]")) return
    observer.disconnect()
    expand.click()
   }
   const observer=new MutationObserver(open);
   observer.observe(dock,{attributes:true,attributeFilter:["aria-busy"]});open()
  }
 }
 f.srcdoc=app;
}
show(active);layout();window.onresize=layout;
</script></html>"""
payload=json.dumps(source.read_text("utf-8"),ensure_ascii=False).replace("<",r"\u003c")
target.parent.mkdir(exist_ok=True,parents=True)
target.write_text(markup.replace("__PAYLOAD__",payload),encoding="utf-8",newline="\n")
print(target,target.stat().st_size)
