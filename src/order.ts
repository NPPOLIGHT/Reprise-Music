export class PlayOrder {
  ids:string[]=[]
  past:string[]=[]
  future:string[]=[]
  pending:string[]=[]

  set(ids:string[]) {
    this.ids=[...new Set(ids)]
    this.pending=[]
    this.future=[]
  }
  putNext(current:string,ids:string[]) {
    const items=[...new Set(ids)].filter(id=>id!==current)
    this.ids=this.ids.filter(id=>!items.includes(id))
    this.ids.splice(this.ids.indexOf(current)+1,0,...items)
    this.pending=[...items,...this.pending.filter(id=>!items.includes(id))]
    this.future=[]
  }
  remember(current:string) {
    if(current && this.past.at(-1)!==current) {
      this.past.push(current)
      if(this.past.length>200)this.past.shift()
    }
  }
  route(current:string,direction:number,shuffle:boolean,available:Set<string>,random=Math.random,playing=current) {
    const visible=this.ids.filter(id=>available.has(id))
    const pop=(stack:string[])=>{
      while(stack.length) {
        const id=stack.pop()!
        if (id!==current && available.has(id)) return id
      }
    }
    if(shuffle && direction<0) {
      const previous=pop(this.past)
      if(previous) { this.future.push(current);return previous }
    }
    if (direction>0) {
      // Rapid skips advance the cursor without adding unheard entries to history.
      this.remember(playing)
      if(shuffle) {
        const next=pop(this.future)
        if(next)return next
      }
      while(this.pending.length) {
        const id=this.pending.shift()!
        if(visible.includes(id) && id!==current)return id
      }
    }
    if(!visible.length) return
    const index=visible.indexOf(current)
    if(index<0)return visible[0]
    let step=direction
    if(shuffle && direction>0 && visible.length>1) step=1+Math.floor(random()*(visible.length-1))
    return visible[(index+step+visible.length)%visible.length]
  }
  // The synchronous storage write only needs JSON. Keep detached copies
  // for navigation rollback, without cloning large queues at every checkpoint.
  serialize(cursor:{song:string;mode:string;time:number;remaining?:number}) {
    return JSON.stringify({ids:this.ids,past:this.past,future:this.future,pending:this.pending,...cursor})
  }
  snapshot() {
    return {ids:this.ids.slice(),past:this.past.slice(),future:this.future.slice(),pending:this.pending.slice()}
  }
  restore(data:unknown) {
    const state=data as ReturnType<PlayOrder['snapshot']>
    if (!state) return
    for(const key of ['ids','past','future','pending'] as const) {
      if(Array.isArray(state[key]))this[key]=state[key].filter(s=>typeof s==='string').slice(0,50000)
    }
  }
}
export function move<T>(items:readonly T[],from:number,to:number) {
  const changed=items.slice()
  if (Math.min(from,to)>=0 && Math.max(from,to)<items.length)
    changed.splice(to,0,...changed.splice(from,1))
  return changed
}
