// Deadlines follow the display clock. Keep fractional time across frames,
// especially when 60 Hz of data is sampled by a 90 Hz display. Drop any
// backlog after a missed slot instead of submitting a burst of catch-up work.
export class FrameClock {
  private rate=0
  next=0
  reset(){this.next=this.rate=0}
  due(now:number,rate:number) {
    const period=1000/rate
    if(this.rate!==rate || now-this.next>=period) {
      this.rate=rate
      this.next=now
    }
    if(now+1<this.next)return false
    this.next+=period
    return true
  }
}

// Only the visible analyser canvas needs a short burst at transitions.
// Compositor animations have a separate, display-paced timeline.
export class PaintBudget {
  private fastUntil=0
  private slowUntil=0
  private debt=0
  transition(now:number) {this.fastUntil=now+900}
  rate(now:number,handheld:boolean,detail:boolean,modal:boolean,swiping:boolean) {
    if(modal)return 8
    if(swiping || now<this.slowUntil)return handheld?15:20
    if(now<this.fastUntil)return detail || !handheld ? 60 : 30
    return handheld&&!detail ? 15 : 30
  }
  sample(now:number,rate:number,elapsed:number,cost:number) {
    // Several expensive draws or late frames indicate real pressure. A single
    // startup frame or GC pause should not change the budget for seconds.
    if(cost>Math.min(5,200/rate) || elapsed>1750/rate)this.debt+=2
    else this.debt=Math.max(0,this.debt-1)
    if(this.debt>=6) {
      this.debt=0
      this.slowUntil=now+4000
    }
  }
}
