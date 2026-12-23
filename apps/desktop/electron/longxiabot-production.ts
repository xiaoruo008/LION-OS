import {tmpdir} from 'node:os';
import path from 'node:path';
import {realpathSync,existsSync,readFileSync} from 'node:fs';
import {worksDbPath} from './paths.ts';
import {isNativeClient,videoAccountRevision} from './longxiabot-video.ts';
import {dispatchSubmission} from './model-router-service.ts';
import { createHash } from 'node:crypto';
import type { WorksDb } from './works-db.ts';
import { WorksRepo } from './works-repo.ts';
import { commercialBudget, hasDogRampNoCapAuthorization, moyuProductPhotosAuthorized } from './commercial-budget.ts';
import {
  ProviderRejectedError, SubmissionUnknownError, queryLongXiaVideo, recoverLongXiaVideo,
  submitLongXiaVideo, type LongXiaTransport, type LongXiaVideoInput, type LongXiaTask,
} from './longxiabot-video.ts';

export interface VerifiedVideoQuote {
  readonly model: string;
  readonly resolution: LongXiaVideoInput['resolution'];
  readonly duration: number;
  readonly maxFen: number;
  readonly verifiedAt: string;
  readonly source: string;
  readonly evidenceKind?: 'PROVIDER_CONFIRMED';
}

export interface NativeVideoRequest {
  readonly referenceAssetIds?: readonly string[];
  readonly projectId: string;
  readonly skuId: string;
  readonly shotId: string;
  readonly contractId: string;
  readonly imageAssetId: string;
  readonly input: LongXiaVideoInput;
}

export interface NativeVideoDeps {
  readonly db: WorksDb;
  readonly transport: LongXiaTransport;
  readonly moyu?: {
    readonly accountId: string;
    submit(input: LongXiaVideoInput, reservedFen: number): Promise<string>;
    query(taskId: string): Promise<LongXiaTask>;
    download(task: LongXiaTask, path: string): Promise<{ bytes: number; sha256: string }>;
  };
  readonly quote: (request: NativeVideoRequest) => Promise<VerifiedVideoQuote | null>;
  readonly verify: (request: NativeVideoRequest) => void;
  readonly resolveImage: (projectId: string, assetId: string) => string;
  readonly destination: (projectId: string, requestId: string) => string;
  readonly verifyMedia: (path: string) => Promise<{ width: number; height: number; durationMs: number }>;
  readonly verifyProduct: (projectId: string, skuId: string, path: string, durationMs: number) => Promise<{status:string}>;
  readonly download?: typeof recoverLongXiaVideo;
  readonly now?: () => string;
}

export function requireIsolation(deps:Pick<NativeVideoDeps,'db'|'transport'|'download'>) {
  if (isNativeClient(deps.transport) && !deps.download) return;
  const filename=deps.db.dbPath;
  if(filename===':memory:') return;
  const location=realpathSync(filename);
  const relative=path.relative(realpathSync(tmpdir()),location);
  if(!relative || relative.startsWith('..') || path.isAbsolute(relative) ||
     location.toLowerCase()===path.resolve(worksDbPath()).toLowerCase() ||
     /[\\/]customer-data[\\/]/i.test(location)) throw Error('模拟传输仅允许使用隔离临时数据库。');
}

/**
 * 订单级有限尝试上限（默认每镜 2 次）。
 * MASTER LOOP 24 FINAL (2026-12-15)：仅当数据库里存在一条针对「该订单 + 该 shot」的
 * 明确 CEO 追加尝试授权记录（kind=CEO_ATTEMPT_AUTHORIZATION / state=HUMAN_APPROVED，
 * 且授权字段逐项匹配）时，才把该镜的允许次数放宽 1 次。没有任何其它放宽途径。
 */
