import {auditCommercialMotion} from './commercial-verifier.ts';
import { createHash } from 'node:crypto';
import { copyFile, mkdir } from 'node:fs/promises';
import { constants, existsSync } from 'node:fs';
import path from 'node:path';
import type { TimelineDoc, SubtitleCue, SubtitleStyle, AssetRow, QaReport } from '../../../packages/core/src/ipc/contract.ts';
import type { WorksDb } from './works-db.ts';
import { WorksRepo } from './works-repo.ts';
import { assertQualifiedGeneratedMedia, productIdentity, type IdentityStatus } from './product-identity-qc.ts';
import { splitCaptionLines } from './benchmark-truth.ts';
import { VideoPlanConstraint } from './native-video-plan.ts';

export function commercialSubtitleStyle(width: number, height: number): SubtitleStyle {
  const portrait = height > width;
  return {
    fontName:'Arial',fontSize:Math.round(Math.min(width * 0.038, height * 0.043)),
    primaryColour:'#FFFFFF',outlineColour:'#101010',backColour:'#00000000',
    outline:2,shadow:1,alignment:2,marginV:Math.round(height * (portrait ? .23 : .1)),
    marginL:Math.round(width * .11),marginR:Math.round(width * (portrait ? .17 : .11)),
  };
}

export function commercialCaption(text: string) {
  const lines = splitCaptionLines(text, 22, false);
  if (lines.length > 2 || lines.some(line => line.length > 22) || /[{}\\]/.test(text)) {
    throw new Error('字幕须保留完整单词，每条最多两行，每行最多 22 个字符。');
  }
  return lines.join('\n');
}

export interface NativeFinishInput {
  projectId:string; skuId:string;
  clips:readonly {assetId:string; inMs:number; durationMs:number; caption?:string}[];
  voiceoverAssetId?:string;
}
export interface NativeFinishDeps {
  db:WorksDb;
  assetDirectory:(projectId:string)=>string;
  verifyShot:(asset:AssetRow, inMs:number, durationMs:number)=>Promise<IdentityStatus>;
  render:(doc:Omit<TimelineDoc,'timelineId'|'versionNo'|'createdAt'>, cues:SubtitleCue[], voiceoverAssetId?:string)=>Promise<{ok:boolean;absPath:string|null}>;
  verifyFinal:(file:string, durationMs:number, cues:SubtitleCue[])=>Promise<{digest:string;bytes:number;durationMs:number;identityStatus:IdentityStatus;qa:QaReport}>;
  creativeFidelity?: Record<string, unknown>;
}

