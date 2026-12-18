import type { Track } from './loader.ts'
import { region, valid, type Region } from './loop.ts'

export type Suggestion = {points:Region;source:'tag'|'match'|'edges'|'full'}

// Only trim sustained near-silence at the edges of the recording. Preserve
// quiet notes and internal pauses. A full-track loop is a valid fallback.
export function edges(data:Pick<AudioBuffer,'length'|'sampleRate'|'numberOfChannels'|'getChannelData'>): Suggestion {
  const {length,sampleRate:rate}=data
  const full:Suggestion={points:region(0,length,data,0),source:'full'}
  const channels=Array.from({length:data.numberOfChannels},(_,c)=>data.getChannelData(c))
  const step=Math.round(rate*0.01)
  const scan=Math.min(Math.floor(length*.2),rate*30)
  const limit=0.001
  function quiet(start:number) {
    for (const samples of channels) {
      for (let i=start;i<start+step;i++)
        if (Math.abs(samples[i])>=limit) return false
    }
    return true
  }
  let first=0,last=length
  while (first+step<=scan && quiet(first)) first+=step
  while (last-step>=length-scan && quiet(last-step)) last-=step
  if (first+step>scan) first=0
  if (last-step<length-scan) last=length
  const a=first>=rate*.25 ? first-Math.round(rate*0.06) : 0
  const b=length-last>=rate*.25 ? last+Math.round(rate*0.08) : length
  if (!a && b===length) return full
  const points=region(a,b,data,0)
  return valid(points,data) ? {points,source:'edges'} : full
}

export function recommend(track:Track):Suggestion {
  const best=track.choices.find(c=>c.strong)
  if (best) return {points:best,source:best.kind==='tag' ? 'tag':'match'}
  if (track.fallback) return track.fallback
  if ('getChannelData' in track.data) return edges(track.data)
  return {points:region(0,track.data.length,track.data,0),source:'full'}
}

export function same(first:Region,second:Region) {
  return first.a===second.a && first.b===second.b && first.fade===second.fade
}