export function shotAttemptAllowance(repo: WorksRepo, projectId: string, shotId: string): number {
  // 每次经 CEO 明确授权的追加记录只 +1；多条授权逐条计（MASTER_LOOP_24_FINAL / MASTER_LOOP_25_FINAL）。
  const allowed = new Set(['MASTER_LOOP_24_FINAL', 'MASTER_LOOP_25_FINAL']);
  let extra = 0;
  for (const row of repo.listGenerationRequests(projectId)) {
    if (row.kind !== 'CEO_ATTEMPT_AUTHORIZATION' || row.state !== 'HUMAN_APPROVED') continue;
    try {
      const a = JSON.parse(row.paramsJson) as Record<string, unknown>;
      if (a.projectId === projectId && a.shotId === shotId && a.source === 'CEO_EXTERNAL_CONVERSATION' &&
          typeof a.authorization === 'string' && allowed.has(a.authorization) && a.additionalAttempts === 1) extra += 1;
    } catch { /* ignore malformed */ }
  }
  return 2 + extra;
}

/** Reserve in the existing Works database before crossing the paid network boundary. */
// A team administrator can approve one immutable, ordered set of inputs. Never
// accept consent, a pre-resolved URI or an arbitrary fee override from IPC.
export function shotScope(repo:WorksRepo, r:NativeVideoRequest) {
  const images=[r.imageAssetId,...(r.referenceAssetIds??[])].map(id=>{
    const a=repo.getAsset(id);
    if(!a||a.kind!=='image'||a.skuId!==r.skuId||a.projectId!==r.projectId||
       !['PRODUCT_REFERENCE','MOTION_GUIDE'].includes(a.role??''))throw Error('参考图与商品不符。');
    return [id,a.digest];
  });
  const {image,references,...input}=r.input;
  if(image||references) throw Error('图片必须来自已登记资产。');
  return createHash('sha256').update(JSON.stringify([r.projectId,r.skuId,r.contractId,r.shotId,images,input])).digest('hex');
}
function approvedShot(repo:WorksRepo,r:NativeVideoRequest,deps:NativeVideoDeps){
  if(deps.moyu||!r.referenceAssetIds?.length||!isNativeClient(deps.transport))return false;
  const scope=shotScope(repo,r);
  const auth=repo.getGenerationRequest('consent_'+scope);
  if(!auth||auth.projectId!==r.projectId||auth.kind!=='OPERATOR_APPROVED_SINGLE_SHOT'||
    auth.state!=='APPROVED'||auth.providerId!=='longxiabot'||auth.modelId!==r.input.model)return false;
  const terms=JSON.parse(auth.paramsJson);
  return terms.scope===scope && terms.source==='CEO_EXTERNAL_CONVERSATION' && terms.cloudImages===true &&
    terms.actualCostOnly===true && terms.maxSubmissions===1 && terms.autorecharge===false &&
    Date.parse(terms.expiry)>Date.now() && !repo.listGenerationRequests(r.projectId).some(item=>
      item.kind==='VIDEO_SHOT_GENERATION'&&JSON.parse(item.paramsJson).authorization===scope);
}
export async function submitNativeVideo(request: NativeVideoRequest, deps: NativeVideoDeps) {
  const repo = new WorksRepo(deps.db);
  requireIsolation(deps);
  const resolution=request.input.resolution.toUpperCase() as LongXiaVideoInput['resolution'];
  if(!['480P','720P','1080P'].includes(resolution)) throw Error('无效分辨率。');
  request={...request,input:{...request.input,resolution}};
  const budget = commercialBudget(repo, request.projectId);
  const providerId = deps.moyu ? 'moyu' : 'longxiabot';
  const imageAuthorized = deps.moyu ? moyuProductPhotosAuthorized(repo, request.projectId) : budget.cloudProductPhotosAuthorized;
  const tenant=repo.getProject(request.projectId)?.workspaceId??request.projectId;
  const revision=deps.moyu?.accountId??(isNativeClient(deps.transport)?videoAccountRevision():'isolated');
  if(!revision)throw Error('未配置原授权通道，无法提交。');
  const intent=createHash('sha256').update(JSON.stringify([tenant,request.projectId,request.skuId,request.shotId,
    request.contractId,request.imageAssetId,request.referenceAssetIds??[],request.input.prompt,
    request.input.mode,request.input.duration,resolution,request.input.aspectRatio,'video'])).digest('hex');
  if(request.input.references)throw Error('请通过资产编号绑定参考图。');
  if(request.referenceAssetIds && (!Array.isArray(request.referenceAssetIds)||request.referenceAssetIds.length>8||deps.moyu||request.input.mode!=='reference2video'))throw Error('请核对多图模式和图片数量。');
  const scope=request.referenceAssetIds?.length?shotScope(repo,request):null;
  const fingerprint = createHash('sha256').update(JSON.stringify([
    ...(deps.moyu ? ['moyu'] : []), request.projectId, request.skuId, request.shotId,
    ...(deps.moyu ? [] : [request.contractId]), request.imageAssetId,
    request.input.model, request.input.prompt, request.input.duration, request.input.resolution, request.input.aspectRatio,
    ...(scope?[scope]:[]),
  ])).digest('hex');
  const id = 'native_' + fingerprint;
  const prior = repo.getGenerationRequest(id);
  if (prior) return { requestId:id, taskId:prior.providerTaskId, state:prior.state, reused:true };
  if(process.env.LION_EXPLICIT_OFFLINE==='1') throw Error('离线审阅期间不提交付费任务。');
  const exact=approvedShot(repo,request,deps);
  if(scope&&!exact)throw Error('多张参考图需要与该次授权逐项匹配。');
  if (!exact && (!budget.approvedAt || !imageAuthorized || !budget.originalWithoutExactReferenceAuthorized)) {
    throw new Error('订单尚未记录完整生产授权。');
  }
  deps.verify(request);
  const quote = await deps.quote(request);
  // A prior creative consent cannot waive financial admission.
  const noCap=false;
  if (!noCap && (!quote || quote.model !== request.input.model || quote.resolution.toUpperCase() !== request.input.resolution ||
      (isNativeClient(deps.transport) && quote.evidenceKind!=='PROVIDER_CONFIRMED') ||
      quote.duration !== request.input.duration || !Number.isSafeInteger(quote.maxFen) || quote.maxFen < 1 ||
      !quote.source || !Number.isFinite(Date.parse(quote.verifiedAt)) ||
      Date.now() - Date.parse(quote.verifiedAt) > 15 * 60_000 || Date.parse(quote.verifiedAt) > Date.now() + 60_000)) {
    throw new Error('当前账户没有可核实的单次最高费用，已暂停付费提交。');
  }
  const image = deps.resolveImage(request.projectId, request.imageAssetId);
  const references=request.referenceAssetIds?.map(ref=>deps.resolveImage(request.projectId,ref));
  if(scope){
    const ordered=[image,...(references??[])];
    const ids=[request.imageAssetId,...(request.referenceAssetIds??[])];
    for(const [i,uri] of ordered.entries()){
      const expected=repo.getAsset(ids[i]!)?.digest.replace(/^sha256-/,'');
      if(!/^data:image\/(jpeg|png|webp);base64,/.test(uri)||
        createHash('sha256').update(Buffer.from(uri.slice(uri.indexOf(',')+1),'base64')).digest('hex')!==expected)
        throw Error('参考图内容与授权时不一致。');
    }
  }
  const now = deps.now?.() ?? new Date().toISOString();
  deps.db.raw.exec('BEGIN IMMEDIATE');
  try {
    const existing = repo.getGenerationRequest(id);
    if (existing) {
      deps.db.raw.exec('COMMIT');
      return { requestId:id, taskId:existing.providerTaskId, state:existing.state, reused:true };
    }
    const twin=repo.listGenerationRequests(request.projectId).find(row=>{
      if(row.kind==='VIDEO_SHOT_GENERATION'&&(row.providerTaskId||row.state!=='REJECTED_REQUEST')&&JSON.parse(row.paramsJson).intent===intent)return true;
      if(row.kind!=='VIDEO_SHOT_GENERATION'||row.providerId!==providerId||row.modelId!==request.input.model||
         row.prompt!==request.input.prompt||row.state==='REJECTED_REQUEST')return false;
      const input=JSON.parse(row.paramsJson);
      return input.skuId===request.skuId && input.shotId===request.shotId && input.imageAssetId===request.imageAssetId &&
        (input.quote?.duration ?? input.duration)===request.input.duration && (input.quote?.resolution ?? input.resolution)?.toUpperCase()===resolution &&
        (!input.aspectRatio || input.aspectRatio===request.input.aspectRatio);
    });
    if(twin){
      deps.db.raw.exec('COMMIT');
      return {requestId:twin.requestId,taskId:twin.providerTaskId,state:twin.state,reused:true};
    }
    const current = commercialBudget(repo, request.projectId);
    const activeExact=exact&&approvedShot(repo,request,deps)&&shotScope(repo,request)===scope;
    if(scope&&!activeExact)throw Error('本镜的授权已失效，未提交。');
    if (!activeExact && (!current.approvedAt || !current.originalWithoutExactReferenceAuthorized ||
        !(deps.moyu ? moyuProductPhotosAuthorized(repo, request.projectId) : current.cloudProductPhotosAuthorized))) {
      throw new Error('订单的生产授权已变更。');
    }
    const activeNoCap=false;
    if (!activeNoCap && (!quote || current.remainingCny === null || quote.maxFen > Math.round(current.remainingCny * 100))) {
      throw new Error('订单余额不足或已有任务待结算。');
    }
    const previousShot = repo.listGenerationRequests(request.projectId).some(row => row.kind === 'VIDEO_SHOT_GENERATION' && row.providerTaskId);
    if (!activeNoCap && !previousShot && quote && quote.maxFen > 2000) throw new Error('首个动态商品镜头的最高费用必须在 20 元以内。');
    if(activeNoCap) {
      const recent=repo.listGenerationRequests(request.projectId).filter(row=>{
        if(row.kind!=='VIDEO_SHOT_GENERATION')return false;
        try {return JSON.parse(row.paramsJson).ceoNoCap===true;} catch {return false;}
      });
      if(recent.some(row=>['SUBMISSION_UNKNOWN','SUBMITTED','RUNNING','DOWNLOAD_FAILED'].includes(row.state)))
        throw Error('请先恢复已提交的视频任务，不能并行或重复提交。');
      const shotAttempts = recent.filter(row=>{try{return JSON.parse(row.paramsJson).shotId===request.shotId;}catch{return false;}}).length;
      if(recent.length>=12 || shotAttempts >= shotAttemptAllowance(repo,request.projectId,request.shotId))
        throw Error('本订单已达到有限尝试上限。');
    }
    repo.insertGenerationRequest({
      requestId:id, projectId:request.projectId, providerId, modelId:request.input.model,
      kind:'VIDEO_SHOT_GENERATION', prompt:request.input.prompt,
      paramsJson:JSON.stringify({ intent,credentialRevision:revision,authorization:activeExact?scope:undefined, referenceAssetIds:request.referenceAssetIds, mode:request.input.mode, aspectRatio:request.input.aspectRatio, shotId:request.shotId, skuId:request.skuId, contractId:request.contractId, imageAssetId:request.imageAssetId, fingerprint, quote:activeNoCap?null:quote, ceoNoCap:activeNoCap, duration:request.input.duration,resolution,providerAccount:deps.moyu?.accountId }),
      estimatedCost:activeNoCap?null:quote!.maxFen / 100, actualCost:null, providerTaskId:null, state:'SUBMISSION_UNKNOWN',
      error:'请求已保留，需查询服务商确认是否受理。', createdAt:now, updatedAt:now,
    });
    deps.db.raw.exec('COMMIT');
  } catch (error) {
    deps.db.raw.exec('ROLLBACK');
    throw error;
  }
  const row = repo.getGenerationRequest(id)!;
  try {
    const input = { ...request.input, image, ...(references ? { references } : {}) };
    const term=JSON.parse(row.paramsJson);
    const taskId = await dispatchSubmission({
      provider:providerId,model:request.input.model,tenant,project:request.projectId,scope:intent,
      quality:resolution,mode:input.mode??'image2video',credentialRevision:revision,authorized:true,
      maxFen:quote?.maxFen??null,
      send:()=>deps.moyu ? deps.moyu.submit(input, quote!.maxFen) : submitLongXiaVideo(input, deps.transport)
    },[],{ceilingFen:term.ceoNoCap?null:quote!.maxFen,actualCostOnly:term.ceoNoCap===true,
      bind:r=>{
        if(!deps.moyu&&isNativeClient(deps.transport)&&videoAccountRevision()!==r.credentialRevision)
          throw Error('授权版本已变化。请先核对原任务。');
      }});
    repo.saveGenerationRequest({ ...row, providerTaskId:taskId, state:'SUBMITTED', error:null, updatedAt:deps.now?.() ?? new Date().toISOString() });
    return { requestId:id, taskId, state:'SUBMITTED', reused:false };
  } catch (error) {
    const rejected = error instanceof ProviderRejectedError;
    repo.saveGenerationRequest({ ...row, state:rejected ? 'REJECTED_REQUEST' : 'SUBMISSION_UNKNOWN',
      error:rejected ? error.message : new SubmissionUnknownError().message, updatedAt:deps.now?.() ?? new Date().toISOString() });
    throw error;
  }
}

