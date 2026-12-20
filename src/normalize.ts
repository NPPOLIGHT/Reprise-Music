import type {AudioDataSource} from './stream.ts'
import {measureTrack} from './meter-job.ts'

type Reading={lufs:number|null;peak:number}
const option='reprise.normalize', prefix='reprise.loudness.v1.'
function read(key:string) {
  try {return localStorage.getItem(key)} catch {return null}
}
function store(key:string,value:string) {
  try {localStorage.setItem(key,value);return true} catch {return false}
}
function valid(r:Reading) {
  return r && (r.lufs===null || (Number.isFinite(r.lufs) && r.lufs>=-71 && r.lufs<=100))
    && Number.isFinite(r.peak) && r.peak>=0 && r.peak<=10000
}

// One vote per song, independent of play count, route or decoder variant.
// A median keeps a few very loud masters or quiet recordings from moving
// the reference for the rest of the library. Never scan audio to seed it.
export function typicalLevel(values:Iterable<number>) {
  const levels=Array.from(values).filter(x=>Number.isFinite(x)&&x>=-70&&x<=0)
  if(levels.length<7)return -10
  levels.sort((a,b)=>a-b)
  const mid=levels.length>>1
  return levels.length%2?levels[mid]:(levels[mid-1]+levels[mid])/2
}

export function trackGain(r:Reading,reference=-10) {
  if(!valid(r) || r.lufs===null || !r.peak || !Number.isFinite(reference))return 1
  // Peak level alone must never turn down an ordinary but dynamic song.
  return r.lufs>reference+3 ? 10**((reference-r.lufs)/20) : 1
}
export class TrackLevel {
  enabled=read(option)==='1'
  gain=1
  private data?:AudioDataSource
  private key=''
  private job?:AbortController
  private pending?:number
  private hint=''
  private saved=true
  private readonly levels=new Map<string,number>()
  private indexed=false
  private reference=-10

  private remember(key:string,r:Reading) {
    if(!key || !valid(r) || r.lufs===null)return
    const id=key.slice(prefix.length).split(':').slice(0,-4).join(':')
    if(id && r.lufs<=0)this.levels.set(id,r.lufs)
  }
  private adjusted(reading:Reading) {
    if(!this.indexed) {
      this.indexed=true
      try {
        for(let i=0,n=localStorage.length;i<n;i++){
          const key=localStorage.key(i)
          if(!key?.startsWith(prefix))continue
          try {this.remember(key,JSON.parse(read(key)??'null'))} catch { /* skip one bad record */ }
        }
      } catch { /* Session-only reference when storage is unavailable. */ }
      this.reference=typicalLevel(this.levels.values())
    }
    const count=this.levels.size
    this.remember(this.key,reading)
    if(this.levels.size!==count)this.reference=typicalLevel(this.levels.values())
    return trackGain(reading,this.reference)
  }
  constructor(private notify:()=>void,private playing:()=>boolean) {}

  get status() {
    const suffix=this.saved?'':' · 本次有效'
    if(!this.enabled)return '已关闭，保留原幅'+suffix
    if(!this.data)return '超过常用响度 3 LU 才调低，较轻的歌保持原幅'+suffix
    if(this.pending!==undefined)return '已测量，暂停再播放生效'+suffix
    if(this.hint)return this.hint+suffix
    return (this.gain===1?'已测量，保持原幅':'整曲 −'+(-20*Math.log10(this.gain)).toFixed(1)+' dB')+suffix
  }
  load(data?:AudioDataSource,key='') {
    this.job?.abort()
    this.job=undefined
    this.data=data
    this.key=data && key?prefix+[key,'renderKey' in data?data.renderKey:'',data.sampleRate,data.numberOfChannels,data.length].join(':'):''
    this.pending=undefined
    this.hint=''
    this.gain=1
    if(data && this.enabled)this.begin(data)
    this.notify()
  }
  set(enabled:boolean) {
    if(enabled===this.enabled)return
    this.enabled=enabled
    this.saved=store(option,enabled?'1':'0')
    this.job?.abort()
    this.pending=undefined
    this.gain=1
    this.hint=''
    if(enabled && this.data)this.begin(this.data)
    this.notify()
  }
  commit() {
    if(this.pending!==undefined) {
      this.gain=this.pending
      this.pending=undefined
      this.notify()
    }
  }
  private begin(data:AudioDataSource) {
    if(this.key) {
      try {
        const reading=JSON.parse(read(this.key)??'null') as Reading
        if(valid(reading)){this.gain=this.adjusted(reading);return}
      } catch { /* A corrupt or stale cache entry is a miss. */ }
    }
    const job=this.job=new AbortController()
    this.hint='正在测量整曲，本次保持原幅'
    // Debounce fast skips. Playback never waits for a measurement, and a
    // result arriving during a song cannot modify its current dynamics.
    const timer=setTimeout(async()=>{
      try {
        const reading=await measureTrack(data,job.signal)
        if(job.signal.aborted)return
        if(!valid(reading))throw Error('Invalid loudness')
        if(this.key && !store(this.key,JSON.stringify(reading)))this.saved=false
        const next=this.adjusted(reading)
        this.hint=''
        if(next!==this.gain && this.playing())this.pending=next
        else this.gain=next
      } catch {
        if(job.signal.aborted)return
        this.hint='未能完成整曲测量，保持原幅'
      }
      this.job=undefined
      this.notify()
    },420)
    job.signal.addEventListener('abort',()=>clearTimeout(timer),{once:true})
  }
}
