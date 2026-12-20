import {test} from 'node:test'
import assert from 'node:assert/strict'
import {build} from 'esbuild'

// Exercise exactly the compiled player policy, including cached RC18 readings.
const code=await build({entryPoints:['src/normalize.ts'],bundle:true,write:false,format:'cjs',platform:'browser',
  plugins:[{name:'no-decode',setup(b){
    b.onResolve({filter:/meter-job\.ts$/},()=>({path:'meter',namespace:'test'}))
    b.onLoad({filter:/^meter$/,namespace:'test'},()=>({contents:'export function measureTrack(){throw Error("Unexpected decode")}'}))
  }}]})
const mod={exports:{}}
const cache=new Map()
const storage={get length(){return cache.size},key:i=>[...cache.keys()][i],getItem:k=>cache.get(k)??null,
  setItem:(k,v)=>cache.set(k,v)}
new Function('module','localStorage',code.outputFiles[0].text)(mod,storage)
const {typicalLevel,trackGain,TrackLevel}=mod.exports

test('only outliers are attenuated, even when typical music peaks above 0 dBTP',()=>{
  const level=typicalLevel([-24,-11,-10,-10,-9,-7,-5])
  assert.equal(level,-10)
  for(const lufs of [-30,-14,-11,-10,-8,-7,null])assert.equal(trackGain({lufs,peak:1.18},level),1)
  assert.equal(trackGain({lufs:-4,peak:1},level),10**(-6/20))
  assert.equal(trackGain({lufs:NaN,peak:1}),1)
  assert.equal(trackGain({lufs:-4,peak:0}),1)
  assert.equal(typicalLevel([NaN,null,0,-1,-20]),-10)
  assert.equal(typicalLevel([-20,-19,-17,-16,-15,-14,-13,-10]),-15.5)
})

test('a route, sample rate or repeat cannot give the same track extra votes',()=>{
  cache.clear()
  cache.set('reprise.normalize','1')
  const add=(id,lufs,render='')=>cache.set('reprise.loudness.v1.'+id+':'+render+':48000:2:96000',
    JSON.stringify({lufs,peak:1.03}))
  ;[-20,-18,-17,-16,-15,-14,-9].forEach((x,i)=>add('t'+i,x))
  for(let i=0;i<30;i++)add('t6',-9,'route'+i)
  cache.set('reprise.loudness.v1.broken::48000:2:96000','{')
  const policy=new TrackLevel(()=>{},()=>false)
  const audio={sampleRate:48000,numberOfChannels:2,length:96000}
  for(let i=0;i<3;i++){
    policy.load(audio,'t6')
    assert.equal(policy.gain,10**(-7/20))
    policy.load(audio,'t5')
    assert.equal(policy.gain,1)
  }
  policy.set(false)
  policy.load(audio,'t6')
  assert.equal(policy.gain,1)
})
