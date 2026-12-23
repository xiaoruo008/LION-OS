import { createHash } from 'node:crypto';
import { confirmedDogRamp, dogRampTruth } from './dog-ramp-truth.ts';
import type { AnalysisRow, ProductTruthRow } from '../../../packages/core/src/ipc/contract.ts';
import type { WorksRepo } from './works-repo.ts';
import type { ShotContract } from './product-intelligence.ts';

const sections = ['purpose','subjectAction','character','environment','cameraAngle','cameraMovement','lens',
  'lighting','composition','voiceover','caption','soundEffects','negativeConstraints','acceptanceCriteria'] as const;

const plain = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};

const field = (value: unknown, name: string, max = 600) => {
  if (typeof value !== 'string' || !value.trim() || value.length > max) throw new Error(`制作方案缺少有效的 ${name}。`);
  return value.trim();
};

const direction = ['productAction','startState','endState','directorPrompt','referenceImageId'] as const;
function directorText(value:unknown,key:string) {
  const text=field(value,key,key==='directorPrompt'?3000:400);
  if (/[\u0000-\u0008\uFFFD]|\?{3,}|锟斤拷|^(?:unknown|n\/a|tbd)$/i.test(text)) throw Error('导演字段损坏或未填写：'+key);
  return text;
}

export function wantsReferenceReplication(objective: string) {
  return /复刻|对标(?:视频|原片|剧情|镜头|广告)|按(?:照)?(?:原片|参考视频)|replicat|mirror the reference|match the reference/i.test(objective);
}

export function saveCommercialBlueprint(
  repo: WorksRepo, truth: ProductTruthRow, objective: string, analysis: AnalysisRow | null, plan: unknown, storyRevision?:string,
) {
  const input = plain(plan);
  if (!analysis && wantsReferenceReplication(objective)) throw Error('对标制作缺少原片分析。');
  const original = analysis === null;
  const mapping = Object.fromEntries(['keep','borrow','replace','forbid'].map(key => {
    const values = input[key];
    if (!Array.isArray(values) || values.length > 12 || (!original && !values.length)) throw new Error(`制作方案缺少 ${key} 约束。`);
    return [key, values.map(value => field(value,key,250))];
  })) as Record<'keep'|'borrow'|'replace'|'forbid', string[]>;
  const marketing = Object.fromEntries(['audience','hook','painPoint','value','emotionalArc','cta','audioPlan','costAndRisk']
    .map(key => [key,field(input[key],key)]));
  if (!Array.isArray(input.shots) || input.shots.length < 3 || input.shots.length > 40) throw new Error('制作方案需要 3–40 个有明确分工的镜头。');
  const shots = input.shots.map((item, index) => {
    const shot = plain(item);
    const referenceShotId = typeof shot.referenceShotId === 'string' ? shot.referenceShotId : null;
    if (analysis ? !analysis.shots.some(source => source.shotId === referenceShotId) : referenceShotId !== null) {
      throw new Error('镜头引用的对标证据不属于当前制作方案。');
    }
    const source=analysis?.shots.find(item=>item.shotId===referenceShotId);
    const sequence = source && shot.middleState !== undefined ? {
      middleState:directorText(shot.middleState,'middleState'),
      ...(shot.sceneKeyframeId ? {sceneKeyframeId:directorText(shot.sceneKeyframeId,'sceneKeyframeId')} : {})
    } : {};
    if (source && shot.sceneKeyframeId !== undefined && !shot.middleState) throw Error('缺少动作中间状态。');
    const mapped=source && analysis ? {
      ...Object.fromEntries(direction.map(key=>[key,directorText(shot[key],key)])),
      referenceVideoId:field(analysis.refId,'referenceVideoId'),referenceStartMs:source.startMs,referenceEndMs:source.endMs,
      skuId:truth.skuId,
    } : {};
    if (source && (!(source.startMs>=0 && source.endMs>source.startMs))) throw Error('对标时间或原图证据缺失。');
    if (source) {
      const photo=repo.getAsset(String(shot.referenceImageId));
      const originals:unknown=JSON.parse(truth.attributes.visual_reference_asset_ids || '[]');
      if(!Array.isArray(originals)||!originals.includes(shot.referenceImageId)) throw Error('分镜未绑定商品身份档案中的原图。');
      if (!photo || photo.kind!=='image' || photo.projectId!==truth.projectId || photo.role!=='workbench_attachment' ||
          (photo.skuId && photo.skuId!==truth.skuId)) throw Error('参考图必须是当前商品原图。');
    }
    const durationSec = Number(shot.durationSec);
    const editMs=Number(shot.editMs ?? durationSec*1000);
    if (!Number.isSafeInteger(editMs) || editMs<400 || editMs>durationSec*1000) throw Error('剪辑时长必须落在生成素材范围内。');
    if (!Number.isInteger(durationSec) || durationSec < 4 || durationSec > 15) throw new Error('单镜时长须为 4–15 秒。');
    return {
      ...Object.fromEntries(sections.map(key => [key,directorText(shot[key],key)])),
      ...mapped,...sequence,editMs,
      shotId:`shot-${index + 1}`, referenceShotId, durationSec,
    } as BlueprintShot;
  });
  const total = shots.reduce((sum,shot) => sum + (shot.editMs ?? shot.durationSec*1000)/1000,0);
  if (Math.round(total*1000) < 20000 || Math.round(total*1000) > 60000 || new Set(shots.map(shot => shot.purpose.toLowerCase())).size !== shots.length) {
    throw new Error('制作方案须有 20–60 秒的有效内容，且镜头用途不能重复。');
  }
  if (analysis) {
    if (shots.some(s=>s.middleState)) {
      // 对标复刻不要求 1:1 覆盖全部对标镜头：客户订单按 6 组核心场景、20–25 秒成片，
      // 逐镜动作只需要覆盖真实选用到的对标镜头（按 referenceStartMs 升序、互不重复）。
      // 仍然强制每一镜都有场景首帧与完整起/中/结束状态，防止用静态图冒充分镜。
      const analyzed = new Set(analysis.shots.map(source => source.shotId));
      if (shots.length < 6 || new Set(shots.map(s=>s.referenceShotId)).size !== shots.length ||
          shots.some(s => !s.middleState || !analyzed.has(String(s.referenceShotId)) ||
          s.sceneKeyframeId===s.referenceImageId ||
          new Set([s.startState,s.middleState,s.endState]).size!==3)) throw Error('逐镜动作需要场景首帧和完整的起、中、结束状态。');
    }
    const signatures = shots.map(x=>[x.subjectAction,x.productAction,x.environment,x.cameraAngle,x.cameraMovement]
      .join('|').toLowerCase().replace(/\s+/g,''));
    if (new Set(signatures).size!==shots.length) throw Error('分镜动作与镜头语言重复，请重新规划。');
    if(shots.some((x,i)=>i>0 && x.referenceStartMs! < shots[i-1]!.referenceStartMs!)) throw Error('对标镜头顺序错误。');
  }
  const content = {...(storyRevision?{storyRevision}:{}),route:original ? 'ORIGINAL_PREVIEW' : 'REFERENCE_MAPPED', marketing, shots};
  const id = 'brief_native_' + createHash('sha256').update(JSON.stringify([truth.projectId,truth.skuId,analysis?.analysisId,content,mapping,objective])).digest('hex');
  repo.saveCreativeBrief({briefId:id,projectId:truth.projectId,skuId:truth.skuId,refAnalysisId:analysis?.analysisId ?? null,
    objective,keep:mapping.keep,borrow:mapping.borrow,replace:mapping.replace,forbid:mapping.forbid,
    promptVariables:content,qcCriteria:shots.map(shot=>shot.acceptanceCriteria),generator:'hermes-commercial'});
  return {briefId:id,...content};
}

