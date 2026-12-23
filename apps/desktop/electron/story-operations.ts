import type {StoryRequest} from '../../../packages/core/src/ipc/story.ts';
import {nativeImage,dialog} from './electron-api.ts';
import type {WorkerSupervisor} from './worker-supervisor.ts';
import {type ImageDeps,type ImageQuote,submitNativeReferenceImage,pollNativeReferenceImage} from './longxiabot-image-production.ts';
import {downloadLongXiaVideo} from './longxiabot-video.ts';
import path from 'node:path';
import fs from 'node:fs';
import crypto from 'node:crypto';
import {appDataRoot} from './paths.ts';
import {WorksRepo} from './works-repo.ts';

// Give the single-image worker the complete current board, including replacements.
export async function inspectGrid(worker:WorkerSupervisor,files:string[],question:string){
 const buffer=proofGrid(files,true);
 const image=path.join(appDataRoot(),'tmp',crypto.randomUUID()+'.png');
 fs.mkdirSync(path.dirname(image),{recursive:true});fs.writeFileSync(image,buffer,{flag:'wx'});
 try{
   const response=await worker.request('vlm',{image,question:'图中每格是一张独立照片，由左至右再从上到下阅读。'+question,
     jsonSchema:{type:'object',properties:{verdict:{type:'string',enum:['PASS','FIX']},seen:{type:'integer'},comment:{type:'string',minLength:6,maxLength:85}},required:['verdict','seen','comment']}},240000);
   if(response.status!=='OK')throw Error('本机视觉服务暂不可用。');
   return String((response.result as {response?:string})?.response??'');
 }finally{fs.rmSync(image,{force:true})}
}

export async function generateGrid(r:StoryRequest,prompt:string,deps:ImageDeps,offers:(ImageQuote&{projectId:string;provider:string;imageCount:number})[]){
 const {projectId,skuId}=r;
 const photo=new WorksRepo(deps.db).getAsset(r.photoId??'');
 if(photo?.projectId!==projectId||photo.skuId!==skuId||photo.role!=='PRODUCT_REFERENCE'||photo.kind!=='image')throw Error('请先选择本品资料图。');
 const offer=offers.find(o=>o.projectId===projectId&&o.provider==='longxiabot'&&o.imageCount===1);
 if(!offer)throw Error('本项目缺少已核价的单图服务。可以复制生图要求并导入剧情图。');
 const job={projectId,skuId,shotId:'story-'+r.revision+'-'+(r.index??'grid'),model:offer.model,size:offer.size,referenceAssetIds:[photo.assetId],prompt};
 const quote=await deps.quote(job);
 if(!quote||!Number.isSafeInteger(quote.maxFen)||quote.maxFen<=0)throw Error('无法核对图片报价。');
 const choice=await dialog.showMessageBox({type:'question',title:'生成剧情图',message:'发送当前选中的 1 张商品图和剧本要求到 LongXiaBot，生成 1 张图片。',detail:offer.model+' · '+offer.size+' · 本次上限 ¥'+(quote.maxFen/100).toFixed(2)+'。不会发送实拍视频或发起视频制作。',buttons:['取消','确认生图'],defaultId:0,cancelId:0});
 if(choice.response!==1)return '';
 const result=await submitNativeReferenceImage(job,{...deps,quote:async()=>quote});
 if(!result.taskId)throw Error('图片任务尚无有效回执，请在项目费用中核对。');
 return result.requestId;
}
export async function pollGrid(projectId:string,id:string,deps:ImageDeps){
 let bytes:Buffer|null=null;
 const result=await pollNativeReferenceImage(projectId,id,deps,async url=>{
   const dest=path.join(appDataRoot(),'tmp',crypto.randomUUID()+'.img');
   fs.mkdirSync(path.dirname(dest),{recursive:true});
   try{
     const info=await downloadLongXiaVideo(url,dest);
     if(info.bytes>32*1024*1024)throw Error('图片过大，请另行导入。');
     bytes=fs.readFileSync(dest);
   }finally{fs.rmSync(dest,{force:true})}
 });
 if(result.state==='FAILED')return Buffer.alloc(0);
 return bytes;
}

export function proofGrid(files:string[],review:boolean){
 const cols=files.length===1?1:files.length===4?2:3,w=files.length===1?768:384,h=files.length===1?512:256,width=w*cols,height=h*(files.length/cols),gap=review?2:0;
 const buffer=Buffer.alloc(width*height*4,255);
 files.forEach((file,i)=>{
   const original=nativeImage.createFromPath(file);
   const size=original.getSize(), ratio=Math.min((w-gap)/size.width,(h-gap)/size.height);
   const tile=original.resize({width:Math.max(1,Math.round(size.width*ratio)),height:Math.max(1,Math.round(size.height*ratio))});
   const {width:tw,height:th}=tile.getSize(),pixels=tile.toBitmap();
   const x=i%cols*w+Math.floor((w-tw)/2),y=Math.floor(i/cols)*h+Math.floor((h-th)/2);
   for(let row=0;row<th;row++)pixels.copy(buffer,((y+row)*width+x)*4,row*tw*4,(row+1)*tw*4);
 });
 return nativeImage.createFromBitmap(buffer,{width,height}).toPNG();
}

import * as localArt from './comfyui.ts';
import type {WorksRepo as StoryRepo} from './works-repo.ts';
export async function draftLocal(repo:StoryRepo,req:StoryRequest,files:string[],title:string,revision:string){
 const {projectId}=req;
 const intent=crypto.createHash('sha256').update(JSON.stringify([projectId,req.skuId,revision,req.index??null,title])).digest('hex');
 const requestId='grid_'+intent;
 const prompt='cinematic commercial photography, warm natural light, crisp realistic textures, consistent lighting and characters. '+title.slice(0,400);
 const existing=repo.getGenerationRequest(requestId);
 const started=new Date().toISOString();
 const seed=parseInt(intent.slice(0,7),16);
 const record=existing??{requestId,projectId,providerId:'comfyui-local',modelId:localArt.COMFYUI_IMAGE_MODEL,kind:'IMAGE_GENERATION',prompt,
  paramsJson:JSON.stringify({revision,seed,role:'ORIGINAL_STORYBOARD',count:files.length}),state:'SUBMITTED',error:null,estimatedCost:0,actualCost:0,providerTaskId:null,createdAt:started,updatedAt:started};
 const folder=path.dirname(files[0]!);
 const target=path.join(folder,requestId+'.png');
 if(existing?.state==='SUCCEEDED'&&fs.existsSync(target)){
   const cached=fs.readFileSync(target);
   if(crypto.createHash('sha256').update(cached).digest('hex')===JSON.parse(existing.paramsJson).sha256)return cached;
   throw Error('旧分镜校验失败，请先核对文件。');
 }
 const promptId=existing?.providerTaskId??await localArt.repaintBoard(proofGrid(files,false),prompt,seed);
 repo.saveGenerationRequest({...record,providerTaskId:promptId});
 const bytes=await localArt.boardResult(promptId);
 fs.writeFileSync(target,bytes);
 const sha256=crypto.createHash('sha256').update(bytes).digest('hex');
 repo.saveGenerationRequest({...record,providerTaskId:promptId,updatedAt:new Date().toISOString(),state:'SUCCEEDED',
   paramsJson:JSON.stringify({...JSON.parse(record.paramsJson),output:requestId+'.png',sha256,review:'PENDING'})});
 return bytes;
}
