// Wrap only the repository's original demo recordings in memory. Tests do
// not need any commercial music, real accounts or network access.
import {createCipheriv} from 'node:crypto'
import {readFileSync} from 'node:fs'
import {CORE_KEY,MODIFY_KEY,buildKeyBox,decryptData} from 'ncmdump-js'

function u32(value) {
  const bytes=Buffer.alloc(4)
  bytes.writeUInt32LE(value)
  return bytes
}
function encoded(key,clear) {
  const cipher=createCipheriv('aes-128-ecb',key,null)
  return Buffer.concat([cipher.update(clear),cipher.final()])
}
export function demoWrapper(index=0,art=Buffer.alloc(0),options={}) {
  const name=['tide','glass','metro'][index]
  const data=options.data??readFileSync(new URL('../assets/'+name+'.mp3',import.meta.url))
  const stream=Buffer.from(data)
  const seed=Buffer.from('Reprise-demo-'+index)
  const block=encoded(CORE_KEY,Buffer.concat([Buffer.from('neteasecloudmusic'),seed])).map(b=>b^100)
  const tags=JSON.stringify({musicName:['潮汐之外','玻璃花房','凌晨快车'][index],
    artist:[['余韵',1]],album:'暮色航线',albumId:'12345678',albumPic:'https://invalid.example/never-request',
    ...options.tags})
  const info=options.broken?Buffer.from('bad metadata'):Buffer.from("163 key(Don't modify):"+
    encoded(MODIFY_KEY,Buffer.from('music:'+tags)).toString('base64')).map(b=>b^99)
  decryptData(buildKeyBox(seed),stream)
  return Buffer.concat([Buffer.from('CTENFDAM'),Buffer.alloc(2),u32(block.length),block,
    u32(info.length),info,Buffer.alloc(5),u32(art.length+19),u32(art.length),art,Buffer.alloc(19),stream])
}
