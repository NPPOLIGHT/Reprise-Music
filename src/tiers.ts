import type {Choice,Tier} from './loop.ts'

const span=(p:Choice)=>p.b-p.a

// This independent transition may share a period with a normal phrase.
// It never competes for a tier, including when the deep review comes in.
export function withBreath(choices:Choice[],transition?:Choice) {
  if(!transition)return choices
  const result=choices.slice(0,11)
  let at=0
  while(at<result.length && result[at].strong)at++
  result.splice(at,0,transition)
  return result
}

// Input is in confidence order. The four shortcuts are a useful subset,
// never a reason to discard other placements of the same musical period.
export function tiers(ordered:Choice[],sampleRate:number):Choice[] {
  const transition=ordered.find(c=>c.method==='breath')
  if(transition)return withBreath(tiers(ordered.filter(c=>c.method!=='breath'),sampleRate),transition)
  const distinct:Choice[]=[]
  for(const c of ordered) {
    if(distinct.some(p=>Math.abs(p.a-c.a)<.35*sampleRate && Math.abs(p.b-c.b)<.35*sampleRate))continue
    distinct.push(c)
  }
  const main=new Map<Choice,Tier>()
  let min=0
  const take=(tier:Tier,c?:Choice)=>{
    if(!c)return
    main.set(c,tier)
    min=span(c)+Math.max(sampleRate,span(c)*.03)
  }
  take('strict',distinct.find(c=>c.strong && c.tier==='strict'))
  take('natural',distinct.find(c=>c.strong && span(c)>=min))
  const lengths=distinct.filter(c=>span(c)>=min).sort((a,b)=>span(a)-span(b))
  if(lengths.length) {
    const last=lengths[lengths.length-1]
    const midpoint=(min+span(last))/2
    const middle=lengths.filter(c=>span(c)+Math.max(sampleRate,.03*span(c))<=span(last))
      .sort((a,b)=>Math.abs(span(a)-midpoint)-Math.abs(span(b)-midpoint))[0]
    if(middle)take('long',middle)
    take(middle?'wide':'long',last)
  }
  // Additional entries retain their method. Never relabel a shorter
  // alternative as a longer preset merely to fill an empty slot.
  return [...main.keys(),...distinct.filter(c=>!main.has(c))].slice(0,12)
    .map(c=>{
      const tier=main.get(c)??(c.strong && c.tier==='strict'?'strict':undefined)
      return c.tier===tier?c:{...c,tier}
    })
}
