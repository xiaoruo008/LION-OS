import {createHash} from 'node:crypto';
import type {WorksDb} from './works-db.ts';
import {WorksRepo} from './works-repo.ts';
import {commercialBudget} from './commercial-budget.ts';
import {ProviderRejectedError,SubmissionUnknownError,type LongXiaTransport} from './longxiabot-video.ts';
import {requireIsolation} from './longxiabot-production.ts';
import {editReferenceImage,submitReferenceImage,queryReferenceImage} from './longxiabot-image.ts';

export interface ImageQuote {model:string; size:string; maxFen:number; verifiedAt:string; source:string; evidenceKind:'PROVIDER_CONFIRMED'}
export interface ImageRequest {projectId:string; skuId:string; shotId:string; model:string; prompt:string; size:string; referenceAssetIds:readonly string[]}
export interface ImageDeps {
  db:WorksDb;transport:LongXiaTransport;
  quote:(request:ImageRequest)=>Promise<ImageQuote|null>;
  resolve:(request:ImageRequest)=>{images:string[];digests:string[]};
}

/** Reserve against the existing order ledger before crossing the paid boundary. */
export async function submitNativeReferenceImage(request:ImageRequest,deps:ImageDeps) {
  requireIsolation({db:deps.db,transport:deps.transport});
  if(!request.projectId||!request.skuId||!request.shotId||!request.referenceAssetIds.length||request.referenceAssetIds.length>3 ||
     new Set(request.referenceAssetIds).size!==request.referenceAssetIds.length)throw Error('商品参考图不完整。');
  const repo=new WorksRepo(deps.db), budget=commercialBudget(repo,request.projectId);
  if(!budget.approvedAt||!budget.cloudProductPhotosAuthorized)throw Error('订单缺少 LongXiaBot 商品图处理授权。');
  const quote=await deps.quote(request);
  if(!quote||quote.evidenceKind!=='PROVIDER_CONFIRMED'||quote.model!==request.model||quote.size!==request.size||
      !Number.isSafeInteger(quote.maxFen)||quote.maxFen<1||!quote.source||!Number.isFinite(Date.parse(quote.verifiedAt))||
      Date.now()-Date.parse(quote.verifiedAt)>15*60_000||Date.parse(quote.verifiedAt)>Date.now()+60_000) throw Error('缺少当前服务商图片费用上界。');
  const {images,digests}=deps.resolve(request);
  if(images.length!==request.referenceAssetIds.length||digests.length!==images.length||digests.some(x=>!/^[a-f0-9]{64}$/i.test(x)))throw Error('商品图像血缘校验失败。');
  const fingerprint=createHash('sha256').update(JSON.stringify([request,digests])).digest('hex');
  const requestId='native_image_'+fingerprint;
  const existing=repo.getGenerationRequest(requestId);
  if(existing)return {requestId,state:existing.state,taskId:existing.providerTaskId,reused:true};
  const now=deps.db.now();
  deps.db.raw.exec('BEGIN IMMEDIATE');
  try {
    const prior=repo.getGenerationRequest(requestId);
    if(prior){deps.db.raw.exec('COMMIT');return {requestId,state:prior.state,taskId:prior.providerTaskId,reused:true};}
    const live=commercialBudget(repo,request.projectId);
    if(!live.approvedAt||!live.cloudProductPhotosAuthorized||live.remainingCny===null||quote.maxFen>Math.round(live.remainingCny*100))throw Error('订单余额不足或费用待核对。');
    if(!repo.insertGenerationRequest({requestId,projectId:request.projectId,providerId:'longxiabot',modelId:request.model,
      kind:'IMAGE_GENERATION',prompt:request.prompt,paramsJson:JSON.stringify({skuId:request.skuId,shotId:request.shotId,
        referenceAssetIds:request.referenceAssetIds,referenceSha256:digests,quote}),estimatedCost:quote.maxFen/100,
      actualCost:null,providerTaskId:null,state:'SUBMISSION_UNKNOWN',error:'请求已预留，需确认上游结果。',createdAt:now,updatedAt:now}))throw Error('图片请求无法保存。');
    deps.db.raw.exec('COMMIT');
  } catch(error){deps.db.raw.exec('ROLLBACK');throw error;}
  const row=repo.getGenerationRequest(requestId)!;
  try {
    const taskId=await submitReferenceImage({model:request.model,prompt:request.prompt,size:request.size,images},deps.transport);
    repo.saveGenerationRequest({...row,providerTaskId:taskId,state:'SUBMITTED',error:null,updatedAt:deps.db.now()});
    return {requestId,taskId,state:'SUBMITTED',reused:false};
  } catch(error){
    const rejected=error instanceof ProviderRejectedError;
    repo.saveGenerationRequest({...row,state:rejected?'REJECTED_REQUEST':'SUBMISSION_UNKNOWN',error:rejected?error.message:'提交结果未知，禁止重复提交。',updatedAt:deps.db.now()});
    throw error instanceof Error ? error : new SubmissionUnknownError();
  }
}

