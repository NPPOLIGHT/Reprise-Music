import { panel } from './panels.ts'
import { byId, button, input, message, select } from './ui.ts'
import { nextTime, clockText, envelope, type AtEnd, type Schedule } from './timing.ts'
import type { Transport } from './transport.ts'

export function sleepTimer(ctx:AudioContext,transport:Transport,notify:()=>void,
  restore:()=>void,stopped:(quit:boolean)=>void,exclude:(v:boolean)=>void) {
  const {box,trigger}=panel('timer','定时关闭',`
    <p id="timerStatus" role="status">当前没有定时</p>
    <div class="timerSwitch">
      <button data-count="after" aria-pressed="true">倒计时</button>
      <button data-count="at" aria-pressed="false">指定时刻</button>
      <button data-count="round" aria-pressed="false">听完本轮</button>
    </div>
    <div id="delayPane">
      <div class="clockInputs">
        <label><input id="minutes" type="number" inputmode="numeric" min="0" max="1440" step="1" value="30"> 分</label>
        <label><input id="seconds" type="number" inputmode="numeric" min="0" max="59" step="1" value="0"> 秒</label>
      </div>
      <div class="presets">
        <button data-preset="15">15 分</button><button data-preset="30">30 分</button>
        <button data-preset="45">45 分</button><button data-preset="60">60 分</button>
        <button data-preset="90">90 分</button>
      </div>
    </div>
    <div id="atPane" hidden><label>停止时刻<input type="time" id="atTime" value="23:00"></label><small id="atNote"></small></div>
    <p id="roundNote" hidden>本轮不再跳回起点，继续听完原曲尾奏后停止。</p>
    <label id="actionLabel" class="formLine">到时间后
      <select id="endAction">
        <option value="fade">最后 8 秒渐弱并暂停</option>
        <option value="pause">立即暂停</option>
        <option value="outro">听完本轮和尾奏再停</option>
      </select>
    </label>
    <label class="check"><input id="noRanking" type="checkbox">本次定时不计入排行和最近播放</label>
    <label id="exitOption" class="check"><input type="checkbox" id="timerExit">停止时退出余韵</label>
    <p class="fine">倒计时包含暂停时间，不会关闭设备。</p>
    <div class="toolsFoot">
      <button class="button" id="cancelTimer" hidden>取消定时</button>
      <button class="button red" id="arm">开启定时</button>
    </div>`)
  const native=['https://reprise.invalid','https://appassets.androidplatform.net'].includes(location.origin)
  byId('exitOption').hidden=!native
  let tab='after',alarm:Schedule|undefined,finishing=false
  let checkpoint=0
  const gate=transport.sleepGain.gain
  const remaining=()=>alarm?alarm.deadline-Date.now():0
  const deadline=()=>finishing?0:alarm?.deadline??0
  // AudioContext is suspended during direct output. The Android service
  // still owns the wall-clock deadline and the track follows the same fade.
  transport.directEnvelope=()=>{
    if(!alarm || finishing || alarm.action==='outro')return 1
    const left=remaining()
    return left<=0?0:envelope(left,alarm.action==='fade').level
  }
  function showStatus() {
    const info=finishing?'本轮播放结束后停止':alarm?'还剩 '+clockText(remaining()):'当前没有定时'
    byId('timerStatus').textContent=info
    trigger.title=alarm?'定时关闭 · '+info:'定时关闭'
    trigger.classList.toggle('armed',!!alarm)
    button('cancelTimer').hidden=!alarm
    button('arm').textContent=alarm?'更新定时':'开启定时'
  }
  function updateTab() {
    for (const option of box.querySelectorAll<HTMLElement>('[data-count]'))
      option.setAttribute('aria-pressed',String(option.dataset.count===tab))
    byId('delayPane').hidden=tab!=='after'
    byId('atPane').hidden=tab!=='at'
    byId('roundNote').hidden=tab!=='round'
    byId('actionLabel').hidden=tab==='round'
    const at=nextTime(input('atTime').value)
    byId('atNote').textContent=Number.isFinite(at)?
      (new Date(at).toDateString()===new Date().toDateString()?'今天':'明天')+' '+input('atTime').value:'请选择时刻'
  }
  function scheduleGain() {
    const now=ctx.currentTime
    gate.cancelScheduledValues(0)
    gate.value=1
    gate.setValueAtTime(1,now)
    transport.audibleUntil=Infinity
    if (!alarm || finishing || alarm.action==='outro') return
    const fade=alarm.action==='fade'
    const {seconds,start,level}=envelope(remaining(),fade)
    transport.audibleUntil=now+seconds
    if (fade) {
      gate.setValueAtTime(level,now+start)
      gate.linearRampToValueAtTime(0,now+seconds)
    } else gate.setValueAtTime(0,now+seconds)
  }
  function clear(stop=false) {
    exclude(false)
    const ending=finishing
    clearTimeout(checkpoint)
    alarm=undefined
    finishing=false
    if (stop) {
      // Silence the release ramp. Transport.launch resets this gate before
      // starting another source, after the context resumes on mobile.
      gate.cancelScheduledValues(0)
      gate.value=0
      gate.setValueAtTime(0,ctx.currentTime)
      transport.audibleUntil=Infinity
    } else scheduleGain()
    if (ending) restore()
    showStatus()
    notify()
  }
  function finish() {
    if (!alarm) return
    const exit=alarm.quit
    transport.pause()
    clear(true)
    stopped(exit)
    message('定时已结束，播放已停止。')
  }
  function check() {
    if (!alarm || finishing) return
    clearTimeout(checkpoint)
    const left=remaining()
    if (left<=0) {
      if (alarm.action==='outro') {
        transport.stopPreview()
        if (transport.playing) {
          finishing=true
          scheduleGain()
          transport.configure(undefined)
          showStatus()
          notify()
          return
        }
      }
      finish()
    } else {
      if (alarm.action!=='outro' && Math.abs((transport.audibleUntil-ctx.currentTime)*1000-left)>400)
        scheduleGain()
      showStatus()
      checkpoint=window.setTimeout(check,Math.max(1,Math.min(1000,left)))
    }
  }
  function arm() {
    let end=Date.now()
    if (tab==='after') {
      const m=input('minutes').valueAsNumber,s=input('seconds').valueAsNumber
      const total=60*m+s
      if (!Number.isInteger(m)||!Number.isInteger(s)||m<0||s<0||s>59||total<1||total>86400) {
        message('请输入 1 秒至 24 小时的倒计时，秒数为 0 至 59。')
        return
      }
      end+=1000*total
    } else if (tab==='at') {
      end=nextTime(input('atTime').value)
      if (!Number.isFinite(end)) { message('请选择有效时刻。');return }
    } else if (!transport.playing || transport.previewing) {
      message('请先开始播放歌曲。')
      return
    }
    const privateSession=input('noRanking').checked
    if (alarm) clear()
    exclude(privateSession)
    input('noRanking').checked=privateSession
    alarm={deadline:end,action:tab==='round'?'outro':select('endAction').value as AtEnd,
      quit:native && input('timerExit').checked}
    scheduleGain()
    check()
    notify()
    box.close()
    if (alarm) message(trigger.title)
  }
  for (const btn of box.querySelectorAll<HTMLButtonElement>('[data-count]'))
    btn.onclick=()=>{tab=btn.dataset.count!;updateTab()}
  for (const btn of box.querySelectorAll<HTMLButtonElement>('[data-preset]'))
    btn.onclick=()=>{input('minutes').value=btn.dataset.preset!;input('seconds').value='0'}
  input('atTime').onchange=updateTab
  button('arm').onclick=arm
  button('cancelTimer').onclick=()=>{ clear();box.close();message('定时已取消。') }
  trigger.onclick=()=>{
    if(!alarm)input('noRanking').checked=false
    input('timerExit').checked=alarm?.quit??false
    updateTab(); showStatus();box.showModal()
  }
  ctx.addEventListener('statechange',check)
  document.addEventListener('visibilitychange',check)
  return {
    check,deadline,finishing:()=>finishing,
    onEnded:()=>{ if (!finishing) return false; finish();return true },
    interrupt:()=>{ if (finishing) {clear();message('本轮结束定时已取消。')} }
  }
}
