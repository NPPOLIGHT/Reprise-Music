import {build} from 'esbuild'
import {spawnSync} from 'node:child_process'

const bundle=async (entry)=> {
  const result=await build({
    entryPoints:['src/'+entry+'.ts'], platform:'browser', target:'chrome105',
    bundle:true, minify:true, charset:'utf8', write:false, format:'iife', legalComments:'inline'
  })
  return result.outputFiles[0].text
}
const [worker,app]=await Promise.all([bundle('worker'),bundle('main')])
const result=spawnSync(process.platform==='win32'?'python':'python3',
  ['-X','utf8','tools/pack.py',...process.argv.slice(2)],{
  input:JSON.stringify({worker,app}), stdio:['pipe','inherit','inherit']
})
if (result.error) throw result.error
process.exitCode=result.status ?? 1
