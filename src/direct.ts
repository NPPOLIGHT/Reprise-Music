import {onHost,sendHost} from './native.ts'
import {foreground,onForeground} from './foreground.ts'
import {DirectEQ} from './direct-eq.ts'
import {enableDirect} from './direct-pref.ts'
import {seamSamples,totalFrames,type Region} from './loop.ts'
import {segmentAt,type Scheduled,type AudioDataSource} from './stream.ts'

// The WebView port belongs only to the packaged page. Keep a single voice
// and discard acknowledgements from a previous track, seek or audition.
let serial=0
let receive:((s:string)=>void)|undefined
onHost(s=>{
  if(s==='pcm:available')enableDirect()
  else if(s.startsWith('pcm:'))receive?.(s)
})

function encoded(samples:Float32Array) {
  const bytes=new Uint8Array(samples.buffer,samples.byteOffset,samples.byteLength)
  const fast=(bytes as Uint8Array & {toBase64?:()=>string}).toBase64
  if(fast)return fast.call(bytes)
  let s=''
  for(let i=0;i<bytes.length;i+=8192)s+=String.fromCharCode(...bytes.subarray(i,i+8192))
  return btoa(s)
}

// Defer reading the splice until it is close. Never write into shared
// cached PCM. On a finite last pass segmentAt selects the original tail.
export function directSource(source:AudioDataSource,offset:number,initial?:Region,preview?:number) {
  const block='page' in source?source.block:source.length
  const rate=source.sampleRate
  const length=preview??totalFrames(offset,source.length,initial)
  let written=0,reserved=offset,closed=false,loop=initial
  let splice:Float32Array[]|undefined
  let primed=false
  function channels(b:AudioBuffer) {
    const l=b.getChannelData(0)
    return b.numberOfChannels===1?[l]:[l,b.getChannelData(1)]
  }
  async function prime(r:Region) {
    if('page' in source) {
      const seam=await source.seam(r)
      if(closed)return
      if(seam)splice=channels(seam)
      await source.page(Math.floor(r.a/block))
    } else if(r.fade>=2) {
      const c=channels(source)
      splice=seamSamples(c.map(x=>x.subarray(r.b-r.fade,r.b)),c.map(x=>x.subarray(r.a-r.fade,r.a)),
        c.map(x=>x.subarray(r.a,r.a+2)),rate)
    }
  }
  return {
    get written(){return written},length,
    adopt(next:Region) {
      if(closed || !loop || preview!==undefined || primed || loop.limit!==undefined ||
        next.limit!==undefined || reserved>=Math.min(loop.b-loop.fade,next.b-next.fade))return false
      loop=next
      return true
    },
    close(){closed=true;splice=undefined},
    async packet(size:number) {
      const n=Math.min(size,length-written)
      if(closed || n<=0)return
      const y=new Float32Array(n*2)
      const fade=Math.round(rate*.006),release=Math.round(rate*.02)
      let done=0
      while(done<n && !closed) {
        const run=segmentAt(offset,written,source.length,block,loop)
        const count=Math.min(n-done,run.frames)
        if(count<=0)throw Error('无法定位原生音频分段。')
        reserved=offset+written+count
        if(loop && loop.limit!==0 && !primed && run.start+count>=loop.b-loop.fade-rate*.8) {
          primed=true
          await prime(loop)
          if(closed)return
        }
        const c=run.seam?splice:channels('page' in source?await source.page(Math.floor(run.start/block)):source)
        if(closed)return
        const from=run.seam?run.start-loop!.b+loop!.fade:run.start%block
        if(!c || from<0 || from+count>c[0].length)throw Error('原生音频分段长度异常。')
        const l=c[0],r=c[1]??l
        for(let i=0;i<count;i++) {
          // Only fade the outer start and audition end, never a lap or page.
          const at=written+i
          const g=Math.min(1,at/fade,preview===undefined?1:(length-at-1)/release)
          y[2*(done+i)]=l[from+i]*g
          y[2*(done+i)+1]=r[from+i]*g
        }
        done+=count
        written+=count
      }
      if(!closed)return y
    }
  }
}