const polls = new Map<string, Promise<Record<string, unknown>>>();

/** Query and recover the same provider task, never create a second task. */
export async function pollNativeVideo(projectId: string, id: string, deps: NativeVideoDeps): Promise<Record<string, unknown>> {
  requireIsolation(deps);
  const key = JSON.stringify([deps.db.dbPath,projectId,id]);
  const existing = polls.get(key);
  if (existing) return await existing;
  const pending = pollNativeVideoOnce(projectId, id, deps);
  polls.set(key, pending);
  try { return await pending; }
  finally { if (polls.get(key) === pending) polls.delete(key); }
}

async function pollNativeVideoOnce(projectId: string, id: string, deps: NativeVideoDeps): Promise<Record<string, unknown>> {
  const repo = new WorksRepo(deps.db);
  const row = repo.getGenerationRequest(id);
  if (!row || row.projectId !== projectId || row.kind !== 'VIDEO_SHOT_GENERATION' ||
      !['moyu','longxiabot'].includes(row.providerId)) throw new Error('当前订单没有此视频任务。');
  if (!row.providerTaskId) return { requestId:id, state:row.state, taskId:null };
  const params = JSON.parse(row.paramsJson) as { credentialRevision?:string; assetId?: string; skuId?: string; identityStatus?: string; providerAccount?: string };
  const stored=params.assetId?repo.getAsset(params.assetId):null;
  let available=false;
  if(stored) {
    if(stored.projectId!==projectId || stored.relPath!==id+'.mp4') throw Error('恢复目标与原视频任务不一致。');
    const file=deps.destination(projectId,id);
    if(existsSync(file)) {
      if(createHash('sha256').update(readFileSync(file)).digest('hex')!==stored.digest.replace(/^sha256-/,'')) throw Error('原视频指纹异常，保留现场文件，请先核对备份。');
      available=true;
    }
  }
  if (available && params.assetId && (row.actualCost !== null || params.identityStatus === 'IDENTITY_VERIFIED') &&
      ['SUCCEEDED','PRODUCT_IDENTITY_FAIL','NEEDS_REVIEW'].includes(row.state)) return { requestId:id, state:row.state, taskId:row.providerTaskId, assetId:params.assetId };
  const moyu = row.providerId === 'moyu' ? deps.moyu : undefined;
  if (row.providerId === 'moyu' && (!moyu || moyu.accountId !== params.providerAccount)) {
    throw new Error('恢复该任务需要原魔芋视频账户。');
  }
  if(row.state==='REJECTED_REQUEST'||row.state==='FAILED')
    return { requestId:id, state:row.state, taskId:row.providerTaskId };
  if(!moyu&&isNativeClient(deps.transport)&&params.credentialRevision&&params.credentialRevision!==videoAccountRevision())
    throw Error('原视频任务绑定的授权版本不可用。请核对原单，未重新提交。');
  const task = moyu ? await moyu.query(row.providerTaskId) : await queryLongXiaVideo(row.providerTaskId, deps.transport);
  const latest=repo.getGenerationRequest(id);
  if(!latest||latest.providerTaskId!==row.providerTaskId||latest.updatedAt!==row.updatedAt||latest.state!==row.state)
    throw Error('原任务状态已变化，已忽略过期回执。');
  if(['SUCCEEDED','NEEDS_REVIEW','PRODUCT_IDENTITY_FAIL','DOWNLOAD_FAILED'].includes(row.state)&&task.status!=='SUCCEEDED')
    return {requestId:id,state:row.state,taskId:row.providerTaskId,...(available?{assetId:params.assetId}:{})};
  if(row.actualCost!==null&&task.actualCostCny!==null&&row.actualCost!==task.actualCostCny)
    throw Error('该任务的结算金额发生冲突，请核对原回执。');
  if (task.actualCostCny !== null) {
    const settlement = {settled:true,amount:task.actualCostCny,currency:'CNY',taskId:row.providerTaskId,observedAt:deps.db.now()};
    Object.assign(params,{providerSettlement:settlement});
    Object.assign(row,{paramsJson:JSON.stringify(params)});
  }
  const actualCost = task.actualCostCny ?? row.actualCost;
  const exceeded = typeof actualCost === 'number' && typeof row.estimatedCost === 'number' && actualCost > row.estimatedCost;
  const now = deps.now?.() ?? new Date().toISOString();
  if (exceeded) {
    repo.saveGenerationRequest({ ...row, state:'SETTLEMENT_PENDING', actualCost,
      error:'视频实际费用超过已核实上限，暂停新增付费任务并等待对账。', updatedAt:now });
    return { requestId:id, state:'SETTLEMENT_PENDING', taskId:row.providerTaskId };
  }
  if (task.status !== 'SUCCEEDED') {
    const state = task.status === 'FAILED' ? (actualCost !== null && actualCost > 0 ? 'FAILED' : 'SETTLEMENT_PENDING') : 'RUNNING';
    repo.saveGenerationRequest({ ...row, state, actualCost, error:state === 'FAILED' ? '服务商报告任务失败，费用已记录。' :
      state === 'SETTLEMENT_PENDING' ? '任务失败，等待服务商结算回执。' : null, updatedAt:now });
    return { requestId:id, state, taskId:row.providerTaskId };
  }
  if (params.assetId) {
    const asset = repo.getAsset(params.assetId);
    if (available && asset && asset.projectId === projectId) {
      // 费用回执与镜头可用性是两件事：该服务商（LongXiaBot）不提供计费端点，
      // 若把「费用已核实」当作进入 SUCCEEDED 的前置，镜头永远无法被定稿使用。
      // 这里只按商品一致性判定可用性，费用缺失显式记为 costStatus=UNVERIFIED。
      // 已下载但未定论的镜头，恢复时必须重新跑一次商品一致性，
      // 否则质检模型/参考图修好后仍会一直停在旧的 NEEDS_REVIEW。
      let identityStatus = params.identityStatus;
      if (identityStatus !== 'IDENTITY_VERIFIED' && identityStatus !== 'PRODUCT_IDENTITY_FAIL') {
        const existingPath = deps.destination(projectId, id);
        if (existsSync(existingPath)) {
          const media = await deps.verifyMedia(existingPath);
          identityStatus = (await deps.verifyProduct(projectId, params.skuId ?? '', existingPath, media.durationMs)).status;
        }
      }
      const state = identityStatus === 'IDENTITY_VERIFIED' ? 'SUCCEEDED' :
        identityStatus === 'PRODUCT_IDENTITY_FAIL' ? 'PRODUCT_IDENTITY_FAIL' : 'NEEDS_REVIEW';
      repo.saveGenerationRequest({ ...row, state, actualCost,
        error:state === 'SUCCEEDED' ? null : '商品一致性未通过，不能作为合格镜头。',
        paramsJson:JSON.stringify({ ...params, identityStatus,
          costStatus:actualCost === null ? 'UNVERIFIED_PROVIDER_HAS_NO_BILLING' : 'RECEIPTED' }), updatedAt:now });
      return { requestId:id, state, taskId:row.providerTaskId, assetId:params.assetId, identityStatus };
    }
  }
  const dest = deps.destination(projectId, id);
  let file: { bytes:number; sha256:string };
  try {
    file = moyu ? await moyu.download(task, dest) : await (deps.download ?? recoverLongXiaVideo)(task, dest, deps.transport);
  }
  catch {
    // 服务商临时链接会过期。同一任务第二次仍下载失败，视为产物已不可获取并结案，
    // 否则该任务永久停留在 DOWNLOAD_FAILED，正式生产入口只能反复轮询、无法开始新镜头。
    if (row.state === 'DOWNLOAD_FAILED') {
      repo.saveGenerationRequest({ ...row, state:'REJECTED_REQUEST', actualCost,
        error:'MEDIA_LINK_EXPIRED：两次恢复均无法下载，服务商临时链接已失效，该任务产物不可再获取。', updatedAt:now });
      return { requestId:id, state:'REJECTED_REQUEST', taskId:row.providerTaskId };
    }
    repo.saveGenerationRequest({ ...row, state:'DOWNLOAD_FAILED', actualCost, error:'下载失败，可继续恢复同一任务。', updatedAt:now });
    return { requestId:id, state:'DOWNLOAD_FAILED', taskId:row.providerTaskId };
  }
  if(stored && stored.digest.replace(/^sha256-/,'')!==file.sha256) throw Error('恢复文件与原指纹不同，禁止复用。');
  const media = await deps.verifyMedia(dest);
  const identity = await deps.verifyProduct(projectId, params.skuId ?? '', dest, media.durationMs);
  const assetId = stored?.assetId ?? 'asset_' + createHash('sha256').update(id).digest('hex').slice(0,24);
  const existing = repo.getAsset(assetId);
  if (!existing) repo.insertAsset({
    assetId, projectId, skuId:params.skuId ?? null, kind:'video', role:'AI_SHOT', digest:file.sha256, relPath:id + '.mp4',
    bytes:file.bytes, width:media.width, height:media.height, durationMs:media.durationMs, createdAt:now,
  } as Parameters<WorksRepo['insertAsset']>[0]);
  const state = identity.status === 'IDENTITY_VERIFIED' ? 'SUCCEEDED' :
    identity.status === 'PRODUCT_IDENTITY_FAIL' ? 'PRODUCT_IDENTITY_FAIL' : 'NEEDS_REVIEW';
  repo.saveGenerationRequest({ ...row, state, actualCost,
    error:state === 'SUCCEEDED' ? null : '商品一致性未通过，不能作为合格镜头。',
    paramsJson:JSON.stringify({ ...params, assetId, identityStatus:identity.status,
      costStatus:actualCost === null ? 'UNVERIFIED_PROVIDER_HAS_NO_BILLING' : 'RECEIPTED' }), updatedAt:now });
  return { requestId:id, state, taskId:row.providerTaskId, assetId, path:dest, sha256:file.sha256, identityStatus:identity.status };
}
