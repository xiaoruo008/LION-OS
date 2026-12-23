import { createHash } from 'node:crypto';
import type { CommercialBudgetView } from '../../../packages/core/src/ipc/contract.ts';
import type { WorksRepo } from './works-repo.ts';

const KIND = 'COMMERCIAL_BUDGET_AUTHORIZATION';
const requestId = (projectId: string) => 'budget_' + createHash('sha256').update(projectId).digest('hex');
const moyuConsentId = (projectId: string) => requestId(projectId) + '_moyu_photos';

export function hasDogRampNoCapAuthorization(...args:unknown[]){return false}
export function moyuProductPhotosAuthorized(repo: WorksRepo, projectId: string) {
  return repo.getGenerationRequest(moyuConsentId(projectId))?.state === 'APPROVED';
}

export function budgetAmountFen(token: unknown) {
  if (typeof token !== 'string' || !/^\d{1,7}(?:\.\d{1,2})?$/.test(token)) throw new Error('请输入有效的人民币预算，最多两位小数。');
  const [yuan, decimal = ''] = token.split('.');
  const fen = Number(yuan) * 100 + Number(decimal.padEnd(2, '0'));
  if (fen < 1) throw new Error('预算必须大于零。');
  return fen;
}

export interface Grant {
  amountFen: number;
  userId: string;
  cloudProductPhotosAuthorized: boolean;
  originalWithoutExactReferenceAuthorized: boolean;
  source?: 'IN_APP_CONFIRMATION' | 'CEO_EXTERNAL_CONVERSATION';
  evidence?: string;
  readonly earlierTasks?: readonly {requestId:string;providerTaskId:string;providerId:string;modelId:string}[];
}

export function isCommercialWorkbenchProject(repo: WorksRepo, projectId: string) {
  return repo.getGenerationRequest(requestId(projectId))?.kind === KIND ||
    repo.listGenerationRequests(projectId).some(row => row.kind === 'HERMES_DISPATCH' && Object.hasOwn(JSON.parse(row.paramsJson),'preproduction'));
}

export function commercialBudget(repo: WorksRepo, projectId: string): CommercialBudgetView {
  const auth = repo.getGenerationRequest(requestId(projectId));
  const grant = auth?.state === 'APPROVED' ? JSON.parse(auth.paramsJson) as Grant : null;
  let spent = 0, reserved = 0, pending = 0, unbounded = false;
  // A later cumulative mandate preserves the signed historical grant, but earlier jobs now count.
  const supplement=repo.getGenerationRequest(requestId(projectId)+'_cumulative');
  const cumulative=supplement?.state==='APPROVED'&&supplement.projectId===projectId&&
    supplement.kind==='COMMERCIAL_CUMULATIVE_AUTHORIZATION'&&grant?.amountFen===JSON.parse(supplement.paramsJson).limitFen;
  const raise=repo.getGenerationRequest(requestId(projectId)+'_increase');
  if(cumulative && grant && raise?.state==='APPROVED' && raise.projectId===projectId &&
     raise.kind==='COMMERCIAL_CUMULATIVE_INCREASE' && raise.providerId==='lion'){
    const x=JSON.parse(raise.paramsJson);
    if(x.source==='CEO_EXTERNAL_CONVERSATION' && x.grantParent===supplement.requestId &&
       x.scope==='CUMULATIVE_INCLUDING_PRIOR' && x.previousFen===grant.amountFen &&
       x.limitFen>grant.amountFen && Number.isSafeInteger(x.limitFen) && /^[a-f0-9]{64}$/.test(x.evidence))
      grant.amountFen=x.limitFen;
  }
  const prior=!cumulative&&grant?.source==='CEO_EXTERNAL_CONVERSATION' && grant.earlierTasks?.length && /^sha256:[0-9a-f]{64}$/.test(grant.evidence??'')
    ? new Map(grant.earlierTasks.map(row=>[row.requestId,row])) : null;
  let earlierPending=0,matchedPrior=0;
  const fen = (value:number) => Math.ceil(Number((value * 100).toFixed(8)));
  for (const row of repo.listGenerationRequests(projectId)) {
    const inference = row.kind === 'HERMES_CLOUD_INFERENCE';
    const paidImage = row.kind === 'IMAGE_GENERATION' && row.providerId === 'longxiabot';
    if (!inference && !paidImage && !['VIDEO_SHOT_GENERATION','VIDEO_REFERENCE_GENERATION'].includes(row.kind)) continue;
    const params = JSON.parse(row.paramsJson || '{}');
    const settled = row.actualCost !== null && row.actualCost >= 0 &&
      (row.actualCost > 0 || params.providerSettlement?.settled === true) &&
      !row.error?.includes('SETTLEMENT_ENDPOINT_UNREADABLE');
    const old=prior?.get(row.requestId);
    if(old && old.providerTaskId===row.providerTaskId && old.modelId===row.modelId && old.providerId===row.providerId &&
       row.kind==='VIDEO_SHOT_GENERATION' && auth && row.createdAt<auth.createdAt){
      matchedPrior++;
      if(!settled)earlierPending++;
      continue;
    }
    if (settled) {
      spent += fen(row.actualCost!);
      if (row.estimatedCost !== null && row.actualCost! > row.estimatedCost) unbounded = true;
      continue;
    }
    if (!row.providerTaskId && ['REJECTED_REQUEST','CANCELED','BLOCKED'].includes(row.state)) continue;
    if (!inference && !row.providerTaskId && !['SUBMISSION_UNKNOWN','SUBMITTED','RESERVED','RUNNING','SETTLEMENT_PENDING'].includes(row.state)) continue;
    pending++;
    const q = params.quote;
    const verified = inference
      ? params.priceSource === 'https://www.moyu.cn/v1/pricing' && params.inputCnyPerMillion > 0 && params.outputCnyPerMillion > 0
      : q?.evidenceKind === 'PROVIDER_CONFIRMED' && q.model === row.modelId &&
        Number.isSafeInteger(q.maxFen) && q.maxFen > 0 && q.maxFen === fen(row.estimatedCost ?? 0);
    if (!verified || !row.estimatedCost || row.estimatedCost < 0) unbounded = true;
    if (row.estimatedCost && row.estimatedCost > 0) reserved += fen(row.estimatedCost);
  }
  return {
    ...(prior ? {earlierPending,independentRound:true} : {}),
    authorizedCny: grant ? grant.amountFen / 100 : null,
    reservedCny: reserved / 100,
    pendingCount: pending, unbounded:unbounded||!!(prior&&matchedPrior!==prior.size),
    spentCny: pending ? null : spent / 100,
    remainingCny: grant && !unbounded && (!prior||matchedPrior===prior.size) ? Math.max(0, grant.amountFen - spent - reserved) / 100 : null,
    approvedAt: auth?.updatedAt ?? null,
    cloudProductPhotosAuthorized: grant?.cloudProductPhotosAuthorized ?? false,
    originalWithoutExactReferenceAuthorized: grant?.originalWithoutExactReferenceAuthorized ?? false,
    unsettled: pending > 0 || unbounded || !!(prior&&matchedPrior!==prior.size),
  };
}

