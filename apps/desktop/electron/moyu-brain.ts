import crypto from 'node:crypto';
import fs from 'node:fs';
import { readVaultSecret } from './secrets.ts';
import { commercialBudget } from './commercial-budget.ts';
import type { WorksDb } from './works-db.ts';
import type { WorksRepo } from './works-repo.ts';

/** Retain a conservative charge ceiling; this is not a provider settlement. */
export function cloudReservationForReceipts(receipts:readonly Record<string,unknown>[], originalCny:number, inputRate:number, outputRate:number):number {
  const starts=receipts.filter(r=>r.state==='SUBMISSION_UNKNOWN');
  if(!starts.length || starts.length>12 || new Set(starts.map(r=>r.call)).size!==starts.length) return originalCny;
  let total=0;
  for(const start of starts) {
    const completed=receipts.filter(r=>r.call===start.call&&r.state==='USAGE_RECORDED');
    if(completed.length!==1 || !completed[0]?.usage || typeof completed[0].usage!=='object') return originalCny;
    const usage=completed[0].usage as Record<string,unknown>;
    const input=usage.prompt_tokens, output=usage.completion_tokens;
    if(typeof input!=='number'||typeof output!=='number'||!Number.isSafeInteger(input)||!Number.isSafeInteger(output)||
       input<0||input>256*1024*4+4096||output<0||output>8192) return originalCny;
    total+=(input*inputRate+output*outputRate)/1_000_000;
  }
  return Math.min(originalCny,Math.max(0.01,Math.ceil(total*100)/100));
}

/** Product-owned read-only check. Never pass the bearer, raw response or endpoint parameters to the renderer. */
export async function checkMoyuBrain() {
  const empty={catalog:null as number|null,pricing:null as number|null,model:null as string|null,visible:false,rates:null as {input:number;output:number}|null};
  try{
    const model=readVaultSecret('DEEPSEEK_MODEL');
    const base=readVaultSecret('DEEPSEEK_BASE_URL');
    if(!base || !model)return {...empty,status:'UNCONFIGURED'};
    if(base!=='https://www.moyu.cn'||!/^DeepSeek[-.a-z0-9]{1,60}$/i.test(model))return {...empty,status:'BINDING_MISMATCH'};
    const token=readVaultSecret('DEEPSEEK_API_KEY');
    if(!token)return {...empty,status:'UNCONFIGURED'};
    const request=(endpoint:string)=>fetch(base+endpoint,{headers:{Authorization:'Bearer '+token,Accept:'application/json'},redirect:'error',signal:AbortSignal.timeout(12000)});
    const [models,prices]=await Promise.all([request('/v1/models'),request('/v1/pricing')]);
    const listed=models.ok?await models.json() as {data?:{id?:unknown}[]}:null;
    const table=prices.ok?await prices.json() as {data?:{model_name?:unknown;peak_pricing?:Record<string,unknown>}[]}:null;
    const visible=Array.isArray(listed?.data)&&listed.data.some(x=>x.id===model);
    const r=Array.isArray(table?.data)?table.data.find(x=>x.model_name===model)?.peak_pricing:null;
    const input=r?.input_price_peak,output=r?.output_price_peak;
    const rates=typeof input==='number'&&input>0&&input<=10&&typeof output==='number'&&output>0&&output<=50?{input,output}:null;
    return {model,visible,rates,catalog:models.status,pricing:prices.status,status:!visible?'NOT_LISTED':!rates?'NO_RATES':'CATALOG_ONLY'};
  }catch{return {...empty,status:'UNAVAILABLE'}}
}

