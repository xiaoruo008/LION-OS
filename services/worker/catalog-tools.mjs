// Independent Pi tool call bound to one local folder. No generated code or network tools.
import {randomUUID,createHash} from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import {pathToFileURL} from 'node:url'
const pi=path.resolve(import.meta.dirname,'../../runtime/pi/node_modules/@earendil-works/pi-agent-core')
const {name,version}=JSON.parse(fs.readFileSync(path.join(pi,'package.json'),'utf8'))
if(name!=='@earendil-works/pi-agent-core'||version!=='1.10.0')throw Error('RUNTIME_NOT_REVIEWED')
const {runToolCall}=await import(pathToFileURL(path.join(pi,'dist/index.js')).href)
const base=fs.realpathSync.native(process.argv[2])
if(!path.isAbsolute(base)||base.startsWith('\\\\')||!fs.statSync(base).isDirectory())throw Error('SCOPE')
// Keep file selection and limits aligned with catalog_batch.py. Pi only hashes
// bytes. Decoding, pixel limits and SKU validation remain worker responsibilities.
const supported=file=>/^[.](png|webp|jpg|jpeg)$/i.test(path.extname(file))
const maxItems=5000,maxBytes=32*1024*1024
function catalogPath(raw){
 if(typeof raw!=='string'||!raw||[...raw].length>1024||/[:\0]/.test(raw))throw Error('SCOPE')
 const parts=raw.replaceAll('\\','/').split('/')
 if(parts.some(v=>!v||v==='.'||v==='..')||!supported(raw))throw Error('SCOPE')
 return path.join(base,...parts)
}
const id=randomUUID(),started=Date.now()
const tool={name:'catalog_digest_check',label:'Source identity',description:'Check exact file duplicates for one user-selected local image catalog.',
 parameters:{type:'object',properties:{},required:[],additionalProperties:false},
 async execute(){
  const manifest=path.join(base,'catalog.json')
  const images=[]
  if(fs.existsSync(manifest)){
    const st=fs.lstatSync(manifest)
    if(!st.isFile()||st.size>12000000||fs.realpathSync.native(manifest)!==manifest)throw Error('SCOPE')
    const json=JSON.parse(fs.readFileSync(manifest,'utf8').replace(/^\uFEFF/,''))
    const items=Array.isArray(json)?json:json.items
    if(!Array.isArray(items)||!items.length||items.length>maxItems)throw Error('LIMIT')
    for(const item of items)images.push(catalogPath(item.path))
  }else{
    const dirs=[base]
    let count=0
    while(dirs.length){
      const dir=dirs.pop()
      for(const e of fs.readdirSync(dir,{withFileTypes:true})){
        if(++count>50000)throw Error('LIMIT')
        if(e.name.startsWith('.')||e.isSymbolicLink())continue
        if(e.isDirectory())dirs.push(path.join(dir,e.name))
        if(e.isFile()&&supported(e.name)){
          images.push(catalogPath(path.relative(base,path.join(dir,e.name))))
          if(images.length>maxItems)throw Error('LIMIT')
        }
      }
    }
  }
  if(!images.length||images.length>maxItems)throw Error('LIMIT')
  const hashes=new Set()
  let checked=0,failed=0
  for(const file of images){
   try {
    const rel=path.relative(base,file)
    if(!rel||rel==='..'||rel.startsWith('..'+path.sep)||path.isAbsolute(rel)||rel.includes(':')||!supported(file))throw Error()
    if(fs.realpathSync.native(file)!==file)throw Error()
    const st=fs.lstatSync(file)
    if(!st.isFile()||!st.size||st.size>maxBytes)throw Error()
    hashes.add(createHash('sha256').update(fs.readFileSync(file)).digest('hex'));checked++
   } catch {failed++}
  }
  const details={checked,failed,distinct:hashes.size,duplicates:checked-hashes.size}
  return {content:[{type:'text',text:JSON.stringify(details)}],details}
 }}
const outcome=await runToolCall({id,name:tool.name,type:'toolCall',arguments:{}},{tools:[tool],context:{messages:[],systemPrompt:'',tools:[tool]}})
if(outcome.isError)throw Error('CHECK_FAILED')
console.log(JSON.stringify({engine:name,version,id,started,ended:Date.now(),tool:tool.name,...outcome.result.details}))

