import {app,dialog,shell,net} from 'electron';
import {spawn,execFile} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import {createInterface} from 'node:readline';
import {workspaceAssetDir,pythonExe} from './paths.ts';
import {planBusinessTask} from './model-router-service.ts';
import type {WorksDb} from './works-db.ts';
import type {WorksRepo} from './works-repo.ts';

type Report={stage:string;done:number;total:number;active:unknown[];failed?:number;[k:string]:unknown};
type Run={id:string;project:string;dir:string;source:string;report:Report;attempt:number;plan:ReturnType<typeof planBusinessTask>;goal:string};
const cancelled=new Set<string>();
const active=new Map<string,Run>();
const load=(p:string)=>JSON.parse(fs.readFileSync(p,'utf8'));
function write(p:string,text:string){
 const tmp=p+'.'+randomUUID()+'.tmp';
 fs.writeFileSync(tmp,text,{flag:'wx'});fs.renameSync(tmp,p);
}
function view(r:Run){return {...r.report,stage:cancelled.has(r.id)?'stopping':r.report.stage,project:r.project,id:r.id,plan:r.plan,attempt:r.attempt}}
function rootDir(project:string,id:string){
 if(!/^cat_[0-9a-f-]{36}$/.test(id))throw Error('TASK');
 const base=fs.realpathSync(workspaceAssetDir(project)),dir=path.join(base,id);
 if(fs.existsSync(dir)&&fs.realpathSync(dir)!==dir)throw Error('SCOPE');
 return dir;
}
function current(db:WorksDb,project:string):Run|undefined{
 const hot=active.get(project);if(hot)return hot;
 const last=db.raw.prepare("SELECT task_id FROM production_task WHERE project_id=? AND workflow_type='CATALOG_BATCH' ORDER BY created_at DESC,rowid DESC LIMIT 1").get(project) as {task_id:string}|undefined;
 if(!last)return;
 const dir=rootDir(project,last.task_id);
 const meta=path.join(dir,'task.json');if(!fs.existsSync(meta))return;
 const r=load(meta) as Run;
 if(r.id!==last.task_id||r.project!==project)throw Error('SCOPE');
 r.dir=dir;
 if(!['done','partial','error','cancelled'].includes(r.report.stage))r.report={...r.report,stage:'interrupted',active:[]};
 return r;
}
export async function catalogWork(db:WorksDb,repo:WorksRepo,appRoot:string,project:string,op:string,goal='',actorId?:string){
 const prior=current(db,project);
 if(op==='status')return prior?view(prior):null;
 let correcting=false;
 if((op==='titles'||op==='correct')&&prior&&!active.has(project)&&['done','partial'].includes(prior.report.stage)){
   const file=path.join(prior.dir,'products.json');
   if(fs.realpathSync.native(file)!==file||fs.statSync(file).size>40_000_000)throw Error('SCOPE');
   const titles=load(file).map((p:{sku:string;title:string;titleEn?:string;titleZh?:string;images:{sha256:string}[]})=>({
     sku:p.sku,title:p.title,titleEn:p.titleEn||'',titleZh:p.titleZh||'',key:p.images[0]!.sha256+'/'+p.sku
   }));
   if(op==='titles')return {...view(prior),titles};
   const change=JSON.parse(goal);
   const before=titles.find((p:{key:string})=>p.key===change.key);
   if(!actorId||change.id!==prior.id||!before||[change.titleEn,change.titleZh].some(v=>typeof v!=='string'||!v.trim()||v.length>180))throw Error('请重新核对商品和标题');
   const after={titleEn:change.titleEn.trim(),titleZh:change.titleZh.trim()};
   if(before.titleEn===after.titleEn&&before.titleZh===after.titleZh)return view(prior);
   repo.addCorrection({projectId:project,actorId,targetKind:'CATALOG_TITLE',targetId:before.key,skuId:before.sku,
     source:'UI',status:'ACTIVE',before,after,reason:'本项目同商品同主图的双语标题'});
   correcting=true;op='resume';
 }else if(op==='titles'||op==='correct')throw Error('任务状态已更新，请刷新草稿');
 if(op==='open'&&prior&&['done','partial'].includes(prior.report.stage)){
   const file=path.join(prior.dir,'index.html');
   if(fs.realpathSync(file)!==file||await shell.openPath(file))throw Error('草稿无法打开');
   return view(prior);
 }
 if(active.has(project)&&prior){
   if(cancelled.has(prior.id))return view(prior);
   if(['pause','resume','cancel'].includes(op))write(path.join(prior.dir,'control.txt'),op==='resume'?'run':op);
   if(op==='cancel')cancelled.add(prior.id);
   return view(prior);
 }
 if(op!=='resume'&&op!=='start')return prior?view(prior):null;
 if(op==='resume'&&(!prior||(prior.report.stage==='done'&&!correcting)))return prior?view(prior):null;
 const scoped=(src:string)=>{
   const exact=fs.realpathSync.native(src);
   if(exact!==src||[os.homedir(),app.getPath('downloads'),app.getPath('desktop'),app.getPath('documents'),app.getPath('pictures'),path.parse(src).root]
      .some(p=>p.toLowerCase()===src.toLowerCase()))throw Error('请选择具体商品文件夹，不能直接读取下载、文档、桌面或图片根目录。');
 };
 let task:Run;
 if(op==='start'){
   if(!goal.trim()||goal.length>800)throw Error('目标过长');
   const sel=await dialog.showOpenDialog({title:'选择商品图片目录 · 只读取所选目录，在本机生成草稿',properties:['openDirectory']});
   if(sel.canceled||!sel.filePaths[0])return null;
   if(active.has(project))return view(active.get(project)!);
   const source=fs.realpathSync.native(sel.filePaths[0]);
   if(source===path.parse(source).root||source.startsWith('\\\\'))throw Error('请选择本机商品资料子目录');
   scoped(source);
   const id='cat_'+randomUUID(),dir=rootDir(project,id);
   if(dir.startsWith(source+path.sep))throw Error('请只选择商品图片所在目录');
   let items=0;
   const file=path.join(source,'catalog.json');
   if(fs.existsSync(file)&&fs.realpathSync.native(file)===file&&fs.statSync(file).size<16000000){
    try{const json=load(file);items=Array.isArray(json)?json.length:Array.isArray(json.items)?json.items.length:0}catch{}
   }else items=fs.readdirSync(source).filter(f=>/\.(jpg|png|jpeg|webp)$/i.test(f)).length;
   const history=db.raw.prepare("SELECT avg(CASE WHEN state='SUCCEEDED' THEN 1.0 ELSE 0 END) AS score FROM production_task WHERE project_id=? AND workflow_type='CATALOG_BATCH' AND state IN ('SUCCEEDED','FAILED')").get(project) as {score:number|null};
   const plan=planBusinessTask({goal,items,cpu:os.availableParallelism(),freeMiB:Math.floor(os.freemem()/1048576),online:net.isOnline(),success:history.score});
   fs.mkdirSync(dir);
   task={dir,id,project,plan,source,attempt:0,goal,report:{stage:'scan',total:items,done:0,active:[]}};
 }else task=prior!;
 const r=task;
 scoped(r.source);
 const reviewed=Object.create(null);
 for(const row of repo.listCorrections(project)){
   if(row.targetKind!=='CATALOG_TITLE'||row.targetId in reviewed)continue;
   const fact=row.after as {__lionLearning?:{source?:string;status?:string};titleZh?:string;titleEn?:string};
   reviewed[row.targetId]=fact?.__lionLearning?.source==='UI'&&['CONFIRMED','ACTIVE'].includes(fact.__lionLearning.status??'')?
      {id:row.correctionId,titleZh:fact.titleZh,titleEn:fact.titleEn}:null;
 }
 write(path.join(r.dir,'reviewed-titles.json'),JSON.stringify(reviewed));
 if(active.size>=2)throw Error('已有两项批处理运行中，请在完成一项后继续');
 r.attempt++;
 const {dir,id,plan}=r;
 const save=(state:string)=>{
   write(path.join(dir,'task.json'),JSON.stringify(r));
   repo.saveProductionTask({taskId:id,projectId:project,skuId:null,workflowType:'CATALOG_BATCH',state,attempts:r.attempt});
 };
 const build=fs.existsSync(path.join(appRoot,'RELEASE_MANIFEST.json'))?load(path.join(appRoot,'RELEASE_MANIFEST.json')).build:'source';
 const audit=(event:string,details:object={})=>fs.appendFileSync(path.join(dir,'run.jsonl'),JSON.stringify({at:Date.now(),build,project,task:id,revision:r.attempt,event,attempt:r.attempt,...details})+'\n');
 write(path.join(dir,'control.txt'),'run');
 const roles:Record<string,{status:string;start:number;end?:number;result?:unknown}>={};
 const logRoles=()=>{r.report.roles=roles;write(path.join(dir,'task.json'),JSON.stringify(r))};
 r.report={stage:'scan',total:r.report.total,done:0,active:[],roles};save('RUNNING');active.set(project,r);
 audit('start',{plan});
 const script=path.join(appRoot,'services/worker/catalog_batch.py');
 const env={...process.env,LION_CATALOG_CONTROL:path.join(dir,'control.txt'),PYTHONUTF8:'1',LION_HERMES_CLOUD:'0',LION_MODEL_GPU:'0',OPENBLAS_NUM_THREADS:'1'};
 const child=spawn(pythonExe(),['-I','-B',script,'--input',r.source,'--output',dir,'--workers',String(plan.workers)],{windowsHide:true,env,stdio:['ignore','pipe','ignore']});
 const extra:Promise<void>[]=[];
 function branch(name:'pi'|'hermes',args:string[],input=''){
   const node=path.join(appRoot,'runtime/node/node.exe');
   if(!fs.existsSync(node)){audit('missing',{name});return}
   const role=roles[name]={status:'running',start:Date.now()} as typeof roles[string];
   audit('start_'+name,name==='hermes'?{policy:'lion-product-draft',profileSkills:false,route:'local CPU',cloud:false}:{});
   extra.push(new Promise<void>(resolve=>{
    const ch=execFile(node,args,{cwd:appRoot,windowsHide:true,env,timeout:180000,maxBuffer:1024*1024},(err,stdout)=>{
     role.end=Date.now();
     try{
      if(err)throw err;
      const lines=stdout.trim().split(/\r?\n/);
      const row=JSON.parse(lines.at(-1)!);
      if(name==='hermes'){
        const trail=lines.find(line=>line.startsWith('{"event":"catalog_model",'));
        const actual=trail?JSON.parse(trail):{};
        if(actual.cloud!==false||!actual.model||!actual.policyDigest)throw Error('Missing local route');
        const vote=String(row.text??'').trim().toUpperCase();
        if(row.exit_code!==0||!['REVIEW','READY'].includes(vote))throw Error('advisory');
        role.result={vote,model:actual.model,policy:actual.policyDigest,profileSkills:false,tokens:row.tokens,durationMs:row.duration_ms};
      }else role.result=row;
      role.status='done';
     }catch{role.status='unavailable'}
     if(cancelled.has(id)){role.status='cancelled';delete role.result}
     audit('end_'+name,role);logRoles();resolve()
    });
    ch.stdin?.on('error',()=>{});ch.stdin?.end(input);
   }))
 }
 if(plan.pi)branch('pi',[path.join(appRoot,'services/worker/catalog-tools.mjs'),r.source]);
 if(plan.hermes&&!Array.from(active.values()).some(t=>t!==r&&t.plan.hermes))branch('hermes',
    ['scripts/hermes-local.mjs','--lion-catalog','chat','--query-file','-','--oneshot','--format','stream-json','--ignore-rules','--toolsets','todo'],
    'Local catalog workflow. '+plan.items+' images. Product IDs came from source labels without visual identity verification. Is manual SKU review needed before publishing? Respond with only REVIEW or READY.\n');
 let fail=false;child.once('error',()=>{fail=true});
 createInterface({input:child.stdout}).on('line',line=>{
  try{
   const report=JSON.parse(line) as Report;
   if(!report.stage||!Number.isFinite(report.done)||!Array.isArray(report.active))return;
   r.report={...report,stage:['error','done'].includes(report.stage)?'checking':report.stage,roles};
   audit('worker',report);save(report.stage==='paused'?'PAUSED':'RUNNING')
  }catch{fail=true}
 });
 child.once('close',async code=>{
   try{
    audit('worker_exit',{code});await Promise.all(extra);
    const stopped=cancelled.delete(id);
    const found=fs.existsSync(path.join(dir,'index.html'))&&fs.existsSync(path.join(dir,'result.json'));
    const independent=roles.pi?.result as {checked:number;duplicates:number;failed:number}|undefined;
    const mismatch=independent&&(independent.checked!==r.report.done||independent.duplicates!==r.report.duplicates||independent.failed>0);
    const incomplete=Object.values(roles).some(x=>x.status!=='done')||(plan.pi&&!roles.pi)||(plan.hermes&&!roles.hermes);
    const stage=stopped||code===3?'cancelled':fail||!found||![0,2].includes(code??1)?'error':code===2||mismatch||incomplete?'partial':'done';
    r.report={...r.report,active:[],stage,incomplete,mismatch:!!mismatch,manualReview:true};
    audit('complete',{stage,mismatch:!!mismatch});save(stage==='done'?'SUCCEEDED':stage==='cancelled'?'CANCELLED':stage==='partial'?'PARTIAL':'FAILED');
   }catch{r.report.stage='error'}finally{active.delete(project)}
 });
 return view(r)
}

