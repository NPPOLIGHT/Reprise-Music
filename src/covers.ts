import {embeddedCover} from './media.ts'
import type {Entry} from './loader.ts'
import type {Album} from './albums.ts'
import {jacket} from './art.ts'

// Only thumbnails are retained, never a library of full-resolution pictures.
// A small decoded bitmap also avoids uploading hundreds of large GPU textures.
async function thumbnail(blob:Blob,edge:number) {
  if(!blob.size || blob.size>8_000_000)return
  const source=await createImageBitmap(blob,{resizeWidth:edge,resizeQuality:'high'})
  try {
    if(!source.width || !source.height)return
    const canvas=document.createElement('canvas')
    canvas.width=canvas.height=edge
    const ctx=canvas.getContext('2d')!
    const side=Math.min(source.width,source.height)
    ctx.drawImage(source,(source.width-side)/2,(source.height-side)/2,side,side,0,0,edge,edge)
    return canvas.toDataURL('image/jpeg',.89)
  } finally {source.close()}
}

type Job={entry:Entry;album?:Album;size:number;key:string}

export class Covers {
  private art=new Map<string,string>()
  private waiting=new Map<HTMLImageElement,Job>()
  private assigned=new WeakMap<HTMLImageElement,Job>()
  private active=new Map<string,Promise<string>>()
  private thumbs=new Map<string,string>()
  private empty=new Set<string>()
  private visible=new WeakSet<HTMLImageElement>()
  private sizes=new ResizeObserver(items=>{
    for(const {target,contentRect} of items){
      const img=target as HTMLImageElement
      const old=this.assigned.get(img)
      const size=contentRect.width>96?512:144
      if(!old || old.size===size || !contentRect.width)continue
      const job={...old,size,key:old.key.slice(0,-3)+size}
      this.assigned.set(img,job)
      if(this.visible.has(img))this.show(img,job)
    }
    this.pump()
  })
  private observer=new IntersectionObserver(changes=>{
    for(const {target,isIntersecting} of changes) {
      const img=target as HTMLImageElement
      const job=this.assigned.get(img)
      if(!job || !img.isConnected) continue
      if(isIntersecting){
        this.visible.add(img)
        this.show(img,job)
      }else {
        this.visible.delete(img)
        this.waiting.delete(img)
        img.removeAttribute('src')
      }
    }
    this.pump()
  },{rootMargin:'200px 0px'})

  jacket(seed:string) {
    let value=this.art.get(seed)
    if(!value) {
      const canvas=document.createElement('canvas')
      jacket(canvas,seed)
      value=canvas.toDataURL('image/jpeg',.9)
      if(this.art.size>=8)this.art.delete(this.art.keys().next().value!)
      this.art.set(seed,value)
    }
    return value
  }
  reset(){
    this.empty.clear()
    this.thumbs.clear()
  }
  release(container:HTMLElement) {
    for(const img of container.querySelectorAll<HTMLImageElement>('img[data-cover]')) {
      this.sizes.unobserve(img)
      this.observer.unobserve(img)
      this.visible.delete(img)
      this.waiting.delete(img)
      this.assigned.delete(img)
    }
  }
  bind(img:HTMLImageElement,entry:Entry,album?:Album,large=false) {
    const size=large?512:144
    const code=entry.key??entry.id
    const key=[code,entry.coverRef??entry.coverFile?.lastModified,entry.missing,size].join(':')
    if(this.assigned.get(img)?.key===key)return
    img.dataset.cover=entry.id
    img.decoding='async'
    img.alt=''
    const job={entry,album,size,key}
    this.assigned.set(img,job)
    if(entry.demo) {
      img.src=this.jacket(entry.demo)
      return
    }
    img.removeAttribute('src')
    if(large) {
      this.show(img,job)
      this.pump()
    } else {
      this.sizes.observe(img)
      this.observer.observe(img)
      const ready=this.thumbs.get(key)
      if(ready)img.src=ready
    }
  }
  private show(img:HTMLImageElement,job:Job) {
    const value=this.thumbs.get(job.key)
    if(value) {
      this.thumbs.delete(job.key);this.thumbs.set(job.key,value)
      if(img.getAttribute('src')!==value) img.src=value
    }else this.waiting.set(img,job)
  }
  private pump() {
    for(const [img,job] of this.waiting) {
      const key=job.key
      let task=this.active.get(key)
      if(!task && this.active.size>=2)break
      this.waiting.delete(img)
      if(!img.isConnected || this.assigned.get(img)!==job)continue
      if(!task) {
        task=this.draw(job)
        this.active.set(key,task)
        const finish=()=>{this.active.delete(key);this.pump()}
        void task.then(finish,finish)
      }
      void task.then(url=>{
        if(img.isConnected && this.assigned.get(img)===job && (img.id==='collectionCover'||this.visible.has(img)))img.src=url
      },()=>{})
    }
  }
  private async draw({entry,album,size,key}:Job) {
    let url=this.thumbs.get(key)
    for(const candidate of new Set([entry,...album?.tracks??[]])) {
      if(url)break
      const id=candidate.key??candidate.id
      if(candidate.missing || this.empty.has(id))continue
      try {
        const picture=await embeddedCover(candidate)
        if(picture)url=await thumbnail(picture,size)
        if(!url)this.empty.add(id)
      } catch { /* Missing or corrupt covers must not block the library. */ }
    }
    if(!url) {
      const fallback=this.jacket(album?.id??entry.key??entry.id)
      const img=new Image()
      img.src=fallback
      await img.decode()
      const canvas=document.createElement('canvas')
      canvas.width=canvas.height=size
      canvas.getContext('2d')!.drawImage(img,0,0,size,size)
      url=canvas.toDataURL('image/jpeg',.86)
    }
    if(this.thumbs.size>=160)this.thumbs.delete(this.thumbs.keys().next().value!)
    this.thumbs.set(key,url)
    return url
  }
}