export type BlueprintShot = Record<typeof sections[number],string> & {
  shotId: string;
  referenceShotId: string | null;
  middleState?:string; sceneKeyframeId?:string; productAction?:string; startState?:string; endState?:string; directorPrompt?:string; referenceImageId?:string;
  referenceVideoId?:string; referenceStartMs?:number; referenceEndMs?:number; skuId?:string; editMs?:number;
  durationSec: number;
};

/** This checks editorial provenance and order. The creative result still needs human viewing. */
export function verifyCreativeFidelity(
  brief: Record<string, unknown> | null,
  input: { projectId:string; skuId:string; clips:readonly {assetId:string;inMs?:number;durationMs?:number}[] },
  contractForAsset: (assetId:string) => ShotContract | null,
  sourceBriefFor?: (briefId:string) => Record<string,unknown> | null,
) {
  if (!brief || brief.projectId !== input.projectId || brief.skuId !== input.skuId) {
    throw new Error('CREATIVE_FIDELITY：所用制作方案不属于当前商品。');
  }
  const variables = plain(brief.promptVariables);
  if (!Array.isArray(variables.shots) || variables.shots.length !== input.clips.length) {
    throw new Error('CREATIVE_FIDELITY：成片必须覆盖制作方案中的全部镜头。');
  }
  const shots = (variables.shots as BlueprintShot[]).map((shot,index) => {
    const clip = input.clips[index]!;
    const contract = contractForAsset(clip.assetId);
    const lineage = contract?.lineage;
    const direct = lineage?.briefShotId === shot.shotId && lineage.benchmarkId === (shot.referenceShotId ?? '');
    let reusedFromBrief=false;
    if(direct && lineage?.briefId && lineage.briefId!==brief.briefId && sourceBriefFor) {
      const source=sourceBriefFor(lineage.briefId), sourceShots=plain(source?.promptVariables).shots;
      const prior=Array.isArray(sourceShots)?(sourceShots as BlueprintShot[]).find(s=>s.shotId===shot.shotId):null;
      const keys=[...sections,...direction,'middleState','sceneKeyframeId','referenceShotId','referenceVideoId','referenceStartMs','referenceEndMs','skuId','durationSec'] as const;
      reusedFromBrief=!!source && source.projectId===input.projectId && source.skuId===input.skuId &&
        source.refAnalysisId===brief.refAnalysisId && !!prior && keys.every(key=>prior[key]===shot[key]);
    }
    const previous = input.clips[index - 1];
    const continuation = !direct && previous?.assetId === clip.assetId &&
      Number.isSafeInteger(previous.inMs) && Number.isSafeInteger(previous.durationMs) &&
      Number.isSafeInteger(clip.inMs) && Number.isSafeInteger(clip.durationMs) &&
      previous.inMs! >= 0 && previous.durationMs! > 0 && clip.durationMs! > 0 &&
      previous.inMs! + previous.durationMs! <= clip.inMs!;
    if (!contract || contract.productId !== input.projectId || contract.variantId !== input.skuId ||
        (lineage?.briefId !== brief.briefId && !reusedFromBrief) || (!direct && !continuation)) {
      throw new Error('CREATIVE_FIDELITY：镜头顺序或对标证据与制作方案不一致。');
    }
    return { assetId:clip.assetId, action:shot.subjectAction, productAction:shot.productAction, purpose:shot.purpose, referenceShotId:shot.referenceShotId, contractId:contract.contractId, continuation:!!continuation, ...(reusedFromBrief?{reusedFromBriefId:lineage?.briefId}:{}) };
  });
  return { gate:'CREATIVE_FIDELITY', status:'NEEDS_HUMAN_REVIEW', provenanceAndSequenceVerified:true, referenceActionVerified:false,
    briefId:brief.briefId, analysisId:brief.refAnalysisId ?? null, shots };
}