/** Poll only the persisted task. No signed URL or image bytes are returned to the agent. */
export async function pollNativeReferenceImage(projectId:string,requestId:string,deps:ImageDeps,onImage?:(url:string)=>Promise<void>) {
  requireIsolation({db:deps.db,transport:deps.transport});
  const repo=new WorksRepo(deps.db), row=repo.getGenerationRequest(requestId);
  if(!row||row.projectId!==projectId||row.kind!=='IMAGE_GENERATION'||row.providerId!=='longxiabot')throw Error('未找到图片任务。');
  if(!row.providerTaskId)return {requestId,state:row.state,taskId:null};
  const task=await queryReferenceImage(row.providerTaskId,deps.transport);
  const state=task.state==='SUCCEEDED'?'NEEDS_REVIEW':task.state;
  repo.saveGenerationRequest({...row,state,actualCost:task.actualCostCny,error:task.state==='SUCCEEDED'?'图片尚未登记及完成商品审核。':null,updatedAt:deps.db.now()});
  if(onImage&&task.state==='SUCCEEDED'&&task.resultUrl)await onImage(task.resultUrl);
  return {requestId,state,taskId:task.id,resultAvailable:!!task.resultUrl,actualCostCny:task.actualCostCny};
}

// Quote records are provider-side evidence, never renderer-supplied values.
// For this order the original two tasks must count against the same grant.
export function boardCommercialStatus(repo:WorksRepo,projectId:string,order:string){
  const budget=commercialBudget(repo,projectId);
  return {historyBounded:false,availableFen:null,approved:false};
}
export interface BoardEditAuthorization extends ImageQuote {
  projectId:string;accountId:string;provider:string;imageCount:number;operation:'edit';mode:'commercial'|'flagship';
  balanceFen:number;confirmedInputs:string[];subject:string;currency:'CNY';endpoint:string;
}
export async function submitBoardEdit(request:ImageRequest,order:string,approval:BoardEditAuthorization,
  deps:ImageDeps,check:()=>void,save:(png:Buffer)=>string){
  requireIsolation(deps);
  const {images,digests}=deps.resolve(request);
  const repo=new WorksRepo(deps.db);
  const requestId='native_edit_'+createHash('sha256').update(JSON.stringify([request,digests])).digest('hex');
  const existing=repo.getGenerationRequest(requestId);
  if(existing)throw Error('已保留本次请求，请先查原单。');
  const now=deps.db.now();
  deps.db.raw.exec('BEGIN IMMEDIATE');
  try{
    check();
    const live=boardCommercialStatus(repo,request.projectId,order);
    if(!live.approved||!live.historyBounded||live.availableFen===null||!Number.isSafeInteger(approval.maxFen)||
      approval.maxFen<=0||approval.maxFen>live.availableFen||approval.maxFen>approval.balanceFen||
      !Number.isSafeInteger(approval.balanceFen)||approval.currency!=='CNY'||approval.operation!=='edit'||
      !approval.source||approval.provider!=='longxiabot'||approval.evidenceKind!=='PROVIDER_CONFIRMED'||
      approval.projectId!==request.projectId||approval.model!==request.model||approval.size!==request.size||
      images.length!==approval.imageCount||images.length!==digests.length||
      images.some((im,i)=>createHash('sha256').update(Buffer.from(im.split(',')[1]||'','base64')).digest('hex')!==digests[i])||
      JSON.stringify(approval.confirmedInputs)!==JSON.stringify(digests)||
      !(Math.abs(Date.now()-Date.parse(approval.verifiedAt))<=900000))throw Error('POLICY');
    const {maxFen,model,size,verifiedAt,evidenceKind,endpoint,source}=approval;
    if(!repo.insertGenerationRequest({requestId,projectId:request.projectId,providerId:'longxiabot',modelId:model,kind:'IMAGE_GENERATION',
      prompt:request.prompt,paramsJson:JSON.stringify({operation:'edit',shotId:request.shotId,skuId:request.skuId,referenceSha256:digests,
      quote:{maxFen,model,size,verifiedAt,evidenceKind,endpoint,source}}),estimatedCost:maxFen/100,actualCost:null,providerTaskId:null,
      state:'SUBMISSION_UNKNOWN',error:'待核实编辑请求',createdAt:now,updatedAt:now}))throw Error('REVISION');
    deps.db.raw.exec('COMMIT');
  }catch(err){deps.db.raw.exec('ROLLBACK');throw err}
  const row=repo.getGenerationRequest(requestId)!;
  try{
    const result=await editReferenceImage({endpoint:approval.endpoint.endsWith('/images/generations')?'/images/generations':'/images/edits',model:request.model,prompt:request.prompt,size:request.size,images},deps.transport);
    check();
    const hash=save(result.png);
    repo.saveGenerationRequest({...row,state:'SETTLEMENT_PENDING',providerTaskId:result.taskId,updatedAt:deps.db.now(),error:null,
      paramsJson:JSON.stringify({...JSON.parse(row.paramsJson),hash,upstreamRequest:result.upstreamRequest})});
    return {requestId,taskId:result.taskId,hash};
  }catch(err){
    if(err instanceof ProviderRejectedError)repo.saveGenerationRequest({...row,state:'REJECTED_REQUEST',error:err.message,updatedAt:deps.db.now()});
    throw err;
  }
}

