import {android,onHost} from './native.ts'
import {daylight} from './daily.ts'
import {byId,input,select,fillRange} from './ui.ts'
import { createElement, Palette, X } from 'lucide'

const themes={classic:'云白',night:'夜航',paper:'唱片店',lines:'素线',prism:'光谱'}
const controls=document.createElement('div')
controls.className='quick'
const picker=document.createElement('button')
picker.id='appearance'
picker.setAttribute('aria-label','外观与主题')
picker.className='themePicker picker'
const menu=document.createElement('select')
menu.id='theme'
menu.setAttribute('aria-label','界面风格')
for(const [value,label] of Object.entries(themes)) menu.append(new Option(label,value))
function useTheme(key:string) {
  if (!Object.hasOwn(themes,key)) key='classic'
  menu.value=key
  document.documentElement.dataset.theme=key
  picker.title='界面风格 · '+themes[key as keyof typeof themes]
}
menu.onchange=()=>{
  useTheme(menu.value)
  try {localStorage.setItem('reprise.theme',menu.value)} catch { /* session only */ }
}
picker.append(createElement(Palette,{'aria-hidden':'true'}))
const looks=document.createElement('dialog')
looks.id='looks'
looks.className='toolbox'
looks.setAttribute('aria-label','外观与主题')
looks.innerHTML=`
  <div class="dialogTitle"><h2>外观与主题</h2><button class="icon" aria-label="关闭外观"></button></div>
  <div class="panelBody">
    <label class="formLine">界面风格</label>
    <div id="dustControls">
      <label for="edgeWidth" class="formLine">星空灯带宽度<output id="edgeValue"></output></label>
      <input type="range" class="range" id="edgeWidth" aria-label="星空灯带宽度" min="1" max="5" value="3" step="0.5">
      <label class="formLine" for="dust">星尘亮度<output id="brightness"></output></label>
      <input type="range" class="range" id="dust" min="0" max="100" step="1" value="78" aria-label="星尘亮度">
    </div>
  </div>`
looks.querySelector('label')!.append(menu)
const closer=looks.querySelector('button')!
closer.append(createElement(X,{'aria-hidden':'true'}))
closer.onclick=()=>looks.close()
picker.onclick=()=>looks.showModal()
looks.onclick=e=>{
  const rect=looks.getBoundingClientRect()
  if (e.target===looks && (e.clientX<rect.left||e.clientX>rect.right||e.clientY<rect.top||e.clientY>rect.bottom))
    looks.close()
}
document.body.append(looks)
const dust=looks.querySelector<HTMLInputElement>('#dust')!
try {dust.value=localStorage.getItem('reprise.dust')??'78'} catch { /* default */ }
function brightness() {
  document.documentElement.style.setProperty('--dust',String(Number(dust.value)/100))
  dust.style.setProperty('--level',dust.value+'%')
  byId('brightness').textContent=dust.value+'%'
}
dust.oninput=brightness
dust.onchange=()=>{try { localStorage.setItem('reprise.dust',dust.value) } catch { /* session */ }}
brightness()
controls.append(picker)
const add=document.getElementById('open')!
add.before(controls)
controls.append(add)
let preferred='prism'
try { preferred=localStorage.getItem('reprise.theme') || preferred } catch { /* use default */ }
useTheme(preferred)
const panel=looks.querySelector('.panelBody')!
panel.insertAdjacentHTML('beforeend',`
  <label>背景强度 <output id="backValue"></output><input id="background" type="range" class="range" value="100" min="0" max="100"></label>
  <label>律动幅度 <output id="motionValue"></output><input id="motion" type="range" class="range" value="100" min="0" max="150"></label>
  <label class="check"><input id="saver" type="checkbox">低功耗 · 停止动态频谱与星光</label>
  <small id="thermalNote" hidden>系统省电或温控限制已开启，暂时降低动效和导入速度。限制解除后会恢复原设置。</small>
  <label class="check"><input id="autoTheme" type="checkbox">按本地时间切换外观</label>
  <section id="schedule" hidden>
    <label class="formLine">白天<input id="dayStart" type="time"><select id="dayTheme" aria-label="白天主题"></select></label>
    <label class="formLine">夜晚<input id="nightStart" type="time"><select id="nightTheme" aria-label="夜晚主题"></select></label>
  </section>`)
