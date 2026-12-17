import type { PlayedFrames } from './transport.ts'
import { turnsAt } from './loop.ts'
export { turnsAt } from './loop.ts'

export type SongIdentity = {id:string;title:string;artist:string;album?:string}
export type Score = SongIdentity & {ms:number;returns:number}
export type DayScore = Score & {day:string}

export function localDay(date:Date) {
  const two=(n:number)=>String(n).padStart(2,'0')
  return date.getFullYear()+'-'+two(date.getMonth()+1)+'-'+two(date.getDate())
}

export function startDay(days:number, now=new Date()) {
  if (!days) return ''
  const date=new Date(now)
  date.setDate(date.getDate()-(days-1))
  return localDay(date)
}

// Split according to the listener's civil calendar (including DST changes).
// Count boundary crossings, not a guessed count based on the track duration.
export function splitPlayback(song:SongIdentity, span:PlayedFrames):DayScore[] {
  const {from,to,endMs,offset,rate,loop}=span
  if (!(to>from) || !Number.isFinite(endMs) || !(rate>0)) return []
  const start=endMs-(to-from)*1000/rate
  const result:DayScore[]=[]
  let cursor=start, prior=from
  while (cursor<endMs) {
    const date=new Date(cursor)
    const midnight=new Date(date.getFullYear(),date.getMonth(),date.getDate()+1).getTime()
    const until=Math.min(midnight,endMs)
    const last=until===endMs?to:Math.min(to,from+Math.round((until-start)*rate/1000))
    result.push({...song,day:localDay(date),ms:(last-prior)*1000/rate,
      returns:turnsAt(offset+last,loop)-turnsAt(offset+prior,loop)})
    cursor=until
    prior=last
  }
  return result
}

export function aggregate(parts:DayScore[],days:number,now=new Date()) {
  const songs=new Map<string,Score>()
  const begin=startDay(days,now),today=localDay(now)
  let ms=0,returns=0
  for (const item of parts) {
    if (item.day<begin || item.day>today) continue
    const current=songs.get(item.id)
    songs.set(item.id,{...item,ms:(current?.ms??0)+item.ms,returns:(current?.returns??0)+item.returns})
    ms+=item.ms
    returns+=item.returns
  }
  return {ms,returns,rows:[...songs.values()].sort((a,b)=>b.ms-a.ms)}
}
export function durationText(ms:number) {
  const s=Math.max(0,Math.floor(ms/1000)), m=Math.floor(s/60), h=Math.floor(m/60)
  if (h>0) return h+' 小时 '+m%60+' 分 '+s%60+' 秒'
  if (m>0) return m+' 分 '+s%60+' 秒'
  return ms>0 && s===0?'不足 1 秒':s+' 秒'
}
