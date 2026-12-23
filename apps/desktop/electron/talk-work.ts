import fs from 'node:fs';
import path from 'node:path';
import {randomUUID,createHash} from 'node:crypto';
import {spawn} from 'node:child_process';
import {createInterface} from 'node:readline';
import {shell} from './electron-api.ts';
import {pythonExe,workspaceAssetDir} from './paths.ts';
import type {WorksDb} from './works-db.ts';
import type {WorksRepo} from './works-repo.ts';

type Edit={base?:string;index?:number;text?:string;terms?:string};
type Session={id:string;project:string;asset:string;attempt:number;stage:string;pct:number;revs:string[];selected:number;request:Edit;order:number;out?:string;history:string[]};
type Input={projectId:string;op:string;asset?:string;text?:string;index?:number};
const active=new Map<string,Session>();
function write(p:string,data:string){
 const tmp=p+'.'+randomUUID()+'.tmp';fs.writeFileSync(tmp,data,{flag:'wx'});fs.renameSync(tmp,p);
}
function read(p:string){return JSON.parse(fs.readFileSync(p,'utf8'))}
function plain(file:string){
 if(fs.realpathSync.native(file)!==file||fs.statSync(file).nlink>1&&fs.statSync(file).isFile())throw Error('SCOPE');
 return file;
}
export function talkWork(db:WorksDb,repo:WorksRepo,root:string,req:Input){
 const {projectId:project,op}=req;
 const last=db.raw.prepare("SELECT task_id FROM production_task WHERE project_id=? AND workflow_type='INTERVIEW' ORDER BY rowid DESC LIMIT 1").get(project) as {task_id:string}|undefined;
 if(!last&&op!=='start')return null;
 const id=last?.task_id??'voice_'+randomUUID();
 if(!/^voice_[a-f0-9-]{36}$/.test(id))throw Error('TASK');
 const parent=plain(workspaceAssetDir(project)),dir=path.join(parent,id);
 if(!last)fs.mkdirSync(dir);plain(dir);
 const meta=path.join(dir,'task.json');
 const hot=active.get(project);
 const s:Session=hot??(last?read(plain(meta)):{id,project,asset:req.asset,attempt:0,stage:'new',pct:0,revs:[],selected:-1,order:0,history:[],request:{terms:String(req.text??'').slice(0,300)}});
 if(s.id!==id||s.project!==project||s.revs.some(x=>!/^v[0-9]+$/.test(x)))throw Error('PROJECT');
 if(!hot&&s.stage!=='new'&&!['done','failed','cancelled'].includes(s.stage))s.stage='interrupted';
 const revision=()=>{const rev=s.revs[s.selected];if(!rev)throw Error('未找到当前剪辑版本，请重新选择。');return rev};
 const result=()=>plain(path.join(dir,revision()));
 const view=()=>{
   const file=revision()?result():'';
   const plan=file?read(plain(path.join(file,'plan.json'))):null;
   return {id,stage:s.stage,pct:s.pct,selected:s.selected,count:s.revs.length,roles:s.history,plan,
     movie:file?plain(path.join(file,'vertical.mp4')):null,clean:file?plain(path.join(file,'clean.mp4')):null};
 };
 const log=(action:string,fields:object={})=>fs.appendFileSync(path.join(dir,'run.jsonl'),JSON.stringify({id,attempt:s.attempt,time:Date.now(),action,...fields})+'\n');
 const save=(state:string)=>{
   write(meta,JSON.stringify(s));
   repo.saveProductionTask({taskId:id,projectId:project,skuId:null,workflowType:'INTERVIEW',state,attempts:s.attempt,
    modelId:'whisper-large-v3',processingCost:0,acceptedAssetId:s.out??null});
 };
 const control=(v:string)=>write(path.join(dir,'control.txt'),v);
 if(op==='status')return view();
 if(op==='folder'&&revision()){shell.showItemInFolder(path.join(result(),'vertical.mp4'));return view()}
 if(hot){
   if(['pause','resume','cancel'].includes(op)){
     control(op==='resume'?'run':op);s.stage=op==='resume'?'working':op==='pause'?'pausing':'stopping';log(op);save('RUNNING')
   }
   return view()
 }
 if(op==='undo'||op==='redo'){
   const sel=s.selected+(op==='undo'?-1:1);
   if(s.revs[sel]){s.selected=sel;s.stage='done';s.out=read(plain(path.join(result(),'assets.json'))).vertical;save('SUCCEEDED');log(op,{revision:revision()})}
   return view()
 }
 if(op==='edit'){
   const text=req.text?.trim();
   if(!revision()||req.index===undefined||!Number.isInteger(req.index)||!text||text.length>42||/[\r\n]/.test(text))throw Error('EDIT');
   const before=read(plain(path.join(result(),'plan.json'))).lines[req.index!]?.text;
   if(!before||before===text)return view();
   s.request={base:revision(),text,index:req.index}
 }else if(!(op==='start'&&!last||op==='resume'&&['failed','interrupted','cancelled'].includes(s.stage)))return view();
 if(active.size)throw Error('请先完成正在处理的口播');
 const source=repo.getAsset(s.asset);
 if(!source||source.projectId!==project||source.kind!=='video'||source.role!=='OWN_FOOTAGE'||path.basename(source.relPath)!==source.relPath)throw Error('SOURCE');
 const input=plain(path.join(parent,source.relPath)),name='v'+(++s.order),out=path.join(dir,name);
 fs.mkdirSync(out);write(path.join(out,'request.json'),JSON.stringify(s.request));control('run');
 s.attempt++;s.stage='inspect';s.pct=0;s.history=[];save('RUNNING');active.set(project,s);log('start',{name,source:source.digest});
 const child=spawn(pythonExe(),['-I','-B',path.join(root,'services/worker/talk_edit.py'),input],{cwd:out,windowsHide:true,
  env:{...process.env,HF_HUB_OFFLINE:'1',OPENBLAS_NUM_THREADS:'1'},stdio:['ignore','pipe','ignore']});
 let err=false;
 child.on('error',()=>err=true);
 createInterface({input:child.stdout}).on('line',line=>{
   try{const row=JSON.parse(line);
     if(!['inspect','listen','cut','titles','draft','verify','verified','paused'].includes(row.role))return;
     if(!['pausing','stopping'].includes(s.stage)||row.role==='paused')s.stage=row.role;
     if(row.pct!==null)s.pct=row.pct;
     if(!s.history.includes(row.role))s.history.push(row.role);
     save(s.stage==='paused'?'PAUSED':'RUNNING');log('worker',row)
   }catch{err=true}
 });
 child.once('close',code=>{
  const before=structuredClone(s);
  try{
   if(code!==0||err||!s.history.includes('verified')||fs.readFileSync(path.join(dir,'control.txt'),'utf8')==='cancel')throw Error('PROCESS');
   const plan=read(plain(path.join(out,'plan.json')));
   const assets:Record<string,string>={};
   db.raw.exec('BEGIN IMMEDIATE');
   try{
    for(const type of ['vertical','clean']){
     const f=type+'.mp4',target=plain(path.join(out,f)),data=fs.readFileSync(target),digest=createHash('sha256').update(data).digest('hex');
     if(digest!==plan[f].sha256||plan[f].w!==1080||plan[f].h!==1920)throw Error('VERIFY');
     const assetId='as_'+randomUUID().replaceAll('-','').slice(0,20);
     repo.insertAsset({assetId,projectId:project,skuId:null,kind:'video',role:'interview_'+type,digest,
       relPath:path.relative(parent,target).replaceAll('\\','/'),bytes:data.length,width:1080,height:1920,durationMs:Math.round(plan[f].sec*1000),createdAt:db.now()});
     repo.insertAssetLineage({lineageId:'lin_'+randomUUID(),childAssetId:assetId,parentAssetId:s.asset,relation:'SOURCE'});assets[type]=assetId
    }
    if(!assets.vertical)throw Error('竖版作品未登记');
    write(path.join(out,'assets.json'),JSON.stringify(assets));
    s.revs=s.revs.slice(0,s.selected+1).concat(name);s.selected++;s.out=assets.vertical;s.stage='done';save('SUCCEEDED');log('commit',{assets,name,draft:plan.draft});
    db.raw.exec('COMMIT')
   }catch(e){db.raw.exec('ROLLBACK');throw e}
  }catch(e){
    Object.assign(s,before);s.stage=code===3||s.stage==='stopping'?'cancelled':'failed';
    log(s.stage,{code,failure:String(e).slice(0,160)});save(s.stage==='cancelled'?'CANCELLED':'FAILED')
  }finally{active.delete(project)}
 });
 return view();
}

