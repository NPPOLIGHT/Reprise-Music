import {externalOnly,ref} from './catalog.ts'
import {action,sheet} from './dialogs.ts'
import type {Entry} from './loader.ts'
import {InvalidNcm} from './ncm.ts'
import {mp4Label} from './mp4.ts'

export function unsupportedReason(entry:Entry) {
  if(entry.mp4) {
    if(entry.mp4.vivid)return '当前版本未包含 AV3A 臻音全景声解码模块。可改用无损或标准音质。'
    if(!entry.mp4.tracks.length)return '未能读出这份 MP4 的音轨信息。'
    if(entry.mp4.tracks.every(t=>t.codec==='enca'))return '这份 MP4 仅包含受保护的音轨。'
    return '暂不支持这份 MP4 的 '+mp4Label(entry.mp4)+' 音轨。'
  }
  return new InvalidNcm().message
}

// The count and the detail panel share the same entries. Do not open files
// again just to explain the result of a previous scan.
export function unsupportedLink(entries:Iterable<Entry|undefined>) {
  const found=new Map<string,Entry>()
  for(const entry of entries) {
    if(entry&&!entry.missing&&externalOnly(entry))found.set(ref(entry),entry)
  }
  if(!found.size)return
  const text=found.size+' 首格式不支持'
  const link=action(text,'forward',()=>showUnsupported([...found.values()]))
  link.className='unsupportedLink'
  link.append(link.firstChild!)
  link.title='查看'+text+'的歌曲'
  link.setAttribute('aria-label',link.title)
  link.setAttribute('aria-haspopup','dialog')
  return link
}

function showUnsupported(entries:Entry[]) {
  const {body}=sheet('unsupportedTracks','格式不支持 · '+entries.length+' 首')
  const rows=document.createElement('ol')
  rows.id='unsupportedRows'
  for(const entry of entries) {
    const item=document.createElement('li')
    const title=document.createElement('h3')
    title.className='unsupportedTitle'
    title.textContent=[entry.name||entry.filename,entry.artist].filter(Boolean).join(' · ')
    const info=document.createElement('dl')
    function field(label:string,kind:string,value:string) {
      const term=document.createElement('dt'),detail=document.createElement('dd')
      term.textContent=label
      detail.className=kind
      detail.textContent=value
      info.append(term,detail)
    }
    const path=entry.path||entry.file?.webkitRelativePath||''
    const cut=Math.max(path.lastIndexOf('/'),path.lastIndexOf('\\'))
    const directory=cut>=0?path.slice(0,cut||1):entry.root?'已授权文件夹的顶层':'系统未提供目录'
    field('文件名','unsupportedFile',entry.filename||entry.file?.name||path.slice(cut+1)||entry.name)
    field('目录','unsupportedFolder',directory)
    const short=entry.kind==='NCM'&&entry.size!==undefined&&entry.size<48
    field('原因','unsupportedReason',short?'文件过短，无法读出完整的 NCM 文件头。':unsupportedReason(entry))
    field('建议','unsupportedAdvice',short?'请重新下载完整文件，再刷新曲库。':
      entry.mp4?'请检查原文件，或添加同一首歌的 AAC、MP3 或 FLAC 版本。':
      '请在网易云音乐中检查原曲，或添加可播放的 MP3 或 FLAC 版本。')
    item.append(title,info)
    rows.append(item)
  }
  body.append(rows)
}
