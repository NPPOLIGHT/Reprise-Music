import {test} from 'node:test'
import assert from 'node:assert/strict'
import {readBundle,matchHints,preview,commitBundle,exportBundle,LISTS,LIKES} from '../src/transfer.ts'

const [a,b,c,d]='abcd'.split('').map(x=>'reprise.v1.'+x.repeat(64))
const hint={artist:'Artist',title:'小曲 (Instrumental)',filename:'Artist - 小曲 (Instrumental).flac',seconds:180.2}
const track={key:b,name:'小曲 (Instrumental)',artist:'ARTIST',filename:'renamed.mp3',seconds:180}
const profile={selected:'主体',shift:50,presets:[
  {name:'主体',rate:48000,selection:{a:96000,b:8000000,fade:2400}}
]}
const input={schema:'reprise/2',songs:{[a]:profile},settings:{},lists:[{name:'曲集',ids:[a]}],likes:[a]}
const read=(hints,extra={})=>readBundle(JSON.stringify({...input,hints,...extra}))
const original=read({[a]:hint})

test('only explicitly requested metadata matching changes the preview, across every reference',()=>{
  const entries=[{...track,artist:' artist ',name:'小曲   (instrumental)',seconds:179.2}]
  const legacy=read(undefined)
  assert.equal(matchHints(legacy,entries).bundle,legacy)
  const {bundle,links}=matchHints(original,entries)
  assert.deepEqual([...links],[[a,b]])
  assert.deepEqual(bundle.songs,{[b]:profile})
  assert.deepEqual(bundle.lists[0].ids,[b])
  assert.deepEqual(bundle.likes,[b])
  assert.deepEqual(original.songs,{[a]:profile})
  assert.deepEqual(original.lists,input.lists)
  assert.deepEqual(original.likes,[a])
})

test('a complete artist - title filename can bridge missing tags, never a bare title',()=>{
  const raw={...track,name:'Artist - 小曲 (Instrumental)',filename:'Artist - 小曲 (Instrumental).ncm',
    kind:'NCM',codec:'FLAC',artist:undefined}
  const fileOnly=read({[a]:{filename:hint.filename,seconds:hint.seconds}})
  for(const data of [original,fileOnly])assert.equal(matchHints(data,[raw]).links.get(a),b)
  const bare=read({[a]:{filename:'小曲.mp3',seconds:hint.seconds}})
  assert.equal(matchHints(bare,[{...raw,filename:'小曲.flac'}]).links.size,0)
  for(const change of [{codec:undefined},{missing:true},{artist:'Other'},{name:'小曲 (Live)'},
                       {seconds:181.21},{seconds:undefined},{demo:'glass'},{key:undefined}])
    assert.equal(matchHints(original,[{...raw,...change}]).links.size,0)
})

test('exact content wins and cannot be borrowed by a different source',()=>{
  assert.equal(matchHints(original,[{...track,key:a},track]).links.size,0)
  assert.equal(matchHints(read({[a]:hint},{likes:[b]}),[track]).links.size,0)
  assert.equal(matchHints(original,[{...track,key:a,missing:true},track]).links.get(a),b)
})

test('both directions must be unambiguous even if one file has the closer duration',()=>{
  const second={...track,key:c,seconds:hint.seconds}
  assert.equal(matchHints(original,[track,second]).links.size,0)
  const duplicate=read({[a]:hint,[d]:hint},{likes:[a,d]})
  assert.equal(matchHints(duplicate,[track]).links.size,0)
  const disagreement=read({[a]:{...hint,filename:'Other - Another Song.ncm'}})
  const different={...second,name:'Another Song',artist:'Other'}
  assert.equal(matchHints(disagreement,[track,different]).links.size,0)
})

test('out-of-bounds loop endpoints, malformed hints and paths are rejected',()=>{
  const long={...profile,presets:[{...profile.presets[0],selection:{a:96000,b:8644800,fade:2400}}]}
  assert.equal(matchHints(read({[a]:hint},{songs:{[a]:long}}),[track]).links.size,0)
  for(const bad of [[],null,{[d]:hint},{[a]:null},{[a]:{...hint,seconds:'180'}},
                   {[a]:{...hint,filename:'../Artist - Song.flac'}},{[a]:{...hint,title:4}}])
    assert.throws(()=>read(bad))
})

test('remapped profiles use local conflict choices and default exports omit private hints',()=>{
  const art='a'.repeat(36)
  const saved={...profile,shift:-450}
  const lists=[{name:'曲集',ids:[c],art}]
  const storage=new Map([[LISTS,JSON.stringify(lists)],[b,JSON.stringify(saved)]])
  globalThis.localStorage={
    get length(){return storage.size},key:i=>[...storage.keys()][i],
    getItem:k=>storage.get(k)??null,setItem:(k,v)=>storage.set(k,v),removeItem:k=>storage.delete(k)
  }
  try {
    const {bundle}=matchHints(original,[track])
    assert.equal(preview(original,[track],lists).unmatched,1)
    const delta=preview(bundle,[track],lists)
    assert.equal(delta.matches,1)
    assert.deepEqual(delta.conflicts.map(x=>x.key),[b,'list:曲集'])
    commitBundle(bundle,'keep',false,[],new Map([['list:曲集','replace']]))
    assert.deepEqual(JSON.parse(storage.get(LISTS)),[{name:'曲集',ids:[b],art}])
    assert.deepEqual(JSON.parse(storage.get(LIKES)),[b])
    assert.deepEqual(JSON.parse(storage.get(b)),saved)
    assert.ok(!storage.has(a))
    const exported=exportBundle(JSON.parse(storage.get(LISTS)),[b])
    assert.equal(Object.hasOwn(exported,'hints'),false)
    assert.equal(JSON.stringify(exported).includes(hint.title),false)
    assert.equal(JSON.stringify([...storage]).includes(hint.filename),false)
  } finally {delete globalThis.localStorage}
})