/** Internal import of a documented new allocation. Existing requests are never edited or re-submitted. */
export function openApprovedBudgetRound(repo:WorksRepo,projectId:string,grant:Grant,now:string) {
  const truth=repo.getProductTruth(projectId);
  if(!truth || !grant.userId || grant.source!=='CEO_EXTERNAL_CONVERSATION' || !/^sha256:[a-f0-9]{64}$/.test(grant.evidence??'') ||
     !Number.isSafeInteger(grant.amountFen)||grant.amountFen<1 || !grant.earlierTasks?.length || grant.cloudProductPhotosAuthorized ||
     grant.originalWithoutExactReferenceAuthorized)throw Error('授权范围不匹配。');
  const old=repo.getGenerationRequest(requestId(projectId));
  if(old){
    if(old.kind===KIND&&old.projectId===projectId&&old.state==='APPROVED'&&old.paramsJson===JSON.stringify(grant)) return commercialBudget(repo,projectId);
    throw Error('当前订单已存在其他授权。');
  }
  const rows=repo.listGenerationRequests(projectId).filter(row=>row.kind==='VIDEO_SHOT_GENERATION');
  if(rows.length!==grant.earlierTasks.length || new Set(grant.earlierTasks.map(item=>item.requestId)).size!==rows.length ||
      rows.some(row=>row.projectId!==projectId || !row.providerTaskId || !(row.createdAt<now) || row.state!=='NEEDS_REVIEW' ||
        !grant.earlierTasks!.some(item=>item.requestId===row.requestId&&item.providerTaskId===row.providerTaskId&&
          item.providerId===row.providerId&&item.modelId===row.modelId)))throw Error('历史任务记录不完整。');
  if(!repo.insertGenerationRequest({requestId:requestId(projectId),projectId,providerId:'lion',modelId:'commercial-video',kind:KIND,
    paramsJson:JSON.stringify(grant),prompt:'',state:'APPROVED',error:null,estimatedCost:null,actualCost:null,providerTaskId:null,createdAt:now,updatedAt:now}))
    throw Error('当前订单的授权已被更新。');
  return commercialBudget(repo,projectId);
}

export function saveCommercialBudget(repo: WorksRepo, projectId: string, grant: Grant, now: string) {
  if(grant.earlierTasks || commercialBudget(repo,projectId).independentRound)throw Error('独立预算须按原授权使用。');
  const before = commercialBudget(repo, projectId);
  if (before.unsettled || before.spentCny === null) throw new Error('有任务的费用待结算，预算暂不能更改。');
  if (grant.amountFen < Math.round((before.spentCny ?? 0) * 100)) throw new Error('预算不可低于订单已有的实际费用。');
  const id = requestId(projectId);
  const old = repo.getGenerationRequest(id);
  repo.saveGenerationRequest({
    requestId:id, projectId, providerId:'lion', modelId:'commercial-video', kind:KIND, prompt:'',
    paramsJson:JSON.stringify(grant), state:'APPROVED', error:null, estimatedCost:null, actualCost:null,
    providerTaskId:null, createdAt:old?.createdAt ?? now, updatedAt:now,
  });
  return commercialBudget(repo, projectId);
}

