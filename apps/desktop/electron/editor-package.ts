import {allowedStudy} from './illustrated-study.ts';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import {promisify} from 'node:util';
import {execFile} from 'node:child_process';
import {shell} from './electron-api.ts';
import {probeJianying} from './desktop-apps.ts';
import {checkSelections,licensedClips} from './creation-review.ts';
import {workspaceAssetDir,ffmpegBin} from './paths.ts';
import type {WorksDb} from './works-db.ts';
import type {WorksRepo} from './works-repo.ts';
import type {IpcMap} from '../../../packages/core/src/ipc/contract.ts';

type Segment={originalAssetId:string;inMs:number;durationMs:number;sha256:string};
const read=(file:string)=>JSON.parse(fs.readFileSync(file,'utf8'));
const sha=(file:string)=>crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const clean=(v:string)=>v.replace(/^sha256-/,'');
export async function editorPackage(db:WorksDb,repo:WorksRepo,req:IpcMap['works:editorPackage']['req'],inventory:IpcMap['creative:piPreflight']['res']){
 const {projectId,assetId}=req;
 const asset=repo.getAsset(assetId),sku=repo.getProductTruth(projectId)?.skuId;
 if(!sku||asset?.projectId!==projectId||asset.skuId!==sku||asset.kind!=='video'||asset.role!=='review_draft'||!asset.durationMs)throw Error('请选择本项目的审阅稿。');
 const root=workspaceAssetDir(projectId),dir=path.join(root,'创作任务');
 const getFile=(rel:string,digest:string)=>{
   const file=path.resolve(root,rel);
   if(!file.startsWith(path.resolve(root)+path.sep)||sha(file)!==clean(digest))throw Error('请检查素材完整性。');
   return file;
 };
 const rendered=getFile(asset.relPath,asset.digest);
 const source=fs.existsSync(dir)&&fs.readdirSync(dir).filter(n=>/^cut_[a-z0-9]+$/i.test(n)).map(n=>path.join(dir,n)).find(folder=>{
   const f=path.join(folder,'审核记录.json');
   if(!fs.existsSync(f))return false;
   const receipt=read(f);
   return receipt.assetId===assetId&&clean(receipt.sha256)===clean(asset.digest)&&
    !!db.raw.prepare('SELECT 1 FROM final_export WHERE asset_id=? AND project_id=? AND export_id=? AND timeline_id=? AND digest=?').get(assetId,projectId,receipt.exportId,receipt.timelineId,asset.digest);
 });
 if(!source)throw Error('请先从剪辑页导出含时间线的审阅稿。');
 const manifest=read(path.join(source,'时间线.json')),clips:Segment[]=manifest.clips;
 if(manifest.skuId!==sku||!Array.isArray(clips)||!clips.length||clips.length>12)throw Error('时间线需要核对。');
 const licensed=licensedClips(repo,projectId,sku);
 const inputs=clips.map(c=>{
   const item=repo.getAsset(c.originalAssetId);
   if(!item||item.projectId!==projectId||item.kind!=='video'||(item.skuId&&item.skuId!==sku)||
      !(item.role==='OWN_FOOTAGE'||(item.role==='MOTION_GRAPHIC'&&allowedStudy(repo,projectId,sku,item.assetId))||(item.role==='MOTION_REFERENCE'&&licensed.has(item.assetId)))||
      clean(item.digest)!==clean(c.sha256)||!Number.isSafeInteger(c.inMs)||!Number.isSafeInteger(c.durationMs)||c.durationMs<250||
      c.inMs<0||c.inMs+c.durationMs>(item.durationMs??0))throw Error('需重新核对本镜授权和区间。');
   return getFile(item.relPath,item.digest);
 });
 checkSelections(db,repo,projectId,sku,[...clips,{sha256:asset.digest,inMs:0,durationMs:asset.durationMs}]);
 const folder=path.join(dir,'剪映交接-'+crypto.randomUUID().slice(0,10));
 const cuts=path.join(folder,'分段素材');fs.mkdirSync(cuts,{recursive:true});
 let start=0;
 const rows=['顺序,文件,起点毫秒,时长毫秒,源入点毫秒'];
 for(const [i,c] of clips.entries()){
   const name=String(i+1).padStart(2,'0')+'.mp4';
   await promisify(execFile)(ffmpegBin(),['-v','error','-nostdin','-ss',String(c.inMs/1000),'-i',inputs[i]!,'-t',String(c.durationMs/1000),
    '-map','0:v:0','-map','0:a:0?','-c:v','libx264','-preset','veryfast','-crf','17','-c:a','aac','-movflags','+faststart',path.join(cuts,name)],{windowsHide:true,timeout:120000});
   rows.push([i+1,name,start,c.durationMs,c.inMs].join(','));start+=c.durationMs;
 }
 const srt=path.join(source,'字幕.srt'),subtitle=fs.existsSync(srt);
 if(subtitle)fs.copyFileSync(srt,path.join(folder,'字幕.srt'));
 fs.copyFileSync(rendered,path.join(folder,'审阅稿.mp4'));
 fs.writeFileSync(path.join(folder,'剪辑表.csv'),'\uFEFF'+rows.join('\r\n'));
 for(const [stem,track] of [['旁白',manifest.voiceover],['配乐',manifest.soundtrack]] as const){
   if(!track)continue;
   const entry=repo.listAssets(projectId).find(a=>a.kind==='audio'&&clean(a.digest)===clean(track.sha256)&&
    (a.role==='voiceover'||(a.skuId===sku&&a.role==='OWN_FOOTAGE')));
   if(!entry)throw Error('请核对音轨来源。');
   fs.copyFileSync(getFile(entry.relPath,entry.digest),path.join(folder,stem+path.extname(entry.relPath)));
 }
 fs.writeFileSync(path.join(folder,'时间线.json'),JSON.stringify({fps:manifest.fps,shots:clips.map((c,i)=>({file:'分段素材/'+String(i+1).padStart(2,'0')+'.mp4',durationMs:c.durationMs})),cues:manifest.cues},null,2));
 const domestic=probeJianying();
 const editor=domestic.installed?domestic:probeJianying('capcut');
 fs.writeFileSync(path.join(folder,'导入说明.txt'),[
   '在剪映或 CapCut 新建项目。按编号导入分段素材，按顺序加入主轨。若有独立旁白和配乐，均从零秒开始。插画演示与倒放说明须保留，审阅稿未经商用批准。',
   '审阅稿.mp4 供比对节奏、配音和画幅。'+(subtitle?'可从本地字幕导入 字幕.srt。':'本版没有独立字幕。')+(manifest.burnSubtitles?'审阅稿已带字幕，避免重复叠加。':''),
   'Pi 已核对本项目。参考片共 '+inventory.expected+' 镜，本次交接 '+clips.length+' 段。'
 ].join('\r\n'));
 const opened=req.launch&&!!editor.installPath&&!(await shell.openPath(editor.installPath));
 return {opened,folder,subtitle,editor:editor.installed?editor.label:'',clips:clips.length};
}
