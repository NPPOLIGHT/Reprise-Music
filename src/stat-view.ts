import {aggregate,localDay,startDay,durationText,type DayScore,type Score} from './listening.ts'
import {action,confirmAction} from './dialogs.ts'
import {byId,input,select,message} from './ui.ts'
import {exportText} from './native.ts'

export function rollUp(source:Score[],category:string) {
  if(category==='track')return source
  const groups=new Map<string,Score>()
  for(const row of source) {
    const group=category==='artist'?row.artist||'未知歌手':row.album||'未知专辑'
    const entry=groups.get(group)??{id:group,title:group,artist:category==='artist'?'歌手':'专辑',returns:0,ms:0}
    entry.ms+=row.ms;entry.returns+=row.returns
    groups.set(group,entry)
  }
  return [...groups.values()].sort((a,b)=>b.ms-a.ms)
}
export function statsCsv(rows:DayScore[]) {
  const escape=(s:string)=>{
    const value=s.replace(/[\r\n]/g,' ').replace(/"/g,'""')
    return '"'+(/^\s*[=+@-]/.test(value)?"'":'')+value+'"'
  }
  return '\uFEFF日期,曲目,歌手,专辑,秒数,回跳次数\r\n'+rows.map(r=>
    [r.day,escape(r.title),escape(r.artist),escape(r.album??''),(r.ms/1000).toFixed(3),r.returns].join(',')).join('\r\n')
}
export function statExplorer(refresh:()=>Promise<void>,erase:(a:string,b:string)=>Promise<void>) {
  const period=select('period')
  period.append(new Option('指定日期','range'))
  const extra=document.createElement('div')
  extra.innerHTML=`<div class="dateRange" hidden id="dateRange">
    <input type="date" id="dateFrom" aria-label="起始日期"> 至 <input type="date" id="dateTo" aria-label="结束日期">
    </div>
    <details id="calendar"><summary>收听日历</summary>
      <div class="formLine"><button id="monthBack">上月</button><strong id="month"></strong><button id="monthNext">下月</button></div>
      <div id="calendarGrid"></div>
    </details>`
  byId('statTime').closest('.totals')!.after(extra)
  const choice=document.createElement('select')
  choice.setAttribute('aria-label','排行方式')
  choice.id='rankBy'
  choice.append(new Option('曲目','track'),new Option('歌手','artist'),new Option('专辑','album'))
  const head=byId('statsPanel').querySelector('h3')!
  head.className='formLine'
  head.append(choice)
  const from=input('dateFrom'),to=input('dateTo')
  from.value=to.value=localDay(new Date())
  const month=new Date()
  month.setDate(1)
  let source:DayScore[]=[],visible:DayScore[]=[]
  function range(){
    const date=localDay(new Date())
    if(period.value==='range')return [from.value,to.value]
    return [startDay(Number(period.value))||'0001-01-01',date]
  }
  function drawCalendar() {
    const y=month.getFullYear(),m=month.getMonth()
    const grid=byId('calendarGrid')
    byId('month').textContent=y+' 年 '+(m+1)+' 月'
    grid.replaceChildren()
    for(const k of '一二三四五六日'){
      const s=document.createElement('small');s.textContent=k;grid.append(s)
    }
    const count=new Date(y,m+1,0).getDate()
    const offset=(month.getDay()+6)%7
    const totals=new Map<string,number>()
    for(const r of source) totals.set(r.day,(totals.get(r.day)??0)+r.ms)
    const [start,end]=range()
    for(let i=1;i<=count;i++) {
      const key=localDay(new Date(y,m,i))
      const ms=totals.get(key)??0
      const b=document.createElement('button')
      b.textContent=String(i)
      b.title=key+' · '+durationText(ms)
      b.setAttribute('aria-label',b.title)
      if(i===1)b.style.gridColumnStart=String(offset+1)
      if (ms)b.style.setProperty('--presence',Math.min(52,14+Math.sqrt(ms/3600000)*24)+'%')
      if (key===start && key===end)b.className='picked'
      b.onclick=()=>{from.value=to.value=key;period.value='range';void refresh()}
      grid.append(b)
    }
  }
  byId('monthBack').onclick=()=>{month.setMonth(month.getMonth()-1);drawCalendar()}
  byId('monthNext').onclick=()=>{month.setMonth(month.getMonth()+1);drawCalendar()}
  from.onchange=to.onchange=choice.onchange=()=>void refresh()
  const toolbar=document.createElement('div')
  toolbar.className='toolsFoot'
  const download=action('导出 CSV','download',()=>{
    if(!visible.length)return
    exportText('Reprise-listening-'+localDay(new Date())+'.csv',statsCsv(visible))
  },'statExport')
  const remove=action('清除所选时段','trash',()=>{
    const [a,b]=range()
    if(!visible.length || !a || !b || a>b)return
    confirmAction('清除统计','将清除 '+(period.value==='0'?'全部日期':a+' 至 '+b)+' 的收听统计。音乐、最近播放和歌单不变。',async()=>{
      try{await erase(a,b);await refresh();message('该时段的统计已清除。')}
      catch {message('未能清除统计，请重试。')}
    })
  },'statClear')
  toolbar.append(download,remove)
  byId('statNote').after(toolbar)
  return (records:DayScore[])=>{
    const [a,b]=range()
    source=records
    visible=a && b && a<=b ? records.filter(r=>r.day>=a && r.day<=b):[]
    byId('dateRange').hidden=period.value!=='range'
    remove.disabled=download.disabled=visible.length===0
    drawCalendar()
    const scores=aggregate(visible,0)
    return {...scores,count:scores.rows.length,rows:rollUp(scores.rows,choice.value)}
  }
}
