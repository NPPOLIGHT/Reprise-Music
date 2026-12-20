import {coverId,persistent,readThumbnail,saveThumbnail,type Edge} from './cover-cache.ts'
import {embeddedCover,recentDetails} from './media.ts'
import type {Entry} from './loader.ts'
import type {Album} from './albums.ts'
import {foreground,onForeground} from './foreground.ts'
import {songArt} from './song-art.ts'
import {playlistArt} from './playlist-art.ts'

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
export async function thumbnail(data:Blob|string|HTMLImageElement,edge:number,signal:AbortSignal) {
  let source:HTMLImageElement|ImageBitmap
  if(data instanceof HTMLImageElement)source=data
  else if(typeof data==='string') {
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
    const width='naturalWidth' in source?source.naturalWidth:source.width
    const height='naturalHeight' in source?source.naturalHeight:source.height
    if(!width || !height)return
    canvas.width=canvas.height=edge
    const side=Math.min(width,height)
    canvas.getContext('2d')!.drawImage(source,(width-side)/2,(height-side)/2,side,side,0,0,edge,edge)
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

type Job={entry:Entry;custom?:string;album?:Album;size:Edge;id:string;key:string;large:boolean;signal:AbortSignal}

// Resolve exactly one hop. A saved seed may itself have moved to another
// album. Never inherit that second assignment or use the receiver's old art.
function sourceOf(entry:Entry) {
  if(entry.albumOverride?.custom)return entry
  if(entry.albumSource && entry.albumSource!==entry)return entry.albumSource
  return entry.albumOverride?undefined:entry
}
function artwork(entry:Entry) {
  const custom=songArt(entry.key)
  return {entry,custom,id:custom?'custom/'+custom:coverId(entry)}
}

export class Covers {
  private details=new Map<Job,(value?:string)=>void>()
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
  // Keep decoded album artwork for nearby rows only. Retaining every
  // decoded image would defeat the byte cap on the compressed JPEG cache.
  private nearby=new Set<HTMLImageElement>()
  private sizes=new ResizeObserver(items=>{
    for(const {target,contentRect} of items){
      const img=target as HTMLImageElement
      const old=this.assigned.get(img)
      const size:Edge=contentRect.width>96?512:144
      if(!old || old.size===size || !contentRect.width || old.large)continue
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
      if(!job || !img.isConnected)continue
      if(isIntersecting && intersectionRatio>0){
        this.visible.add(img)
        // A return to the same binding needs no second decode, src change
        // or placeholder, even after eviction from the compressed cache.
        if(this.nearby.delete(img) && img.complete && img.naturalWidth>0)continue
        void this.show(img,job)
      }else {
        this.visible.delete(img)
        this.drop(img)
        if(job.size===256 && img.complete && img.naturalWidth && img.src.startsWith('data:image/jpeg')) {
          this.nearby.add(img)
          while(this.nearby.size>24) {
            const oldest=this.nearby.values().next().value!
            this.nearby.delete(oldest)
            oldest.removeAttribute('src')
          }
        } else img.removeAttribute('src')
      }
    }
  },{threshold:.001})

  constructor(private readonly buffering=()=>false) {
    // Intersection callbacks alone miss movements within one row. Capture
    // nested scrollers too, without letting lyrics scroll starve cover art.
    document.addEventListener('scroll',e=>{
      if(e.target instanceof Element && !e.target.querySelector('img[data-cover]'))return
      this.defer(e.target instanceof Element && e.target.closest('.browsingAlbums')?128:220)
      this.stopReads()
    },{capture:true,passive:true})
    onForeground(visible=>{
      if(!visible)this.stopReads()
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

  jacket(_seed:string) {return placeholder}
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
    this.cancelUnused(job.id)
  }
  private cancelUnused(id:string) {
    if(this.active?.id!==id)return
    for(const other of this.details.keys())if(other.id===id)return
    for(const other of this.waiting.values())if(other.id===id)return
    this.stopReads()
  }
  reset(){
    this.stopReads()
    this.scan.abort()
    for(const finish of this.details.values())finish()
    this.scan=new AbortController()
    this.nearby.clear()
    this.empty.clear()
    this.waiting.clear()
    this.thumbs.clear()
    this.weight=0
  }
  private cached(id:string) {
    return this.thumbs.get(id+':512')??this.thumbs.get(id+':256')??this.thumbs.get(id+':144')
  }
  peek(entry:Entry) {
    const source=sourceOf(entry)
    if(source)return this.cached(artwork(source).id)
  }
  private prepare(entry:Entry,album:Album|undefined,large:boolean):Job|undefined {
    const source=sourceOf(entry)
    if(!source)return
    const art=artwork(source)
    const size=large?512:144
    if(entry.albumOverride && album?.id!==entry.albumOverride.id)album=undefined
    return {...art,album,size,key:art.id+':'+size,large,signal:this.scan.signal}
  }
  // Now-playing art has no observable <img> in the background. Cache hits
  // are immediate. A miss shares the one file-read slot and its audio guard.
  async albumCover(entry:Entry,album?:Album,signal?:AbortSignal):Promise<string|undefined> {
    if(!entry.albumSource || signal?.aborted)return
    const job=this.prepare(entry,album,true)
    if(!job)return
    const current=()=>!signal?.aborted && !job.signal.aborted && sourceOf(entry)===job.entry &&
      artwork(job.entry).id===job.id
    const hit=await this.stored(job)
    if(!current())return
    if(hit){this.keep(job.key,hit);return hit}
    const value=await new Promise<string|undefined>(resolve=>{
      const finish=(url?:string)=>{
        signal?.removeEventListener('abort',cancel)
        this.details.delete(job)
        resolve(url)
      }
      const cancel=()=>{finish();this.cancelUnused(job.id)}
      this.details.set(job,finish)
      signal?.addEventListener('abort',cancel,{once:true})
      this.pump()
    })
    if(current())return value
  }
  releaseImage(img:HTMLImageElement) {
    img.removeEventListener('error',this.retry)
    if(img.getAttribute('src')===placeholder)img.removeAttribute('src')
    this.sizes.unobserve(img)
    this.observer.unobserve(img)
    this.visible.delete(img)
    this.nearby.delete(img)
    this.drop(img)
    this.assigned.delete(img)
    delete img.dataset.cover
  }
  release(container:HTMLElement) {
    for(const img of container.querySelectorAll<HTMLImageElement>('img[data-cover]'))this.releaseImage(img)
  }
  bind(img:HTMLImageElement,entry:Entry,album?:Album,large=false) {
    this.attach(img,this.prepare(entry,album,large),entry.id)
  }
  bindPreview(img:HTMLImageElement,entry:Entry,album:Album) {
    const job=this.prepare(entry,album,false)
    if(job){job.size=256;job.key=job.id+':256'}
    this.attach(img,job,entry.id)
  }
  private attach(img:HTMLImageElement,job:Job|undefined,id:string) {
    const old=this.assigned.get(img)
    if(old && old.key===job?.key && old.large===job?.large && !old.signal.aborted) {
      img.dataset.cover=id
      return
    }
    if(old)this.releaseImage(img)
    img.dataset.cover=id
    img.decoding='async'
    img.alt=''
    if(!job){img.src=placeholder;return}
    this.assigned.set(img,job)
    if(job.large)img.src=placeholder
    else if(job.size===256)img.removeAttribute('src')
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
  private async stored(job:Job) {
    // Cache hits never queue behind slow reads from an SD card.
    let value=this.thumbs.get(job.key)
    if(!value && job.custom)value=await playlistArt(job.custom)
    else if(!value && persistent(job.entry))value=await readThumbnail(job.id,job.size)
    return value??this.thumbs.get(job.key)
  }
  private async show(img:HTMLImageElement,job:Job) {
    const preview=job.size===256
    let value=await this.stored(job)
    if(!this.needed(img,job))return
    if(preview && !value && !job.custom) {
      value=this.thumbs.get(job.id+':512')
      if(!value && persistent(job.entry)) {
        const [hero,small]=await Promise.all([readThumbnail(job.id,512),readThumbnail(job.id,144)])
        if(!this.needed(img,job))return
        value=hero
        if(!value && small)img.src=small
      }
    }
    if(value) {
      this.keep(job.key,value)
      if(img.getAttribute('src')!==value) {
        img.addEventListener('error',this.retry,{once:true})
        img.src=value
      }
    }else {
      if(!img.hasAttribute('src') || img.getAttribute('src')===placeholder)img.src=this.cached(job.id)??placeholder
      this.waiting.set(img,job)
      // Give the first flick or click a chance before opening a file.
      this.defer(preview?60:140)
    }
  }
  private pump() {
    if(this.active || this.holds || this.delay!==undefined)return
    const expanded=document.body.classList.contains('expanded')
    let job=this.details.keys().next().value
    if(!job && !foreground())return
    if(!job)for(const [img,request] of this.waiting) {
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
      for(const [request,finish] of this.details)if(request.key===job.key)finish(url)
      for(const [target,request] of this.waiting) {
        if(request.key!==job.key)continue
        this.waiting.delete(target)
        if(this.needed(target,request))target.src=url??placeholder
      }
    }
    // There is still exactly one cancellable file read, with buffering,
    // track switches and foreground state rechecked between every tile.
    if(this.details.size || this.waiting.size) {
      const playing=document.body.classList.contains('playing')
      this.defer(playing?(job.size===256?24:180):12)
    }
  }
  private async draw({entry,album,size,key}:Job,signal:AbortSignal) {
    let url=this.thumbs.get(key)
    for(const candidate of new Set([entry,...album?.tracks??[]])) {
      if(url)break
      // Linked songs belong to this view but their files and caches still
      // describe their original albums. They cannot supply fallback covers.
      if(candidate!==entry && candidate.albumOverride)continue
      const id=coverId(candidate)
      if(candidate.missing || this.empty.has(id))continue
      const own=id+':'+size
      url=this.thumbs.get(own)
      const stable=persistent(candidate)
      if(!url && candidate!==entry && stable)url=await readThumbnail(id,size)
      signal.throwIfAborted()
      if(url)break
      if(size===144) {
        let large=this.thumbs.get(id+':512')??this.thumbs.get(id+':256')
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
