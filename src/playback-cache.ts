/**
 * One player's recently decoded PCM only. Buffers can be shared because
 * Transport.load restores its previous TailPatch before the next voice.
 * Don't retain the source File, a decoder, a controller or user presets.
 */
export class PcmCache<T extends {data:AudioBuffer;peaks?:Float32Array}> {
  private entries=new Map<string,T>()
  private bytes=0
  private capacity:number

  constructor(capacity:number) {this.capacity=capacity}

  private size(item:T) {
    return item.data.length*item.data.numberOfChannels*4+(item.peaks?.byteLength??0)
  }
  private remove(key:string) {
    const item=this.entries.get(key)
    if(item) {
      this.entries.delete(key)
      this.bytes-=this.size(item)
    }
  }
  // A bounded temporary decode borrows space from the same PCM budget.
  reserve(bytes:number) {
    if(!Number.isSafeInteger(bytes) || bytes<=0 || bytes>this.capacity)return
    this.capacity-=bytes
    while(this.bytes>this.capacity)this.remove(this.entries.keys().next().value!)
    return ()=>{this.capacity+=bytes;bytes=0}
  }
  get(key:string) {
    const item=this.entries.get(key)
    if(item) {
      this.entries.delete(key)
      this.entries.set(key,item)
    }
    return item
  }
  put(key:string,item:T) {
    const size=this.size(item)
    this.remove(key)
    if(size>this.capacity)return
    while(this.entries.size && (this.bytes+size>this.capacity || this.entries.size>=16))
      this.remove(this.entries.keys().next().value!)
    this.entries.set(key,item)
    this.bytes+=size
  }
}