export type DirectVoice=Scheduled & {
  volume:()=>void
  equalize:(curve:number[])=>void
  samples:(target:Float32Array)=>boolean
}
export function scheduleDirect(source:AudioDataSource,offset:number,loop:Region|undefined,
    preview:number|undefined,volume:()=>number,end:()=>void,fail:(err:unknown)=>void,
    fallback:(played:number)=>void,curve:number[]=Array(10).fill(0)):DirectVoice {
  const id=++serial,rate=source.sampleRate
  const eq=new DirectEQ(rate)
  eq.set(curve)
  const pcm=directSource(source,offset,loop,preview)
  const history:{at:number;data:Float32Array}[]=[]
  let sent=0,head=0,stamp=0,closed=false,pumping=false,started=false,watch=0
  let lastVolume=volume()
  const send=(op:string,value?:number|string)=>sendHost('pcm:'+op+':'+id+(value===undefined?'':':'+value))
  const elapsed=()=>head===0 || closed?head:Math.min(sent,
    head+Math.floor(Math.max(0,Math.min(110,performance.now()-stamp))*rate/1000))
  function close() {
    if(closed)return
    closed=true
    clearTimeout(watch)
    pcm.close()
    if(receive===listener)receive=undefined
    history.length=0
    send('stop')
  }
  function retry(){
    if(closed)return
    close()
    fallback(head)
  }
  function timeout(){
    clearTimeout(watch)
    watch=window.setTimeout(retry,5000)
  }
  // Android can stop animating the Activity between scheduling a yield
  // and running it. Do not leave the PCM pump waiting on a throttled timer.
  function yieldInput() {
    return new Promise<void>(resolve=>{
      const done=()=>{clearTimeout(timer);off();resolve()}
      const timer=window.setTimeout(done,0)
      const off=onForeground(visible=>{if(!visible)done()})
    })
  }
  function gain(){
    const v=volume()
    if(!closed && lastVolume!==v){send('gain',v);lastVolume=v}
  }
  async function pump() {
    if(closed || pumping || !started)return
    pumping=true
    try {
      // The native head grants credit. No timer schedules a return at B.
      const block=Math.min(12288,Math.ceil(rate/5))
      while(!closed && sent<pcm.length && sent-head<rate*(foreground()?1.55:1.95)){
        const data=await pcm.packet(block)
        if(closed || !data)return
        eq.process(data)
        send('data',encoded(data))
        history.push({at:sent,data})
        sent+=data.length/2
        if(sent===pcm.length){send('end');return}
        // Yield the initial burst to input and the WebView bridge.
        if(sent-head>rate*.4 && foreground())await yieldInput()
      }
    }catch(e){if(!closed){close();fail(e)}}
    finally {pumping=false}
  }
  function listener(message:string){
    const [,op,key,n]=message.split(':')
    if(closed || key!==String(id))return
    if(op==='ready'){
      started=true
      timeout()
      void pump()
      return
    }
    const at=Number(n)
    if(!Number.isSafeInteger(at) || at<head || at>sent)return
    if(at>head){stamp=performance.now();head=at;timeout()}
    if(op==='error'){retry();return}
    if(op==='done'){
      if(at!==pcm.length){retry();return}
      close();end();return
    }
    if(op!=='head')return
    // Identical head replies do not prove playback is making progress.
    while(history.length>1 && history[1].at<head-8192)history.shift()
    gain()
    void pump()
  }
  receive=listener
  sendHost('pcm:open:'+id+':'+rate+':'+lastVolume)
  timeout()
  return {
    elapsed,stop:close,adopt:pcm.adopt,volume:gain,equalize:c=>eq.set(c),
    samples(target){
      // Only the displayed meter reads back the recent stereo ring. No second
      // track or silent Web Audio destination is needed as a device clock.
      const step=rate/48000,last=elapsed(),scale=lastVolume*.5
      target.fill(0)
      let p=0
      for(let i=0;i<target.length;i++){
        const pos=last-1-Math.floor((target.length-1-i)*step)
        while(p+1<history.length && history[p+1].at<=pos)p++
        const run=history[p]
        if(!run || pos<run.at)continue
        const j=(pos-run.at)*2
        if(j+1<run.data.length)target[i]=(run.data[j]+run.data[j+1])*scale
      }
      return true
    }
  }
}
