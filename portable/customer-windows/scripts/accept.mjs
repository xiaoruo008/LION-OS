import fs from 'node:fs'
import path from 'node:path'
import {spawnSync} from 'node:child_process'
import {createHash} from 'node:crypto'
import {DatabaseSync} from 'node:sqlite'
import {root,data,stack,electron,node,ffmpeg,deploymentEnv} from './portable-env.mjs'
const dir=path.join(data,'acceptance')
for(const p of [data,dir]){
 if(!fs.existsSync(p))fs.mkdirSync(p)
 if(!fs.lstatSync(p).isDirectory()||fs.realpathSync.native(p).toLowerCase()!==path.resolve(p).toLowerCase())throw Error('Choose an ordinary folder')
}
const stage=fs.mkdtempSync(path.join(dir,'run-'))
const r={time:new Date().toISOString(),environment:'LOCAL_ONLY',machineRelationship:'UNVERIFIED',upgradeTrust:'UNVERIFIED',ledger:createHash('sha256').update(fs.readFileSync(path.join(root,'SHA256SUMS.txt'))).digest('hex')}
function report(){
  fs.writeFileSync(path.join(stage,'RECEIPT.json'),JSON.stringify(r,null,2))
  console.log('Receipt:',path.join(stage,'RECEIPT.json'))
}
try{
 console.log('Checking release files and local components. No uploads.')
 const facts=spawnSync(node,[path.join(root,'scripts','portable.mjs'),'verify'],{encoding:'utf8',windowsHide:true,timeout:420000})
 if(facts.status!==0)throw Error('VERIFY failed. Use VERIFY_LIONOS to identify the component.')
 const h=JSON.parse(facts.stdout)
 for(const field of ['platform','windows','architecture','cpu','logicalCpus','memoryBytes','freeMemoryBytes','freeDiskBytes','network','availableWeights','nvidia','ffmpegNvencActualEncode','ffmpegCpuActualEncode','runtimeImportsPassed','files','python','pillow'])r[field]=h[field]??null
 r.osVersion=h.windows??null
 const env=deploymentEnv(h,{offline:true})
 for(const folder of [env.TEMP,env.USERPROFILE])fs.mkdirSync(folder,{recursive:true})
 function run(bin,args,input=''){return spawnSync(bin,args,{env,cwd:root,input,timeout:120000,windowsHide:true,encoding:'utf8'})}
 const say=path.join(stage,'voice.wav'),v=path.join(stage,'encode.mp4')
 const ps=path.join(env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe')
 env.LION_ACCEPT_WAV=say
 const speech="Add-Type -AssemblyName System.Speech; $v=[System.Speech.Synthesis.SpeechSynthesizer]::new();try {$v.SelectVoiceByHints([System.Speech.Synthesis.VoiceGender]::NotSet,[System.Speech.Synthesis.VoiceAge]::NotSet,0,[cultureinfo]'en-US'); if($v.Voice.Culture.TwoLetterISOLanguageName -ne 'en'){exit 2};$v.SetOutputToWaveFile($env:LION_ACCEPT_WAV);$v.Speak('Ready for editing.')}finally{$v.Dispose()}"
 r.englishVoice=run(ps,['-NoProfile','-NonInteractive','-Command',speech]).status===0&&fs.existsSync(say)&&fs.statSync(say).size>1000
 const input=r.englishVoice?['-i',say]:['-f','lavfi','-i','anullsrc=r=48000:cl=stereo']
 const tool=path.join(ffmpeg,'ffmpeg.exe')
 r.technicalExport=run(tool,['-v','error','-f','lavfi','-i','testsrc2=s=360x640:r=30',...input,'-c:v','libx264','-c:a','aac','-af','apad','-t','6','-n',v]).status===0
 r.decode=!!r.technicalExport&&run(tool,['-xerror','-v','error','-i',v,'-f','null','-']).status===0
 r.speechFeatures=r.englishVoice?'SAPI en-US synthesis, not microphone input':'No verified US English audio. Silent technical encode.'
 const model=run(path.join(env.LION_LLAMA_BIN_DIR,'llama-cli.exe'),['-m',path.relative(root,path.join(stack,'models','llm',env.LION_PORTABLE_MODEL)),'-ngl',env.LION_MODEL_GPU==='1'?'18':'0','-lv','4','-c','1024','-st','-n','16','--temp','0','--simple-io','-p','What is two plus two? Answer with one digit.'])
 r.modelExit=model.status
 r.offload=model.stderr?.match(/offloaded \d+\/\d+ layers/)?.[0]??null
 r.localAnswer4=model.status===0&&/^\s*(?:four|4)[.!]?\s*$/i.test(model.stdout.split('digit.').pop().split('[ Prompt:')[0].replace(/^\s*assistant\s*\r?\n/i,'').replace(/\s*\[end of text\]\s*$/i,''))
if(!process.argv.includes('--preflight')){
  if(!r.technicalExport || !r.decode) throw Error('Sample failed')
  const sample=path.join(stage,'sample')
  const dbFile=path.join(sample,'data','works.db')
  console.log('Offline import, export, playback and restart. Keep LION OS open while the check runs.')
  for (const phase of ['create','recover']){
   const p=spawnSync(node,[path.join(root,'scripts','portable.mjs'),'start','--offline','--self-check='+path.basename(stage)+'.'+phase],{cwd:root,stdio:'ignore',windowsHide:true,timeout:240000})
   const file=path.join(stage,phase+'.json')
   r[phase]=fs.existsSync(file)?JSON.parse(fs.readFileSync(file,'utf8')):{error:'NO_RECEIPT'}
   if(p.status!==0||r[phase].error)throw Error('UI check failed')
   const db=new DatabaseSync(dbFile,{readOnly:true})
   try{
    const exports=db.prepare('SELECT project_id,export_id,digest,rel_path FROM final_export').all()
    const work=exports[0], play=r[phase].playback
    if(exports.length!==1||db.prepare('pragma quick_check').get().quick_check!=='ok'||db.prepare("SELECT count(*) n FROM asset WHERE role='OWN_FOOTAGE'").get().n!==1)throw Error('Sample library')
    if(path.basename(work.rel_path)!==work.rel_path||!/^prj_[a-f0-9]+$/.test(work.project_id))throw Error('Sample path')
    const media=path.join(sample,'assets',work.project_id,work.rel_path)
    const digest=createHash('sha256').update(fs.readFileSync(media)).digest('hex')
    if(play.id!==work.rel_path||!(play.frames>75&&play.time>4&&play.audio>0)||play.error||work.digest!==digest)throw Error('Playback')
    r[phase].exportId=work.export_id
    r[phase].sha256=digest
   }finally{db.close()}
  }
  r.newWorksPersisted=r.create.exportId===r.recover.exportId&&r.create.sha256===r.recover.sha256
  r.playback=r.newWorksPersisted?'VERIFIED_ON_THIS_DEVICE':'FAILED'
  r.acceptance=!!(r.newWorksPersisted&&r.runtimeImportsPassed&&r.englishVoice&&r.localAnswer4&&r.ffmpegCpuActualEncode)
  console.log(r.acceptance?'Local acceptance completed.':'Some checks failed. See the receipt.')
  if(!r.acceptance)process.exitCode=1
 }
}catch(err){r.error=err instanceof Error&&err.message.startsWith('VERIFY failed')?'VERIFY_FAILED':'LOCAL_TEST_INCOMPLETE';process.exitCode=1}finally{report()}
