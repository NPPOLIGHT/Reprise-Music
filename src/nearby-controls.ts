import {nearbyJob,type Endpoint,type NearbyPoint} from './nearby.ts'
import {isBuffering,type AudioDataSource} from './stream.ts'
import {withReview} from './review-worker.ts'
import {valid,type Region} from './loop.ts'
import {byId,time} from './ui.ts'

const names={wave:'波形相近',spectrum:'频谱相近',level:'响度相近'}
type Anchor={data:AudioDataSource;selection:Region}
export function nearbyControls(get:()=>Anchor|undefined,listen:(r:Region)=>void) {
  const panel=document.createElement('div')
  panel.id='nearby'
  panel.setAttribute('role','group')
  panel.setAttribute('aria-label','附近接点，点选试听')
  const result=document.createElement('div')
  result.id='nearbyPoints'
  result.setAttribute('aria-live','polite')
  function control(name:string,action:()=>void) {
    const btn=document.createElement('button')
    btn.type='button'
    btn.textContent=name
    btn.onclick=action
    return btn
  }
  const endpoints=(['a','b'] as const).map(key=>{
    const btn=control(key.toUpperCase()+' 附近',()=>search(key))
    btn.dataset.near=key
    btn.title='在'+(key==='a'?'起点':'终点')+'前后 700 毫秒内查找接点'
    return btn
  })
  panel.append(...endpoints,result)
  byId('editTime').after(panel)

  let current:AbortController|undefined
  const pages=new Map<number,AudioBuffer>()
  function release() {
    pages.clear()
    reset()
  }
  function reset() {
    current?.abort()
    current=undefined
    endpoints.forEach(b=>b.setAttribute('aria-pressed','false'))
    result.textContent='拖动接点或选择 A、B'
  }
  function search(key:Endpoint) {
    reset()
    const anchor=get()
    if(!anchor || document.hidden || !byId('custom').classList.contains('precision'))return
    const {data,selection}=anchor
    let expected=selection
    const job=current=new AbortController()
    const signal=job.signal
    function live() {
      const now=get()
      if(signal.aborted)return false
      if(now?.data!==data || now.selection!==expected){reset();return false}
      return true
    }
    endpoints.forEach(b=>b.setAttribute('aria-pressed',String(b.dataset.near===key)))
    result.textContent='正在匹配附近接点…'

    function show(points:NearbyPoint[]) {
      if(!points.length){result.textContent='附近暂无合适接点，可继续微调';return}
      const undo=control('还原',()=>choose(selection))
      undo.title='回到选用推荐前的手动位置'
      undo.disabled=true
      const items=points.map(p=>{
        const target={...selection,[key]:p.frame}
        const delta=Math.round((p.frame-selection[key])*1000/data.sampleRate)
        const sign=delta<0?'−':'+'
        const btn=control(sign+Math.abs(delta)+' ms',()=>choose(target))
        btn.dataset.frame=String(p.frame)
        btn.setAttribute('aria-pressed','false')
        btn.title='试听 '+key.toUpperCase()+' '+time(p.frame/data.sampleRate,true)+' · '+names[p.match]
        btn.setAttribute('aria-label',btn.title+'，移动 '+btn.textContent)
        const note=document.createElement('small')
        note.textContent=names[p.match]
        btn.append(note)
        return btn
      })
      function choose(next:Region) {
        if(!live() || !valid(next,data))return
        expected=next
        listen(next)
        items.forEach(btn=>btn.setAttribute('aria-pressed',String(Number(btn.dataset.frame)===next[key])))
        undo.disabled=next===selection
      }
      result.replaceChildren(...items,undo)
    }

    // Wait for the user's finger to settle. Cancellation stops the worker
    // immediately and stops paged reads at the next boundary.
    const timer=setTimeout(async()=>{
      if(!live())return
      try {
        const request=await nearbyJob(data,selection,key,signal,async()=>{
          while(isBuffering() && !signal.aborted)await new Promise(resolve=>setTimeout(resolve,35))
        },pages)
        if(!live())return
        const points=request?await withReview(signal,review=>review(request)):[]
        if(live())show(points)
      } catch {
        if(live())result.textContent='暂时无法匹配，点按 A、B 重试'
      }
    },230)
    signal.addEventListener('abort',()=>clearTimeout(timer),{once:true})
  }
  document.addEventListener('visibilitychange',()=>{
    if(!document.hidden)return
    pages.clear()
    if(!result.childElementCount)reset()
  })
  reset()
  return {search,reset,release}
}
