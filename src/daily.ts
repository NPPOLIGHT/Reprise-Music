export function daylight(day:string,night:string,now=new Date()) {
  const mark=(s:string)=>{const [hour,minute]=s.split(':').map(Number);return hour*60+minute}
  const a=mark(day),b=mark(night),t=now.getHours()*60+now.getMinutes()
  return a===b || (a<b ? t>=a && t<b : t>=a || t<b)
}
