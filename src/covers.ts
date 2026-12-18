import {coverId,persistent,readThumbnail,saveThumbnail,type Edge} from './cover-cache.ts'
import {embeddedCover,recentDetails} from './media.ts'
import type {Entry} from './loader.ts'
import type {Album} from './albums.ts'
import {jacket} from './art.ts'

// A cold click must never synchronously rasterize the full 900px demo art.
// Keep the placeholder self-contained, including when the file is offline.
const placeholder='data:image/svg+xml,'+encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="96" height="96" viewBox="0 0 96 96">
  <defs><linearGradient id="sky" x2="0" y2="1"><stop stop-color="#0b1a38"/><stop offset=".7" stop-color="#fcbd96"/></linearGradient></defs>
  <path fill="url(#sky)" d="M0 0h96v96H0z"/>
  <circle fill="#fff0c4" cx="58" cy="41" r="12"/>
  <path fill="#394764" d="M0 46l16-12 27 20 13-7 9 5 18-14 13 15v11H0z"/>
  <path fill="#132b45" d="M0 43l23 11 19 4 18-3 14-6 5 2 17-8v53H0z"/>
  <path fill="#7b91a8" d="M0 64h96L0 85z"/><path fill="#fff1d1" d="M48 72h-4l4-8z"/>