export function blueprintShotPrompt(shot: BlueprintShot, truth: ProductTruthRow, forbid: readonly unknown[]) {
  if (shot.referenceShotId) {
    for (const key of direction) directorText(shot[key],key);
    if (!shot.referenceVideoId || shot.skuId!==truth.skuId || !(shot.referenceEndMs!>shot.referenceStartMs!)) throw Error('对标绑定缺失，请重新规划。');
  }
  const facts = ['canonical_brand','physical_logo_status','visual_structure_summary'].flatMap(key => {
    const value = truth.attributes[key];
    return typeof value === 'string' && value.trim() ? [`${key}: ${value}`] : [];
  });
  const render = sections.filter(key => !['caption','voiceover'].includes(key))
    .map(key => `${key}: ${shot[key]}`);
  return [
    'Create original footage with no copied competitor graphics, marks or audio.',
    ...(confirmedDogRamp(truth.projectId, truth.skuId) ? dogRampTruth.constraints : []),
    `PRODUCT IDENTITY LOCK: ${truth.name}. ${facts.join('. ')}. Preserve the silhouette, proportions and all visible structures of the approved original. Do not infer hidden details or make unverifiable claims.`,
    ...(shot.middleState ? ['middleState: '+shot.middleState] : []),
    ...render, ...direction.filter(k=>k!=='referenceImageId' && shot[k]).map(k=>k+': '+shot[k]), `NEGATIVE CONSTRAINTS: ${[...truth.forbiddenClaims,...forbid].join('; ')}. No on-screen text, watermark or added branding on the product. Add narration and captions in post-production.`,
  ].join('\n');
}


export function assertDirectorDelivery(shot:BlueprintShot, prompt:string, imageId:string) {
  // 提示词在审核阶段会按句重排空白（例如 "f/2.8" 会被断成 "f/2. 8"），
  // 因此逐字校验只忽略空白，不改变任何实际文字内容。
  const normalize=(v:string)=>v.normalize('NFC').replace(/\s+/g,'').trim();
  if (shot.referenceShotId && (!shot.directorPrompt || (shot.sceneKeyframeId ?? shot.referenceImageId)!==imageId || !shot.productAction ||
      !shot.startState || !shot.endState)) throw Error('镜头缺少导演合同或参考图不匹配。');
  if (shot.middleState && (!shot.sceneKeyframeId || shot.sceneKeyframeId===shot.referenceImageId ||
      !normalize(prompt).includes(normalize('middleState: '+shot.middleState)))) throw Error('场景首帧或中间动作缺失。');
  const keys=[...sections.filter(key=>key!=='voiceover'&&key!=='caption'),
    ...(shot.referenceShotId ? direction.filter(key=>key!=='referenceImageId') : [])];
  for(const key of keys) {
    const text=directorText(shot[key],key);
    if(!normalize(prompt).includes(normalize(key+': '+text))) throw Error('导演字段丢失，请修正后重新审核：'+key);
  }
}