/** Called by the ADMIN-only IPC handler after project scope is verified. */
export function importExternalCommercialAuthorization(
  repo: WorksRepo, projectId: string, userId: string, raw: string, now: string,
) {
  const grant = JSON.parse(raw) as Record<string, unknown>;
  if (grant.scope === 'MOYU_PRODUCT_PHOTOS') {
    if (grant.projectId !== projectId || grant.source !== 'CEO_EXTERNAL_CONVERSATION' ||
        typeof grant.evidence !== 'string' || !grant.evidence.startsWith('LOOP09.2:') ||
        !commercialBudget(repo, projectId).approvedAt) {
      throw new Error('魔芋素材授权的订单、范围或来源无效。');
    }
    const id = moyuConsentId(projectId);
    const prior = repo.getGenerationRequest(id);
    repo.saveGenerationRequest({
      requestId:id, projectId, providerId:'moyu', modelId:'seedance', kind:'COMMERCIAL_PROVIDER_DATA_AUTHORIZATION',
      prompt:'', paramsJson:JSON.stringify({ scope:grant.scope, source:grant.source, evidence:grant.evidence, userId }),
      state:'APPROVED', error:null, estimatedCost:null, actualCost:null,
      providerTaskId:null, createdAt:prior?.createdAt ?? now, updatedAt:now,
    });
    return commercialBudget(repo, projectId);
  }
  throw Error('Private grants unavailable');
}


/**
 * 上调预算上限（只升不降）。用于外部追加授权：下调仍必须先把未结清的费用结清，
 * 上调只放宽上限、不改变已花与已占，因此允许在存在待核对费用时执行，但必须有授权凭证。
 */
export function raiseCommercialBudget(
  repo: WorksRepo, projectId: string,
  grant: { amountFen: number; userId: string; evidence: string }, now: string,
) {
  const before = commercialBudget(repo, projectId);
  if(before.independentRound)throw Error('不能上调本次独立授权。');
  if (!before.approvedAt) throw new Error('订单尚无预算授权，不能直接上调。');
  if (!Number.isSafeInteger(grant.amountFen) || grant.amountFen <= Math.round((before.authorizedCny ?? 0) * 100))
    throw new Error('上调接口不能下调或持平预算。');
  if (typeof grant.evidence !== 'string' || !grant.evidence.startsWith('COO_HANDOVER_03:'))
    throw new Error('缺少外部追加授权凭证。');
  const id = requestId(projectId);
  const old = repo.getGenerationRequest(id);
  repo.saveGenerationRequest({
    requestId:id, projectId, providerId:'lion', modelId:'commercial-video', kind:KIND, prompt:'',
    paramsJson:JSON.stringify({
      amountFen:grant.amountFen, userId:grant.userId,
      cloudProductPhotosAuthorized:before.cloudProductPhotosAuthorized,
      originalWithoutExactReferenceAuthorized:before.originalWithoutExactReferenceAuthorized,
      source:'CEO_EXTERNAL_CONVERSATION', evidence:grant.evidence,
    }),
    state:'APPROVED', error:null, estimatedCost:null, actualCost:null,
    providerTaskId:null, createdAt:old?.createdAt ?? now, updatedAt:now,
  });
  return commercialBudget(repo, projectId);
}

/** Undo an estimate posted as a settlement. Preserve the original row values and evidence. */
export function reverseEstimatedSettlement(repo: WorksRepo, projectId: string, taskId: string, expectedCny: number, evidenceDigest: string) {
  if (!/^[a-f0-9]{64}$/.test(evidenceDigest) || !(expectedCny > 0)) throw Error('缺少原始更正凭证。');
  const rows = repo.listGenerationRequests(projectId).filter(r=>r.providerTaskId===taskId && r.kind==='VIDEO_SHOT_GENERATION');
  if (rows.length !== 1) throw Error('无法唯一定位待对账任务。');
  const row = rows[0]!, params = JSON.parse(row.paramsJson);
  if (params.correction?.evidenceDigest === evidenceDigest) return;
  if (row.actualCost !== expectedCny || row.estimatedCost !== expectedCny || params.providerSettlement || params.correction)
    throw Error('费用已变动或已结算，停止更正。');
  params.correction = {evidenceDigest,at:repo.db.now(),reason:'ESTIMATE_NOT_SETTLEMENT',
    before:{actualCost:row.actualCost,updatedAt:row.updatedAt,state:row.state,error:row.error}};
  repo.saveGenerationRequest({...row,paramsJson:JSON.stringify(params),actualCost:null,updatedAt:repo.db.now()});
}
