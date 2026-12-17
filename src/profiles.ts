import {convert,valid,type Format,type Region} from './loop.ts'
import {isDigest} from './file-access.ts'

export type Preset={name:string;rate:number;selection:Region}
export type Profile={selected:string;presets:Preset[];shift:number}
export const fresh=():Profile=>({selected:'',presets:[],shift:0})

export function validateProfile(raw:unknown):Profile {
  const data=raw as Profile
  if(!data || !Array.isArray(data.presets) || data.presets.length>100 ||
     !Number.isInteger(data.shift) || Math.abs(data.shift)>600000 ||
     typeof data.selected!=='string') throw new Error('歌曲配置格式不正确')
  const names=new Set<string>()
  const presets=data.presets.map(item=>{
    if (!item || typeof item.name!=='string' || !item.name.trim() || item.name.length>48 ||
        names.has(item.name) || !Number.isInteger(item.rate) || item.rate<8000 || item.rate>768000 ||
        !item.selection || !valid(item.selection,{length:Math.max(1,item.selection.b),sampleRate:item.rate}) ||
        item.selection.b>item.rate*60*60*96) throw new Error('循环方案有无效时间或重复名称')
    names.add(item.name)
    const {a,b,fade,limit}=item.selection
    return {name:item.name,rate:item.rate,selection:{a,b,fade,...(limit?{limit}:{})}}
  })
  if(data.selected && !names.has(data.selected)) throw new Error('未找到所选方案')
  return {presets,selected:data.selected,shift:data.shift}
}

export function profile(key:string):Profile {
  if(!isDigest(key)) return fresh()
  try {
    const stored=JSON.parse(localStorage.getItem(key)??'null')
    if(!stored) return fresh()
    if(stored.presets) return validateProfile(stored)
    // Import v0.1's single manual edit without rewriting it on disk.
    if(stored.selection) return validateProfile({selected:'主体',shift:0,
      presets:[{name:'主体',rate:stored.rate,selection:stored.selection}]})
  } catch { /* Bad local records do not override the automatic choice. */ }
  return fresh()
}
export function saveProfile(key:string,p:Profile) {
  if (!isDigest(key)) return false
  try {
    const clean=validateProfile(p)
    if(!clean.presets.length && !clean.shift) localStorage.removeItem(key)
    else localStorage.setItem(key,JSON.stringify(clean))
    return true
  } catch { return false }
}
export function active(p:Profile,f:Format) {
  const item=p.presets.find(t=>t.name===p.selected)
  return item ? convert(item.selection,item.rate,f) : undefined
}
export function mergeProfiles(here:Profile,away:Profile) {
  const result=validateProfile(here)
  if (!result.shift) result.shift=away.shift
  for (const proposed of away.presets) {
    const identical=result.presets.some(p=>
      (p.name===proposed.name||p.name.startsWith(proposed.name.slice(0,38)+' · 导入 ')) &&
      p.rate===proposed.rate && p.selection.a===proposed.selection.a && p.selection.b===proposed.selection.b &&
      p.selection.fade===proposed.selection.fade && p.selection.limit===proposed.selection.limit)
    if(identical)continue
    let name=proposed.name
    for(let n=1;result.presets.some(p=>p.name===name);n++)
      name=proposed.name.slice(0,38)+' · 导入 '+n
    result.presets.push({...proposed,name})
  }
  return validateProfile(result)
}