for(const id of ['dayTheme','nightTheme']){
  for(const [key,name] of Object.entries(themes))select(id).append(new Option(name,key))
}
const defaults:Record<string,string>={dayTheme:'classic',nightTheme:'prism',dayStart:'07:00',nightStart:'19:00',
  saver:'0',motion:'100',background:'100',edgeWidth:'3',autoTheme:'0'}
function setting(key:string,fallback:string){
  try{return localStorage.getItem('reprise.'+key)??fallback}catch{return fallback}
}
function schedule(){
  const root=document.documentElement,automatic=input('autoTheme').checked
  const day=daylight(input('dayStart').value,input('nightStart').value)
  byId('schedule').hidden=!automatic
  menu.disabled=automatic
  const wanted=automatic?select(day?'dayTheme':'nightTheme').value:setting('theme','prism')
  if(root.dataset.theme!==wanted)useTheme(wanted)
}
function changes(){
  const root=document.documentElement
  root.style.setProperty('--scenery',String(+input('background').value/100))
  byId('backValue').textContent=input('background').value+'%'
  byId('motionValue').textContent=input('motion').value+'%'
  const width=input('edgeWidth')
  root.style.setProperty('--edge-width',width.value+'px')
  byId('edgeValue').textContent=width.value+' px'
  width.setAttribute('aria-valuetext',width.value+' 像素')
  width.style.setProperty('--level',((+width.value-1)*25)+'%')
  root.dataset.motion=input('motion').value
  root.dataset.power=input('saver').checked || root.dataset.thermal==='limit'?'low':'normal'
  fillRange(input('motion'));fillRange(input('background'))
  schedule()
}
function fromStore(){
  for (const [key,fallback] of Object.entries(defaults)) {
    const el=input(key)
    const value=setting(key,fallback)
    if (el.type==='checkbox')el.checked=value==='1'
    else el.value=value
    el.oninput=()=>{
      if(el.type==='time' && !el.value)return
      try{localStorage.setItem('reprise.'+key,el.type==='checkbox'?el.checked?'1':'0':el.value)}catch{}
      changes()
    }
  }
  dust.value=setting('dust','78')
  brightness()
  changes()
}
fromStore()
if(android)onHost(command=>{
  if(command!=='thermal:limit' && command!=='thermal:normal')return
  const limited=command==='thermal:limit'
  document.documentElement.dataset.thermal=limited?'limit':'normal'
  byId('thermalNote').hidden=!limited
  changes()
})
setInterval(()=>{if(input('autoTheme').checked)schedule()},30000)
window.addEventListener('reprise-settings',fromStore)
document.addEventListener('visibilitychange',schedule)

// Parametric line drawings keep the monochrome and glass views independent
// of any remote artwork. Each window creates them just once.
function motif(wide:boolean) {
  const svg=document.createElementNS('http://www.w3.org/2000/svg','svg')
  svg.setAttribute('viewBox',wide?'0 0 650 164':'0 0 400 400')
  svg.setAttribute('aria-hidden','true')
  svg.setAttribute('class',wide?'linesWide':'linesDisc')
  svg.setAttribute('fill','none')
  svg.setAttribute('stroke','currentColor')
  svg.setAttribute('stroke-width',wide?'0.85':'0.95')
  for (let i=0;i<(wide?23:51);i++) {
    const path=document.createElementNS(svg.namespaceURI,'path')
    let d=''
    const count=wide?131:181
    for (let j=0;j<count;j++) {
      const v=j/(count-1), a=v*2*Math.PI
      let x:number,y:number
      if (wide) {
        x=v*650
        const envelope=Math.sin(v*Math.PI)**1.76
        y=82+envelope*(Math.sin(a*1.9+i*0.128)*55+Math.cos(a*3.4-i*.036)*20)
      } else {
        const r=(164-i*1.7)+(18-i*.26)*Math.sin(4*a-i*.108)+13*Math.cos(2*a+i*.109)
        x=200+Math.cos(a)*r
        y=200+Math.sin(a)*r
      }
      d+=(j?' L':'M')+x.toFixed(2)+' '+y.toFixed(2)
    }
    path.setAttribute('d',d)
    svg.append(path)
  }
  return svg
}
document.querySelector('.collection')!.append(motif(true))
document.querySelector('.record')!.append(motif(false))

const disc=document.getElementById('discArt') as HTMLImageElement
disc.addEventListener('load',()=>{
  document.querySelector<HTMLElement>('.record')!.style.setProperty('--sleeve','url("'+disc.src+'")')
})