</svg>`)

// Reuse a larger cached JPEG before reading the original music file.
// JPEG encoding and base64 conversion both yield to the UI thread.
async function thumbnail(data:Blob|string,edge:number,signal:AbortSignal) {
  let source:HTMLImageElement|ImageBitmap
  if(typeof data==='string') {
    const image=new Image()
    image.src=data
    await image.decode()
    source=image
  }else {
    if(!data.size || data.size>8_000_000)return
    source=await createImageBitmap(data,{resizeWidth:edge,resizeQuality:'high'})
  }
  const canvas=document.createElement('canvas')
  try {
    signal.throwIfAborted()
    if(!source.width || !source.height)return
    canvas.width=canvas.height=edge
    const side=Math.min(source.width,source.height)
    canvas.getContext('2d')!.drawImage(source,(source.width-side)/2,(source.height-side)/2,side,side,0,0,edge,edge)
  } finally {if('close' in source)source.close()}
  const blob=await new Promise<Blob|null>(done=>canvas.toBlob(done,'image/jpeg',.89))
  signal.throwIfAborted()
  if(!blob)return
  return new Promise<string|undefined>(done=>{
    const reader=new FileReader()
    reader.onloadend=()=>done(typeof reader.result==='string'?reader.result:undefined)
    reader.readAsDataURL(blob)
  })
}

type Job={entry:Entry;album?:Album;size:Edge;id:string;key:string;large:boolean;signal:AbortSignal}

export class Covers {
  private art=new Map<string,string>()
  private waiting=new Map<HTMLImageElement,Job>()
  private assigned=new WeakMap<HTMLImageElement,Job>()
  private active?:{id:string;controller:AbortController}
  private until=0
  private holds=0
  private delay?:number
  private thumbs=new Map<string,string>()
  private weight=0
  private scan=new AbortController()
  private empty=new Set<string>()
  private visible=new WeakSet<HTMLImageElement>()
  private sizes=new ResizeObserver(items=>{
    for(const {target,contentRect} of items){
      const img=target as HTMLImageElement
      const old=this.assigned.get(img)
      const size:Edge=contentRect.width>96?512:144
      if(!old || old.size===size || !contentRect.width || old.large || old.entry.demo)continue
      this.drop(img)
      const job={...old,size,key:old.id+':'+size}
      this.assigned.set(img,job)
      if(this.visible.has(img))void this.show(img,job)
    }
  })
  private observer=new IntersectionObserver(changes=>{
    for(const {target,isIntersecting,intersectionRatio} of changes) {
      const img=target as HTMLImageElement
      const job=this.assigned.get(img)
      if(!job || !img.isConnected || job.entry.demo)continue
      if(isIntersecting && intersectionRatio>0){
        this.visible.add(img)
        void this.show(img,job)
      }else {
        this.visible.delete(img)
        this.drop(img)
        img.removeAttribute('src')
      }
    }
  },{threshold:.001})

  constructor(private readonly buffering=()=>false) {
    // Intersection callbacks alone miss movements within one row. Capture
    // nested scrollers too, without letting lyrics scroll starve cover art.
    document.addEventListener('scroll',e=>{
      if(e.target instanceof Element && !e.target.querySelector('img[data-cover]'))return
      this.defer(220)
      this.stopReads()
    },{capture:true,passive:true})
    document.addEventListener('visibilitychange',()=>{
      if(document.hidden)this.stopReads()
      else this.defer(100)
    })
    let expanded=document.body.classList.contains('expanded')
    new MutationObserver(()=>{
      const next=document.body.classList.contains('expanded')
      if(next===expanded)return
      expanded=next
      if(expanded)this.stopReads()
      this.defer(100)
    }).observe(document.body,{attributes:true,attributeFilter:['class']})
  }

  jacket(seed:string) {
    if(seed!=='glass' && seed!=='metro' && seed!=='tide')return placeholder
    let value=this.art.get(seed)
    if(!value) {
      const canvas=document.createElement('canvas')
      jacket(canvas,seed)
      value=canvas.toDataURL('image/jpeg',.9)
      this.art.set(seed,value)
    }
    return value
  }
  // Give the audio loader the bridge, then let it fill the first few pages.
  // A release for an older click cannot unpause a newer one.
  prioritizeAudio() {
    this.holds++
    this.stopReads()
    let held=true
    return ()=>{
      if(!held)return
      held=false
      if(--this.holds===0)this.defer(1000)
    }
  }
  private stopReads() {
    // Aborting a File or image decode may take a moment. Retain the one
    // slot until it settles, even if the user immediately scrolls again.
    this.active?.controller.abort()
  }
  private defer(ms:number) {
    const until=performance.now()+ms
    if(this.delay!==undefined && until<=this.until)return
    this.until=until
    clearTimeout(this.delay)
    this.delay=window.setTimeout(()=>{this.delay=undefined;this.pump()},ms)
  }
  private drop(img:HTMLImageElement) {
    const job=this.waiting.get(img)
    if(!job)return
    this.waiting.delete(img)
    if(this.active?.id!==job.id)return
    for(const other of this.waiting.values())if(other.id===job.id)return
    this.stopReads()
  }
  reset(){
    this.stopReads()
    this.scan.abort()
    this.scan=new AbortController()
    this.empty.clear()
    this.waiting.clear()
    this.thumbs.clear()
    this.weight=0
  }
  peek(entry:Entry) {
    const id=coverId(entry)
    return this.thumbs.get(id+':512')??this.thumbs.get(id+':144')
  }
  releaseImage(img:HTMLImageElement) {
    img.removeEventListener('error',this.retry)
    if(img.getAttribute('src')===placeholder)img.removeAttribute('src')
    this.sizes.unobserve(img)
    this.observer.unobserve(img)
    this.visible.delete(img)
    this.drop(img)
    this.assigned.delete(img)
    delete img.dataset.cover
  }
  release(container:HTMLElement) {
    for(const img of container.querySelectorAll<HTMLImageElement>('img[data-cover]'))this.releaseImage(img)
  }
  bind(img:HTMLImageElement,entry:Entry,album?:Album,large=false) {
    const size=large?512:144
    const id=coverId(entry)
    const key=id+':'+size
    const old=this.assigned.get(img)
    if(old?.key===key && old.large===large && !old.signal.aborted)return
    if(old)this.releaseImage(img)
    img.dataset.cover=entry.id
    img.decoding='async'
    img.alt=''
    const job:Job={entry,album,size,key,id,large,signal:this.scan.signal}
    this.assigned.set(img,job)
    if(entry.demo) {
      img.src=this.jacket(entry.demo)
      return
    }
    if(large)img.src=placeholder
    else {
      img.removeAttribute('src')
      this.sizes.observe(img)
    }
    this.observer.observe(img)
  }
  private needed(img:HTMLImageElement,job:Job) {
    return !job.signal.aborted && img.isConnected && this.assigned.get(img)===job &&
      this.visible.has(img)
  }
  private keep(key:string,url:string) {
    this.weight-=this.thumbs.get(key)?.length??0
    this.thumbs.delete(key)
    this.thumbs.set(key,url)
    this.weight+=url.length
    while(this.thumbs.size>320 || this.weight>10*1024*1024) {
      const [first,value]=this.thumbs.entries().next().value!
      this.thumbs.delete(first)
      this.weight-=value.length
    }
  }
  private retry=(event:Event)=>{
    // A malformed cached JPEG gets one fresh read, never an error loop.
    const img=event.currentTarget as HTMLImageElement
    const job=this.assigned.get(img)
    if(!job || !this.needed(img,job) || !img.hasAttribute('src'))return
    const cached=this.thumbs.get(job.key)
    if(cached) {
      if(cached!==img.src){img.src=cached;return}
      this.weight-=cached.length
      this.thumbs.delete(job.key)
    }
    // A playlist tile and a row can fail on the same bad JPEG. The first
    // event evicts it. All subscribers still need the one replacement.
    img.src=placeholder
    this.waiting.set(img,job)
    this.defer(16)
  }
  private async show(img:HTMLImageElement,job:Job) {
    // Cache hits never queue behind slow reads from an SD card.
    let value=this.thumbs.get(job.key)
    if(!value && persistent(job.entry))value=await readThumbnail(job.id,job.size)
    if(!this.needed(img,job))return
    value??=this.thumbs.get(job.key)
    if(value) {
      this.keep(job.key,value)
      if(img.getAttribute('src')!==value) {
        img.addEventListener('error',this.retry,{once:true})
        img.src=value
      }
    }else {
      if(!img.hasAttribute('src') || img.getAttribute('src')===placeholder)img.src=this.peek(job.entry)??placeholder
      this.waiting.set(img,job)
      // Give the first flick or click a chance before opening a file.
      this.defer(140)
    }
  }
  private pump() {
    if(this.active || this.holds || this.delay!==undefined || document.hidden || !this.waiting.size)return
    const expanded=document.body.classList.contains('expanded')
    let job:Job|undefined
    for(const [img,request] of this.waiting) {
      if(!this.needed(img,request)){this.drop(img);continue}
      if(expanded && img.closest('#library'))continue
      // Prefer the header, so its JPEG can also serve the small row.
      if(!job || request.large)job=request
      if(request.large)break
    }
    if(!job)return
    if(this.buffering()){this.defer(120);return}
    const controller=new AbortController()
    this.active={id:job.id,controller}
    void this.run(job,controller)
  }
  private async run(job:Job,controller:AbortController) {
    const {signal}=controller
    const watch=window.setInterval(()=>{
      if(this.buffering())controller.abort()
    },60)
    let url:string|undefined
    try {
      url=await this.draw(job,signal)
    } catch {
      // A transient I/O or image failure gets the local placeholder.
      // Leave the original eligible for another try on the next visit.
    } finally {
      clearInterval(watch)
      this.active=undefined
    }
    if(!signal.aborted) {
      if(url)this.keep(job.key,url)
      for(const [target,request] of this.waiting) {
        if(request.key!==job.key)continue
        this.waiting.delete(target)
        if(this.needed(target,request))target.src=url??placeholder
      }
    }
    if(this.waiting.size)this.defer(document.body.classList.contains('playing')?180:12)
  }
  private async draw({entry,album,size,key}:Job,signal:AbortSignal) {
    let url=this.thumbs.get(key)
    for(const candidate of new Set([entry,...album?.tracks??[]])) {
      if(url)break
      const id=coverId(candidate)
      if(candidate.missing || this.empty.has(id))continue
      const own=id+':'+size
      url=this.thumbs.get(own)
      const stable=persistent(candidate)
      if(!url && candidate!==entry && stable)url=await readThumbnail(id,size)
      signal.throwIfAborted()
      if(url)break
      if(size===144) {
        let large=this.thumbs.get(id+':512')
        if(!large && stable)large=await readThumbnail(id,512)
        signal.throwIfAborted()
        if(large)url=await thumbnail(large,size,signal).catch(()=>undefined)
        signal.throwIfAborted()
      }
      if(!url) {
        try {
          const picture=recentDetails(candidate)?.cover??await embeddedCover(candidate,signal)
          signal.throwIfAborted()
          if(picture)url=await thumbnail(picture,size,signal)
          signal.throwIfAborted()
          if(!url)this.empty.add(id)
        } catch {signal.throwIfAborted()}
      }
      if(url) {
        if(own!==key)this.keep(own,url)
        // Do not persist borrowed artwork under the receiver's ID.
        if(stable)void saveThumbnail(id,size,url)
      }
    }
    return url
  }
}
