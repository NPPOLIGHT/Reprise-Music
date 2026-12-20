// Damping in seconds keeps the same response at 30, 60 and 120 Hz.
export function damp(value:number,target:number,dt:number,seconds:number) {
  return value+(target-value)*(-Math.expm1(-Math.min(.1,Math.max(0,dt))/seconds))
}

export class MotionEnvelope {
  amount=0
  speed=1
  rotation=0
  advance(playing:boolean,dt:number,loud:number,hit:number,treble:number) {
    this.amount=damp(this.amount,playing?1:0,dt,playing ? .135 : .19)
    if(!playing && this.amount<.005)this.amount=0
    const t=this.amount
    const blend=t*t*(3-2*t)
    // Leave room above a sustained chorus for drum hits. Cap the fastest
    // pass at half a turn per second, including 150% motion preferences.
    const rate=playing?Math.min(18,1+blend*(.85+3.6*loud+12*hit+1.65*treble)):1
    this.speed=damp(this.speed,rate,dt,rate>this.speed ? .039 : .14)
    if(!playing && (Math.abs(this.speed-1)<.012 || !this.amount))this.speed=1
    this.rotation=(this.rotation+dt*blend*360/28)%360
    return blend
  }
  reset(){this.amount=0;this.speed=1}
}
