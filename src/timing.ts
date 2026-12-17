export type AtEnd='fade'|'pause'|'outro'
export type Schedule={deadline:number; action:AtEnd; quit:boolean}

export function nextTime(value:string,now=Date.now()) {
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(value)) return NaN
  const [h,m]=value.split(':').map(Number)
  const d=new Date(now)
  d.setHours(h,m,0,0)
  if (d.getTime()<=now) d.setDate(d.getDate()+1)
  return d.getTime()
}

export function clockText(ms:number) {
  const total=Math.ceil(Math.max(0,ms)/1000)
  const two=(n:number)=>String(n).padStart(2,'0')
  return (total>=3600?two(Math.floor(total/3600))+':':'')+
    two(Math.floor(total/60)%60)+':'+two(total%60)
}

// Map a wall-clock deadline onto the same audio clock as the player.
export function envelope(remaining:number, fade:boolean) {
  const seconds=Math.max(0,remaining/1000)
  return {seconds,start:Math.max(0,seconds-8),level:fade?Math.min(1,seconds/8):1}
}