/** Assemble only positively verified shots with the existing timeline and Works stores. */
export async function finalizeNativeVideo(input:NativeFinishInput,deps:NativeFinishDeps) {
  const repo=new WorksRepo(deps.db), truth=repo.getProductTruthBySku(input.projectId,input.skuId);
  if (!truth?.verified || !productIdentity(truth)) throw new Error('商品身份尚未确认，不能制作最终作品。');
  if (!Array.isArray(input.clips) || input.clips.length<2 || input.clips.length>40) throw new Error('需要 2–40 个已审核镜头。');
  const allowed=new Set([truth.name,...truth.coreSellingPoints]);
  const rows=repo.listGenerationRequests(input.projectId).filter(row=>row.kind==='VIDEO_SHOT_GENERATION' && row.state==='SUCCEEDED');
  const approved=new Set(rows.flatMap(row=>{try {const p=JSON.parse(row.paramsJson);return p.identityStatus==='IDENTITY_VERIFIED'&&p.skuId===input.skuId?[p.assetId]:[];}catch{return [];}}));
  let elapsed=0; const cues:SubtitleCue[]=[];
  const usedRanges = new Map<string,{start:number;end:number}[]>();
  const clips=input.clips.map((item,index)=>{
    const asset=repo.getAsset(item.assetId);
    if (!asset || asset.projectId!==input.projectId || asset.skuId!==input.skuId || asset.kind!=='video' || asset.role!=='AI_SHOT' || !approved.has(asset.assetId)) throw new Error('镜头未通过商品审核或不属于当前商品。');
    if (!Number.isInteger(item.inMs) || item.inMs<0 || !Number.isInteger(item.durationMs) || item.durationMs<400 || !asset.durationMs || item.inMs+item.durationMs>asset.durationMs) {
      throw new VideoPlanConstraint('CLIP_OUT_OF_BOUNDS','镜头时间范围无效。',{clip:index+1,availableMs:asset.durationMs??0,
        ...(Number.isSafeInteger(item.inMs)?{inMs:item.inMs}:{}),...(Number.isSafeInteger(item.durationMs)?{durationMs:item.durationMs}:{})});
    }
    const ranges = usedRanges.get(item.assetId) ?? [];
    const end = item.inMs + item.durationMs;
    if (ranges.some(range => range.start < end && range.end > item.inMs)) {
      throw new VideoPlanConstraint('REPEATED_FOOTAGE','同一生成镜头的重叠素材区间不能重复填充时间线。',{clip:index+1});
    }
    usedRanges.set(item.assetId,[...ranges,{start:item.inMs,end}]);
    const caption=(item.caption??'').trim();
    if (caption && !allowed.has(caption)) throw new Error('字幕含未确认的商品描述。');
    const startMs=elapsed;elapsed+=item.durationMs;
    if(caption)cues.push({index:cues.length+1,startMs,endMs:elapsed,text:commercialCaption(caption)});
    return {clipId:`native-${index+1}`,assetId:asset.assetId,trackKind:'video' as const,startMs,durationMs:item.durationMs,inMs:item.inMs};
  });
  if(elapsed<20000||elapsed>60000)throw new VideoPlanConstraint('DELIVERY_DURATION','商业视频时间线须为 20–60 秒。',{timelineMs:elapsed,minMs:20000,maxMs:60000});
  if(input.voiceoverAssetId){
    const voice=repo.getAsset(input.voiceoverAssetId);
    if(!voice||voice.projectId!==input.projectId||voice.kind!=='audio'||(voice.skuId&&voice.skuId!==input.skuId))throw new Error('配音素材不属于当前订单。');
    if(voice.durationMs && voice.durationMs>elapsed) throw new VideoPlanConstraint('TIMELINE_SHORTER_THAN_NARRATION','时间线短于已选配音。',
      {timelineMs:elapsed,narrationMs:voice.durationMs,missingMs:voice.durationMs-elapsed});
  }
  const fingerprint=createHash('sha256').update(JSON.stringify(input)).digest('hex'), requestId='native_draft_'+fingerprint;
  const previous=repo.getGenerationRequest(requestId);
  if(previous?.state==='NEEDS_HUMAN_REVIEW')return JSON.parse(previous.paramsJson).result;
  const candidateAssetId='asset_'+fingerprint.slice(0,24);
  if(previous && (previous.state!=='FAILED' || repo.getAsset(candidateAssetId) ||
      existsSync(path.join(deps.assetDirectory(input.projectId),candidateAssetId+'.mp4')))) throw new Error('此制作任务已有记录，请先查看或恢复原作品。');
  const now=deps.db.now();
  const job={requestId,projectId:input.projectId,providerId:'worker',modelId:'existing-media',kind:'HERMES_VIDEO_DRAFT',prompt:'',
    paramsJson:'{}',estimatedCost:0,actualCost:0,providerTaskId:null,state:'RUNNING',error:null,createdAt:now,updatedAt:now};
  if(previous){const claim=deps.db.raw.prepare("UPDATE generation_request SET state='RUNNING',error=NULL,updated_at=? WHERE request_id=? AND state='FAILED'").run(now,requestId);
    if(Number(claim.changes)!==1)throw new Error('制作任务正在恢复。');}
  else if(!repo.insertGenerationRequest(job))throw new Error('已有相同制作任务。');
  try {
    for(const clip of clips){const asset=repo.getAsset(clip.assetId)!;assertQualifiedGeneratedMedia(await deps.verifyShot(asset,clip.inMs,clip.durationMs),asset.assetId);}
    const doc={projectId:input.projectId,width:1080,height:1920,fps:30,durationMs:elapsed,clips};
    const timeline=repo.saveTimeline(doc), rendered=await deps.render(doc,cues,input.voiceoverAssetId);
    if(!rendered.ok||!rendered.absPath)throw new Error('Worker 未完成视频渲染。');
    const check=await deps.verifyFinal(rendered.absPath,elapsed,cues);
    assertQualifiedGeneratedMedia(check.identityStatus,'final');
    if(!check.qa.passed)throw new Error('最终视频未通过质量检查。');
    const required=deps.creativeFidelity?.shots;
    let creative=deps.creativeFidelity;
    if (Array.isArray(required)) {
      if(required.length!==clips.length) throw Error('剧情覆盖不完整。');
      const evidence=await auditCommercialMotion(rendered.absPath, clips.map((clip,i)=>({
        id:clip.clipId,startMs:clip.startMs,durationMs:clip.durationMs,action:required[i].action
      })));
      if(evidence.status==='FAIL') throw new VideoPlanConstraint('MISSING_ACTION',
        'CREATIVE_FIDELITY：请重新制作缺失动作 '+evidence.missing.join(', '),{missingCount:evidence.missing.length});
      creative={...deps.creativeFidelity,status:evidence.status,motionAudit:evidence};
    }
    const assetId=candidateAssetId,relPath=assetId+'.mp4',dir=deps.assetDirectory(input.projectId);
    await mkdir(dir,{recursive:true});await copyFile(rendered.absPath,path.join(dir,relPath),constants.COPYFILE_EXCL);
    const result={timelineId:timeline.timelineId,assetId,qaId:check.qa.qaId,exportId:'',digest:check.digest,durationMs:check.durationMs,reviewRequired:true,commercialStatus:'NEEDS_REVIEW'};
    deps.db.raw.exec('BEGIN IMMEDIATE');
    try {
      const commercialIssues=[...(input.voiceoverAssetId?[]:['VOICEOVER_NOT_PROVIDED']), 'MUSIC_AND_EFFECTS_NOT_VERIFIED',
        ...(new Set(clips.map(clip=>clip.assetId)).size<2?['SINGLE_SOURCE_COVERAGE']:[])];
      repo.saveQa({...check.qa,projectId:input.projectId,technical:{...check.qa.technical,skuId:input.skuId,
        approvedDigest:check.digest,commercialIssues,
        ...(creative ? {creativeFidelity:creative} : {}),
        technicalQuality:{gate:'TECHNICAL_QUALITY',status:check.qa.passed?'PASS':'FAIL'},
        humanAcceptance:{gate:'HUMAN_ACCEPTANCE',status:'DRAFT'},
        productFidelity:{gate:'PRODUCT_FIDELITY',status:check.identityStatus}}});
      repo.insertAsset({assetId,projectId:input.projectId,skuId:input.skuId,kind:'video',role:'review_draft',digest:check.digest,relPath,bytes:check.bytes,width:1080,height:1920,durationMs:check.durationMs,createdAt:now});
      result.exportId=repo.recordExport({projectId:input.projectId,timelineId:timeline.timelineId,assetId,channel:'review_draft',width:1080,height:1920,durationMs:check.durationMs,codec:'h264',digest:check.digest,relPath,qaId:check.qa.qaId,cleanExport:false});
      for(const parentAssetId of new Set(clips.map(clip=>clip.assetId)))repo.insertAssetLineage({
        lineageId:'lin_'+createHash('sha256').update(assetId+'\0'+parentAssetId).digest('hex').slice(0,24),
        childAssetId:assetId,parentAssetId,relation:'SOURCE'});
      if(input.voiceoverAssetId)repo.insertAssetLineage({lineageId:'lin_'+createHash('sha256').update(assetId+'\0voice\0'+input.voiceoverAssetId).digest('hex').slice(0,24),
        childAssetId:assetId,parentAssetId:input.voiceoverAssetId,relation:'VOICEOVER'});
      repo.saveGenerationRequest({...job,state:'NEEDS_HUMAN_REVIEW',paramsJson:JSON.stringify({result,commercialIssues}),updatedAt:deps.db.now()});
      deps.db.raw.exec('COMMIT');
    }catch(error){deps.db.raw.exec('ROLLBACK');throw error;}
    return result;
  } catch(error) {repo.saveGenerationRequest({...job,state:'FAILED',error:error instanceof Error?error.message:'作品制作失败',updatedAt:deps.db.now()});throw error;}
}
