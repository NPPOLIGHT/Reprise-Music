import { openDB, type DBSchema, type IDBPDatabase } from 'idb'
import {statExplorer} from './stat-view.ts'
import {android} from './native.ts'
import {foreground,onForeground} from './foreground.ts'
import { durationText, splitPlayback, type DayScore, type SongIdentity } from './listening.ts'
import { panel } from './panels.ts'
import { byId, input, select } from './ui.ts'
import type { Transport } from './transport.ts'

interface ListeningDB extends DBSchema {
  days:{key:[string,string]; value:DayScore}
}

export function createStats(transport:Transport, identity:()=>SongIdentity|undefined) {
  const {box,trigger}=panel('stats','听歌统计',`
    <div class="statsHead">
      <label>统计范围
        <select id="period" aria-label="统计范围">
          <option value="1">今天</option><option value="7">近 7 天</option>
          <option value="30">近 30 天</option><option value="0">全部时间</option>
        </select>
      </label>
      <label class="check"><input type="checkbox" id="record" checked>记录收听</label>
    </div>
    <div class="totals">
      <div><small>播放时长</small><strong id="statTime">0 秒</strong></div>
      <div><small>不同曲目</small><strong id="statSongs">0 首</strong></div>
      <div><small>循环回跳</small><strong id="statLoops">0 次</strong></div>
    </div>
    <h3>按收听时长排序</h3>
    <ol id="ranking"></ol>
    <p id="statNote">只记录实际播放时间。暂停、播放器静音、接缝试听和跳过的部分不计时。数据保存在本机。</p>`)
  const record=input('record')
  const period=select('period')
  try {record.checked=localStorage.getItem('reprise.record')!=='off'} catch { /* session only */ }

  let db:Promise<IDBPDatabase<ListeningDB>>|undefined
  let writes=Promise.resolve()
  let generation=0,failed=false
  const fallback:DayScore[]=[]
  const database=()=>db ??= openDB<ListeningDB>('reprise-listening',1,{
    upgrade(db) { db.createObjectStore('days',{keyPath:['day','id']}) }
  })
  // Serialize mutations. IndexedDB also serializes read-write transactions
  // across windows, so a stats refresh never overwrites another interval.
  let enabled=record.checked, excluded=false
  function privateMode(value:boolean) {
    transport.collect()
    excluded=value
  }
  const explorer=statExplorer(refresh,async(a,b)=>{
    transport.collect()
    await writes
    const conn=await database()
    await conn.delete('days',IDBKeyRange.bound([a,''],[b,'\uffff']))
    for(let i=fallback.length-1;i>=0;i--) if(fallback[i].day>=a&&fallback[i].day<=b) fallback.splice(i,1)
  })
  transport.onListen=span=>{
    const song=identity()
    if (!enabled || excluded || !song || window.parent!==window) return
    const chunks=splitPlayback(song,span)
    if (!chunks.length) return
    writes=writes.then(async()=>{
      const conn=await database()
      const tx=conn.transaction('days','readwrite')
      for (const chunk of chunks) {
        const prior=await tx.store.get([chunk.day,chunk.id])
        await tx.store.put({...chunk,ms:chunk.ms+(prior?.ms??0),
          returns:chunk.returns+(prior?.returns??0)})
      }
      await tx.done
    }).catch(()=>{
      failed=true
      for (const chunk of chunks) {
        const item=fallback.find(x=>x.day===chunk.day && x.id===chunk.id)
        if (item) {item.ms+=chunk.ms;item.returns+=chunk.returns}
        else fallback.push(chunk)
      }
    })
  }
  record.onchange=()=>{
    transport.collect()
    enabled=record.checked
    try {localStorage.setItem('reprise.record',enabled?'on':'off')} catch { /* session only */ }
    void refresh()
  }
  async function refresh() {
    const ticket=++generation
    transport.collect()
    await writes
    if(android && (!foreground() || !box.open || ticket!==generation))return
    let values:DayScore[]=[]
    try {
      const conn=await database()
      values=await conn.getAll('days')
    } catch {failed=true}
    if (ticket!==generation || !box.open || (android && !foreground())) return
    const {ms,returns,rows,count}=explorer(values.concat(fallback))
    byId('statTime').textContent=durationText(ms)
    byId('statSongs').textContent=count+' 首'
    byId('statLoops').textContent=returns+' 次'
    const ranking=byId('ranking')
    ranking.replaceChildren()
    const top=rows[0]?.ms ?? 1
    if (!rows.length) {
      const line=document.createElement('li')
      line.className='noStats'
      line.textContent='这段时间还没有收听记录。'
      ranking.append(line)
    }
    for(const [index,row] of rows.entries()) {
      const item=document.createElement('li')
      const number=document.createElement('small')
      number.textContent=String(index+1).padStart(2,'0')
      const info=document.createElement('div')
      const title=document.createElement('strong')
      title.textContent=row.title
      const artist=document.createElement('small')
      artist.textContent=row.artist+'  ·  回跳 '+row.returns+' 次'
      info.append(title,artist)
      const time=document.createElement('span')
      time.textContent=durationText(row.ms)
      item.style.setProperty('--duration',row.ms/top*100+'%')
      item.append(number,info,time)
      ranking.append(item)
    }
    byId('statNote').textContent=failed ? '本机存储不可用，部分新增记录仅本次有效。' :
      excluded?'本次定时期间暂停记录，已有数据不变。':
      !enabled?'已暂停统计，历史数据仍在本机保留。':
      '只记录实际播放时间。暂停、播放器静音、接缝试听和跳过的部分不计时。数据保存在本机。'
  }
  let redraw=0
  function updatePanel() {
    clearInterval(redraw)
    redraw=0
    if(!box.open || (android && !foreground()))return
    void refresh()
    redraw=window.setInterval(()=>{if (transport.playing) void refresh()},android?3000:1300)
  }
  trigger.onclick=()=>{box.showModal();updatePanel()}
  box.addEventListener('close',updatePanel)
  period.onchange=()=>void refresh()
  const flush=()=>{transport.collect();return writes}
  // Collect counts rendered frames since the last checkpoint. Pauses,
  // seeks, track changes and sleep expiry still settle their own spans.
  setInterval(()=>{if(transport.playing && !(android && redraw))transport.collect()},android?20000:5000)
  if(android)onForeground(visible=>{
    if(!visible)void flush()
    if(box.open)updatePanel()
  })
  else document.addEventListener('visibilitychange',flush)
  window.addEventListener('pagehide',flush)
  async function songTotals() {
    const id=identity()?.id
    await flush()
    let values:DayScore[]=[]
    try {values=await (await database()).getAll('days')} catch {failed=true}
    const days=new Set<string>()
    let ms=0,returns=0,last=''
    for(const row of values.concat(fallback))if(row.id===id) {
      days.add(row.day)
      ms+=row.ms;returns+=row.returns
      if(row.day>last)last=row.day
    }
    return {ms,returns,days:days.size,last,partial:failed}
  }
  return {flush,privateMode,songTotals,recording:()=>enabled&&!excluded}
}
