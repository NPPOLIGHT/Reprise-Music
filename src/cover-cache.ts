import {openDB,type DBSchema} from 'idb'
import type {Entry} from './loader.ts'

export type Edge=144|256|512
type Store={key:string;value:{url:string;at:number};indexes:{at:number}}
interface CacheDB extends DBSchema {small:Store;large:Store}

// Max 24 MiB per store of JPEG data URLs, excluding IndexedDB overhead.
// Keep full-size artwork, song metadata and filesystem paths out of this DB.
const limits={
  small:{count:512,length:48*1024},
  large:{count:96,length:256*1024}
}
// Album tiles share the bounded thumbnail store. Prefixing their keys
// preserves the existing schema and small/large headers across upgrades.
const storeFor=(edge:Edge)=>edge===512?'large':'small'
const recordKey=(id:string,edge:Edge)=>edge===256?'album/256/'+id:id
const open=async()=>openDB<CacheDB>('reprise-covers',1,{
  upgrade(db) {
    for(const name of ['small','large'] as const)db.createObjectStore(name).createIndex('at','at')
  }
})
const db=open().catch(()=>undefined)

export function coverId(e:Entry) {
  // A SAF provider may not supply a reliable sidecar timestamp. The caller
  // clears the in-memory cache on rescan, so such images live for one scan.
  const side=e.coverFile?[e.coverFile.size,e.coverFile.lastModified].join('/'):
    e.coverRef?e.localRef+'/'+e.coverRef:''
  return [e.key??e.id,side,e.missing?'offline':''].join(':')
}
export function persistent(e:Entry) {
  return !e.missing && !e.coverFile && /^reprise\.v1\.[a-f0-9]{64}$/.test(e.key??'') &&
    (!e.coverRef || (/^[a-f0-9]{64}$/.test(e.localRef??'') && /^(?:[a-f0-9]{64}:)?[1-9]\d*$/.test(e.coverRef)))
}

// A header, playlist tile and song row can request the same cached record
// before the first IDB transaction resolves. Share only the in-flight read.
const reads=new Map<string,Promise<string|undefined>>()
export function readThumbnail(id:string,edge:Edge) {
  const key=id+':'+edge
  let task=reads.get(key)
  if(!task) {
    task=readRecord(id,edge).finally(()=>reads.delete(key))
    reads.set(key,task)
  }
  return task
}

async function readRecord(id:string,edge:Edge) {
  const store=storeFor(edge)
  try {
    const hit=await (await db)?.get(store,recordKey(id,edge))
    if(typeof hit?.url==='string' && hit.url.length<=limits[store].length &&
        hit.url.startsWith('data:image/jpeg;base64,/9j/'))return hit.url
  } catch { /* Private browsing or a broken store must not block drawing. */ }
}

export async function saveThumbnail(id:string,edge:Edge,url:string) {
  const store=storeFor(edge)
  if(url.length>limits[store].length)return
  try {
    const conn=await db
    if(!conn)return
    const tx=conn.transaction(store,'readwrite')
    // Observe transaction aborts even if the request itself throws first.
    const done=tx.done.catch(()=>{})
    await tx.store.put({url,at:Date.now()},recordKey(id,edge))
    const extra=await tx.store.count()-limits[store].count
    if(extra>0) {
      const keys=await tx.store.index('at').getAllKeys(null,extra)
      for(const key of keys)await tx.store.delete(key)
    }
    await done
  } catch { /* Continue in memory if quota is exhausted. */ }
}