/** A bounded reservation protects the order even if a model response is lost. */
export async function reserveMoyuBrain(db:WorksDb, repo:WorksRepo, projectId:string, options: { taskId?:string; maxCalls?:4|12 } = {}) {
  const initialBudget = commercialBudget(repo, projectId);
  if(process.env.LION_EXPLICIT_OFFLINE==='1')throw Error('离线工作区不能调用云端推理。');
  if (!initialBudget.approvedAt || initialBudget.remainingCny === null) {
    throw new Error('订单须先授权预算并核清已有视频费用，才能调用魔芋 DeepSeek。');
  }
  const token=readVaultSecret('DEEPSEEK_API_KEY');
  const model=readVaultSecret('DEEPSEEK_MODEL');
  const base=readVaultSecret('DEEPSEEK_BASE_URL');
  if (!token || !model || base !== 'https://www.moyu.cn') throw new Error('请先在服务中心配置并测试魔芋云端模型。');
  const headers={Authorization:'Bearer '+token,Accept:'application/json'};
  const [modelsReply,priceReply]=await Promise.all([
    fetch(base+'/v1/models',{headers,redirect:'manual',signal:AbortSignal.timeout(15000)}),
    fetch(base+'/v1/pricing',{headers,redirect:'manual',signal:AbortSignal.timeout(15000)}),
  ]);
  if (!modelsReply.ok || !priceReply.ok) throw new Error('魔芋模型或实时计费信息不可用，未发起付费推理。');
  const models=await modelsReply.json() as {data?:Array<{id?:unknown}>};
  const pricing=await priceReply.json() as {data?:Array<{model_name?:unknown;peak_pricing?:Record<string,unknown>}>};
  if (!models.data?.some(value=>value.id===model)) throw new Error('当前账户未返回所选模型，未发起推理。');
  const row=pricing.data?.find(value=>value.model_name===model), rates=row?.peak_pricing;
  const input=rates?.input_price_peak, output=rates?.output_price_peak;
  if(typeof input!=='number'||typeof output!=='number'||!Number.isFinite(input)||!Number.isFinite(output)||input<=0||output<=0||input>10||output>50)
    throw new Error('当前模型的计费上界无法核实，未发起付费推理。');
  // Each call allows at most 256 KiB of request JSON, conservatively charged
  // as four tokens per byte, plus 8192 output tokens. There are at most 12 calls.
  const maxCalls = options.maxCalls ?? 12;
  const maxCny=maxCalls*((256*1024*4+4096)*input+8192*output)/1_000_000;
  const reserveFen=Math.ceil(maxCny*100)+100;
  const id='hermes_cloud_'+crypto.randomUUID(), now=db.now();
  db.raw.exec('BEGIN IMMEDIATE');
  try {
    const budget=commercialBudget(repo,projectId);
    if(!budget.approvedAt||budget.remainingCny===null||Math.round(budget.remainingCny*100)<reserveFen)
      throw new Error('订单预算不足或已有费用待核对，未发起云端推理。');
    if (options.taskId && repo.listGenerationRequests(projectId).some(row => row.kind==='HERMES_CLOUD_INFERENCE' &&
        row.state==='RESERVED' && JSON.parse(row.paramsJson).taskId===options.taskId)) {
      throw new Error('同一任务已预留云端费用，请查看原任务。');
    }
    if(!repo.insertGenerationRequest({requestId:id,projectId,providerId:'moyu',modelId:model,kind:'HERMES_CLOUD_INFERENCE',
      prompt:'',paramsJson:JSON.stringify({priceSource:base+'/v1/pricing',quotedAt:now,inputCnyPerMillion:input,outputCnyPerMillion:output,
        taskId:options.taskId ?? null,maxCalls,maxRequestBytes:262144,maxOutputTokens:8192}),state:'RESERVED',error:'实际费用待服务商结算核对。',
      estimatedCost:reserveFen/100,actualCost:null,providerTaskId:null,createdAt:now,updatedAt:now})) throw new Error('云端费用预留失败。');
    db.raw.exec('COMMIT');
  } catch(error) {db.raw.exec('ROLLBACK');throw error;}
  return {token,model,reservationId:id,reservedCny:reserveFen/100,inputRate:input,outputRate:output,maxCalls};
}

export function closeMoyuBrainReservation(db:WorksDb, repo:WorksRepo, cloud: Awaited<ReturnType<typeof reserveMoyuBrain>>, logPath:string) {
  const row=repo.getGenerationRequest(cloud.reservationId);
  if(row?.state!=='RESERVED') return;
  let calls:number|null=null,receipts:Record<string,unknown>[]=[];
  try {
    receipts=fs.readFileSync(logPath,'utf8').split(/\r?\n/).flatMap(line=>{
      try { const receipt=JSON.parse(line); return receipt.reservationId===cloud.reservationId?[receipt]:[]; } catch { return []; }
    });
    calls=receipts.filter(receipt=>receipt.state==='SUBMISSION_UNKNOWN').length;
  } catch(error) { if ((error as NodeJS.ErrnoException).code==='ENOENT') calls=0; }
  repo.saveGenerationRequest({...row,state:calls===0?'CANCELED':'SETTLEMENT_PENDING',
    estimatedCost:calls===0?0:cloudReservationForReceipts(receipts,cloud.reservedCny,cloud.inputRate,cloud.outputRate),
    error:calls===0?null:'实际云端费用待服务商账单核对，预算预留继续保留。',updatedAt:db.now()});
}
