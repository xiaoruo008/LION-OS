import { directorMemory, correctionKey } from './creation-review.ts';
/**
 * LION OS 生成前强制审核闸门（PI-GATE-02）。
 *
 * 本模块不新建 Judge，也不新建数据库：
 * - 规则 Authority：product-intelligence.ts 的 judgeShot()/judgeShotRules()
 * - 认知 Authority：retrieveProductMemory() + ProductIntelligenceRepo
 * - Prompt Authority：product-prompt.ts 的 buildSeedancePromptCompat()
 * - 契约 Authority：buildShotContract() + shot_contract 表
 *
 * prepare 生成可追溯审核回执；submit 只核验该回执的 scope / decision / Prompt Hash /
 * 关键请求上下文，绝不信任客户端传入的 approved=true。核验失败一律 Fail Closed。
 */
import crypto from 'node:crypto';
import type { WorksDb } from './works-db.ts';
import { WorksRepo } from './works-repo.ts';
import { deriveReviewStatus } from './review-service.ts';
import { ProductIntelligenceRepo, type PiScope } from './product-intelligence-repo.ts';
import {
  retrieveProductMemory,
  judgeShot,
  buildShotContract,
  type BenchmarkShot,
  type JudgeDecision,
  type JudgeResult,
  type MemoryBundle,
} from './product-intelligence.ts';
import type { ProductTruthProfile } from './benchmark-truth.ts';
import { buildSeedancePromptCompat } from './product-prompt.ts';
import { productIdentity, identityAttributeList } from './product-identity-qc.ts';
import {
  resolveRulesForNextTask,
  type CorrectionInput,
  type AppliedRule,
  type LearningReuseResult,
  type ReusableLearningInput,
} from './learning-reuse-service.ts';

export interface GateScope extends PiScope {
  customerId: string;
  workspaceId: string | null;
  skuSource: 'REQUESTED_SKU' | 'UNKNOWN_PRODUCT_LEVEL_ONLY';
}

export interface GateIdentityRequest {
  projectId: string;
  tenantId?: string | null;
  skuId?: string | null;
  variantId?: string | null;
}

export interface ApprovedRequest {
  modelId?: string | null;
  ratio?: string | null;
  resolution?: string | null;
  durationSec?: number | null;
  generateAudio?: boolean | null;
  seed?: number | null;
  assetRefs?: readonly string[] | null | undefined;
  imageAssetIds?: readonly string[] | null | undefined;
}

export interface PrepareAuditInput {
  briefShot?: { briefId: string; shotId: string };
  scope: GateScope;
  shot: BenchmarkShot;
  originalPrompt: string;
  keywords?: readonly string[];
  requiredFactKeys?: readonly string[];
  profile?: ProductTruthProfile;
  approvedRequest?: ApprovedRequest;
  /** 可选注入；不传时从真实 human_correction / reusable_learning 读取。 */
  learning?: LearningReuseResult;
}

export interface PrepareAuditResult {
  ok: boolean;
  contractId: string;
  decision: JudgeDecision;
  reason: string;
  blockedBy: readonly string[];
  ruleRefs: readonly string[];
  applied_rule_ids: readonly string[];
  learningExcluded: readonly { id: string; reason: string }[];
  replacementShot: string;
  originalPrompt: string;
  finalPrompt: string;
  promptHash: string;
  submitAllowed: boolean;
  scope: GateScope;
  memorySummary: {
    facts: number;
    confirmed: number;
    contradicted: number;
    unknownBlockers: number;
    defectRules: number;
  };
}

export interface SubmitCandidate {
  contractId: string | null | undefined;
  prompt: string | null | undefined;
  request: ApprovedRequest;
  expectedProjectId?: string;
  declaredTenantId?: string | null;
  declaredSkuId?: string | null;
}

export interface VerifyResult {
  ok: boolean;
  blockers: string[];
  finalPrompt: string | null;
  approvedRequest: ApprovedRequest | null;
  scope: GateScope | null;
  decision: JudgeDecision | null;
}

export interface GateDeps {
  db: WorksDb;
  repo?: WorksRepo;
  piRepo?: ProductIntelligenceRepo;
}

const DEFAULT_KEYWORDS = ['dog', 'seat', 'slide', '滑', 'zipper', 'lift', 'wash', 'dry', 'clean', 'motion'];
const DEFAULT_REQUIRED_FACTS = ['load_bearing', 'dimensions', 'net_weight', 'material_name'];
const NUMERIC_CLAIM_RE = /\b\d+(?:\.\d+)?\s*(?:lb|lbs|pound|pounds|kg|inch|inches|cm|mm)\b/gi;

export function hashPrompt(prompt: string): string {
  return crypto.createHash('sha256').update(prompt, 'utf8').digest('hex');
}

/**
 * 从 project 真实归属解析 tenant，而不是相信客户端传入的 customer_id。
 * SKU 必须真实存在；未提供 SKU 时返回 UNKNOWN_PRODUCT_LEVEL_ONLY。
 */
export function resolveGateScope(db: WorksDb, req: GateIdentityRequest): GateScope {
  const row = db.raw
    .prepare('SELECT customer_id, workspace_id FROM project WHERE project_id=?')
    .get(req.projectId) as { customer_id?: string | null; workspace_id?: string | null } | undefined;
  if (!row) throw new Error(`项目不存在：${req.projectId}`);
  const customerId = String(row.customer_id ?? '').trim();
  if (!customerId) throw new Error(`项目 ${req.projectId} 无真实 customer_id，禁止推测 tenant`);
  if (req.tenantId && req.tenantId !== customerId) {
    throw new Error(`tenant 不匹配：请求 ${req.tenantId}，项目 Authority ${customerId}`);
  }
  const requested = req.skuId ?? req.variantId ?? null;
  if (requested) {
    const hit = db.raw
      .prepare('SELECT sku_id FROM product_truth WHERE project_id=? AND sku_id=? LIMIT 1')
      .get(req.projectId, requested) as { sku_id?: string } | undefined;
    if (!hit) throw new Error(`SKU ${requested} 不属于项目 ${req.projectId}`);
    return {
      tenantId: customerId,
      productId: req.projectId,
      variantId: requested,
      customerId,
      workspaceId: row.workspace_id ?? null,
      skuSource: 'REQUESTED_SKU',
    };
  }
  return {
    tenantId: customerId,
    productId: req.projectId,
    variantId: null,
    customerId,
    workspaceId: row.workspace_id ?? null,
    skuSource: 'UNKNOWN_PRODUCT_LEVEL_ONLY',
  };
}

function forbiddenAliases(judge: JudgeResult, memory: MemoryBundle): string[] {
  const aliases = new Set<string>();
  for (const f of memory.facts) {
    if (f.status !== 'CONTRADICTED' && !(f.forbiddenExpressions && f.forbiddenExpressions.length > 0)) continue;
    for (const a of f.forbiddenExpressions ?? []) {
      if (a.trim().length >= 3) aliases.add(a.trim().toLowerCase());
    }
  }
  for (const b of judge.blockedBy) {
    const hit = b.startsWith('FORBIDDEN_CLAIM:') ? b.slice('FORBIDDEN_CLAIM:'.length) : null;
    if (hit && hit.trim().length >= 3) aliases.add(hit.trim().toLowerCase());
  }
  return [...aliases];
}

function splitSentences(prompt: string): string[] {
  return prompt
    .split(/\n|(?<=[.!?。！？])\s+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

/**
 * 唯一 Prompt 编译器：错误句子被删除并替换为 Judge 的正向替代，
 * 不是仅追加一句警告；未证实数字无论决策如何都从可提交文本中删除。
 */
export function compileFinalPrompt(
  judge: JudgeResult,
  originalPrompt: string,
  basePrompt: string,
  memory: MemoryBundle,
  preserveApprovedDirection = false,
): string {
  const aliases = forbiddenAliases(judge, memory);
  const sanitized = splitSentences(originalPrompt)
    .filter((s) => {
      const low = s.toLowerCase();
      return !aliases.some((a) => low.includes(a));
    })
    .map((s) => s.replace(NUMERIC_CLAIM_RE, '[UNVERIFIED_NUMBER_REMOVED]'))
    .join(' ')
    .trim();

  if (judge.decision === 'BLOCK') {
    // 原始错误 Prompt 绝不进入最终内容；原始句只在审核回执证据字段保存。
    return `[Blocked by Product Judge: ${judge.reason}]\n[Approved replacement shot only] ${judge.replacementShot}`;
  }
  if (judge.decision === 'ADAPT') {
    // ADAPT 是替换而非警告：整段原始镜头不进入可提交 Prompt，
    // 只提交 Judge 依据 CONFIRMED 事实/缺陷记忆编译的正向替代镜头。
    return `[Product Judge ADAPT] ${judge.reason}\n[Approved replacement shot only] ${judge.replacementShot}`;
  }
  if (judge.decision === 'PASS' && preserveApprovedDirection && sanitized) {
    return sanitized;
  }
  if (judge.decision === 'PASS' && !originalPrompt.match(NUMERIC_CLAIM_RE)) {
    return [sanitized,basePrompt].filter(Boolean).join('\n');
  }
  const body = sanitized || judge.replacementShot || basePrompt;
  const suffix = [
    `[Product Judge ${judge.decision}] ${judge.reason}`,
    judge.replacementShot ? `[Approved replacement] ${judge.replacementShot}` : '',
  ].filter(Boolean);
  return [body, ...suffix].join('\n');
}

/** 学习规则进入 finalPrompt 并参与 promptHash，提交端无法绕过。 */
export function composeFinalPromptWithLearning(
  compiledPrompt: string,
  learning: Pick<LearningReuseResult, 'promptConstraints'>,
): string {
  return [compiledPrompt, learning.promptConstraints].filter(Boolean).join('\n');
}

function approvedRequestOf(value?: ApprovedRequest): ApprovedRequest {
  return {
    modelId: value?.modelId ?? null,
    ratio: value?.ratio ?? null,
    resolution: value?.resolution?.toLowerCase() ?? null,
    durationSec: value?.durationSec ?? null,
    generateAudio: value?.generateAudio ?? null,
    seed: value?.seed ?? null,
    assetRefs: value?.assetRefs ? [...value.assetRefs] : undefined,
    imageAssetIds: value?.imageAssetIds ? [...value.imageAssetIds] : undefined,
  };
}

/** candidate 中未提供的字段不参与比较；一旦提供就必须与审核时逐字一致。 */
function requestMatches(candidate: ApprovedRequest, approved: ApprovedRequest): boolean {
  const keys = ['modelId', 'ratio', 'resolution', 'durationSec', 'generateAudio', 'seed'] as const;
  for (const k of keys) {
    if (k === 'resolution' && candidate.resolution?.toLowerCase() === approved.resolution?.toLowerCase()) continue;
    if (candidate[k] !== undefined && candidate[k] !== approved[k]) return false;
  }
  if (candidate.assetRefs !== undefined) {
    if (JSON.stringify(candidate.assetRefs) !== JSON.stringify(approved.assetRefs ?? [])) return false;
  }
  if (candidate.imageAssetIds !== undefined) {
    if (JSON.stringify(candidate.imageAssetIds) !== JSON.stringify(approved.imageAssetIds ?? [])) return false;
  }
  return true;
}

type RawCorrectionWithLearning = {
  correctionId: string;
  projectId: string;
  targetKind: string;
  targetId: string;
  before: unknown;
  after: unknown;
  reason: string | null;
  createdAt: string;
};

export function loadLearningForGate(deps: GateDeps, scope: GateScope): LearningReuseResult {
  const repo = deps.repo ?? new WorksRepo(deps.db);
  const rows = repo.listCorrections(scope.productId) as readonly RawCorrectionWithLearning[];
  const product=repo.getProject(scope.productId);
  const current=scope.variantId&&product?.workspaceId===scope.workspaceId&&product?.customerId===scope.customerId
    ? directorMemory(deps.db,repo,scope.productId,scope.variantId):[];
  const validIds=new Set(current.map(n=>n.id));
  const corrections: CorrectionInput[] = rows.map((row) => {
    const after =
      row.after && typeof row.after === 'object' && !Array.isArray(row.after)
        ? (row.after as Record<string, unknown>)
        : {};
    const meta =
      after.__lionLearning && typeof after.__lionLearning === 'object'
        ? (after.__lionLearning as Record<string, unknown>)
        : {};
    return {
      correctionId: row.correctionId,
      projectId: row.projectId,
      workspaceId: typeof meta.workspaceId === 'string' ? meta.workspaceId : '',
      customerId: typeof meta.customerId === 'string' ? meta.customerId : '',
      skuId: typeof meta.skuId === 'string' ? meta.skuId : null,
      source: (typeof meta.source === 'string' ? meta.source : 'UNKNOWN') as CorrectionInput['source'],
      actorId: typeof meta.actorId === 'string' ? meta.actorId : null,
      status: (meta.expiresAt&&!(Date.parse(String(meta.expiresAt))>Date.now()) ||
        (meta.skuId && ['PRODUCT_RULE','PRODUCT_DETAIL','PRODUCT_CONSTRAINT','EXPORT_DECISION'].includes(row.targetKind)&&!validIds.has(row.correctionId))
        ? 'ARCHIVED':typeof meta.status === 'string' ? meta.status : 'PENDING_VERIFICATION') as CorrectionInput['status'],
      subject: correctionKey(row.targetKind,row.correctionId,after),
      rule: typeof meta.rule === 'string' ? meta.rule : (row.reason ?? ''),
      createdAt: row.createdAt,
    };
  });

  const workspaceId = scope.workspaceId ?? '-';
  const learningRows = deps.db.raw
    .prepare(
      `SELECT learning_id, workspace_id, customer_id, scope, kind, payload_json, created_at
       FROM reusable_learning WHERE workspace_id=? AND (customer_id=? OR scope='GENERAL')
       ORDER BY created_at DESC`,
    )
    .all(workspaceId, scope.customerId) as Array<Record<string, unknown>>;
  const learnings: ReusableLearningInput[] = learningRows.map((r) => {
    let rule = '';
    try {
      const payload = JSON.parse(String(r.payload_json ?? '{}')) as Record<string, unknown>;
      rule = typeof payload.rule === 'string' ? payload.rule : JSON.stringify(payload);
    } catch {
      rule = String(r.payload_json ?? '');
    }
    return {
      learningId: String(r.learning_id),
      workspaceId: String(r.workspace_id),
      customerId: String(r.customer_id),
      scope: String(r.scope) === 'PRIVATE' ? 'PRIVATE' : 'GENERAL',
      kind: String(r.kind),
      rule,
      createdAt: String(r.created_at),
    };
  });

  const resolved = resolveRulesForNextTask({
    workspaceId,
    customerId: scope.customerId,
    skuId: scope.variantId ?? null,
    corrections,
    learnings,
  });
  if (!scope.variantId) return resolved;
  const piRepo = deps.piRepo ?? new ProductIntelligenceRepo(deps.db);
  const rules: AppliedRule[] = piRepo.listDefects(scope)
    .filter(row => row.variantId === scope.variantId && row.status === 'CONFIRMED' &&
      row.defectType === 'PRODUCT_IDENTITY_DRIFT' && !!row.correctReplacement.trim())
    .map(row => ({ ruleId: row.defectId, origin: 'DEFECT_MEMORY', subject: 'PRODUCT_IDENTITY',
      rule: row.correctReplacement, createdAt: row.createdAt }));
  // A file-specific failed motion audit plus a real rejection can supply a deterministic
  // constraint. Never promote an unverified chat message to an approved human rule.
  const rejected = deps.db.raw.prepare(
    "SELECT q.qa_id,q.created_at,a.asset_id FROM qa_result q JOIN asset a ON a.asset_id=q.target_asset_id AND a.project_id=q.project_id "+
    "WHERE a.project_id=? AND json_valid(q.score_json) AND q.passed=0 AND q.preset='COMMERCIAL_MOTION' "+
    "AND a.sku_id=? AND json_extract(q.score_json,'$.approvedDigest')=replace(a.digest,'sha256-','') "+
    "AND EXISTS (SELECT 1 FROM json_each(q.score_json,'$.creativeFidelity.shots') j WHERE json_extract(j.value,'$.status')='STATIC') "+
    "ORDER BY q.created_at DESC").all(scope.productId,scope.variantId)
    .map(row => row as {qa_id:string;created_at:string;asset_id:string})
    .find(row => deriveReviewStatus({db:deps.db},row.asset_id)==='REJECTED');
  if(rejected) rules.push({ruleId:rejected.qa_id,origin:'DEFECT_MEMORY',subject:'CREATIVE_FIDELITY',
    rule:'Show each required action from its visible start to its completed state. A still, camera zoom, narration or caption cannot replace physical action. Only operate verified parts.',
    createdAt:rejected.created_at});
  const occupied=new Set(resolved.rules.map(r=>r.subject));
  for(const note of current){
    if(occupied.has(note.subject)||resolved.applied_rule_ids.includes(note.id))continue;
    occupied.add(note.subject);
    rules.push({ruleId:note.id,origin:note.from==='UI'?'HUMAN_CORRECTION':'DEFECT_MEMORY',
      subject:note.subject,rule:note.text,createdAt:note.at});
  }
  if (!rules.length) return resolved;
  return {
    ...resolved, rules: [...resolved.rules, ...rules], applied_rule_ids: [...resolved.applied_rule_ids, ...rules.map(r => r.ruleId)],
    promptConstraints: [resolved.promptConstraints, '[Confirmed scoped defect constraints]',
      ...new Set(rules.map(r => r.rule))].filter(Boolean).join('\n'),
  };
}

/** prepare：唯一 Judge → 唯一 Prompt 编译 → Shot Contract + 审核回执落库。 */
export async function prepareGenerationAudit(
  deps: GateDeps,
  input: PrepareAuditInput,
): Promise<PrepareAuditResult> {
  const repo = deps.repo ?? new WorksRepo(deps.db);
  const piRepo = deps.piRepo ?? new ProductIntelligenceRepo(deps.db);
  const scope = input.scope;
  const facts = piRepo.listFacts(scope);
  const defects = piRepo.listDefects(scope);
  const keywords = input.keywords ?? DEFAULT_KEYWORDS;
  const requiredFactKeys = input.requiredFactKeys ?? DEFAULT_REQUIRED_FACTS;
  const memory =
    facts.length > 0 || defects.length > 0
      ? retrieveProductMemory(facts, defects, scope, { keywords, requiredFactKeys })
      : { facts: [], defectRules: [], categoryNotes: [], universalNotes: [], unknownBlockers: [], loadedKeys: [] } as MemoryBundle;

  const truth = scope.variantId ? repo.getProductTruthBySku(scope.productId, scope.variantId) : null;
  const identity = productIdentity(truth);
  const originalIds = input.approvedRequest?.imageAssetIds ?? [];
  const verifiedOriginalProductEvidence = !input.shot.benchmarkId && !!identity && originalIds.length > 0 && originalIds.every(id => {
    const asset = repo.getAsset(id);
    return !!asset && asset.projectId === scope.productId && asset.kind === 'image' &&
      identity.referenceAssetIds.includes(id);
  });

  // 唯一规则 Authority；第二层 LLM Judge 未接入，不能作为放行依据。
  const judge = await judgeShot(
    { shot: input.shot, memory, verifiedOriginalProductEvidence, ...(input.profile ? { profile: input.profile } : {}) },
    null,
  );
  if (input.shot.benchmarkId && !input.briefShot && input.approvedRequest?.modelId) {
    throw Error('对标制作需要先关联正式方案和具体分镜，缺少导演合同。');
  }
  if (/[\uFFFD]|锟斤拷|\?{3,}/.test(input.originalPrompt)) throw Error('导演提示词编码异常，请以 UTF-8 重新读取。');
  const basePrompt = buildSeedancePromptCompat(truth, memory);
  const compiledPrompt = compileFinalPrompt(judge, input.originalPrompt, basePrompt, memory, !!input.briefShot);
  const learning = input.learning ?? loadLearningForGate(deps, scope);
  // 学习规则不是旁注：它进入 finalPrompt 并参与 promptHash，提交端因此无法绕过。
  const identityConstraint = identity
    ? [ `Verified product ${identity.name}, brand ${identity.brand}${identity.model ? ', model '+identity.model : ''}, fact version ${identity.version}.`,
      identity.noPhysicalLogo ? 'The physical product has no logo. Do not add any marking to the product surface.' : 'Preserve its real product logo.',
      'Preserve reference geometry, colors, proportions and structure. Brand text may appear only in separate ad graphics or narration.',
      `Forbidden brand text: ${identity.forbiddenBrandText.join(', ') || 'none recorded'}.`,
    ].join(' ') : '';
  const finalPrompt = composeFinalPromptWithLearning([compiledPrompt, identityConstraint].filter(Boolean).join('\n'), learning);
  const promptHash = hashPrompt(finalPrompt);
  // 当前 SKU 未知时只能读取产品级公共知识，不能对 SKU 专属镜头放行。
  const submitAllowed = scope.variantId != null && (judge.decision === 'PASS' || (!input.briefShot && judge.decision === 'ADAPT'));
  const preparedAt = new Date().toISOString();
  const contractId = `gc_${crypto.randomUUID().replace(/-/g, '').slice(0, 20)}`;
  const approvedRequest = approvedRequestOf(input.approvedRequest);

  const contract = buildShotContract({
    contractId,
    tenantId: scope.tenantId,
    productId: scope.productId,
    variantId: scope.variantId ?? null,
    benchmarkReference: input.shot.benchmarkId,
    benchmarkTimestamp: input.shot.benchmarkTimestamp,
    benchmarkIntent: input.shot.intent,
    replicationDecision: judge.decision,
    preservedElements: judge.preservedElements,
    adaptedElements: judge.adaptedElements,
    productFactRefs: memory.facts.map((f) => f.factId),
    defectRuleRefs: judge.ruleRefs,
    visualIdentityInvariants: ['保持真实产品外观/结构/零件数量/颜色/比例', '摄影机可运动≠产品本体可移动',
      ...(identityConstraint ? [identityConstraint] : [])],
    allowedActions: identity && truth ? identityAttributeList(truth.attributes, 'verified_actions')
      : ['宠物在座椅内调整姿势', '按已确认清洗方式展示外部冲洗', '地面平铺晾干'],
    allowedCameraMotion: ['手持轻微呼吸感', '围绕产品移动摄影机'],
    allowedProductMotion: ['保持合理稳定，不无理由滑动'],
    forbiddenStructureChanges: identity ? ['更换或扭曲真实商品结构和标识'] : ['拉链', '独立升高架', '可拆洗内垫'],
    unsupportedClaims: identity ? ['未获 Product Truth 支持的商品描述和演示'] : ['50 pounds', '20 inches', '精确承重/尺寸/净重/材质名称'],
    replacementShot: judge.replacementShot,
    generationReferenceAssets: [...(approvedRequest.assetRefs ?? [])],
    generationApproval: {
      promptHash,
      submitAllowed,
      scope: { tenantId: scope.tenantId, productId: scope.productId, variantId: scope.variantId ?? null },
      approvedRequest: approvedRequest as unknown as Readonly<Record<string, unknown>>,
      appliedRuleIds: [...learning.applied_rule_ids],
      ...(identity ? { productFactVersion: identity.version } : {}),
      preparedAt,
    },
    lineage: {
      ...(input.briefShot ? { briefId:input.briefShot.briefId, briefShotId:input.briefShot.shotId } : {}),
      benchmarkId: input.shot.benchmarkId,
      benchmarkTimestamp: input.shot.benchmarkTimestamp,
      benchmarkEvidenceGrade: input.shot.evidenceGrade,
      originalExpression: input.originalPrompt,
      aiRewrite: finalPrompt,
      rewriteReason: judge.reason,
      productFactRefs: memory.facts.map((f) => f.factId),
      judgeDecision: judge.decision,
      finalPrompt,
      finalAssetId: null,
      origin: input.shot.benchmarkId ? 'BENCHMARK_REPLICATION' : 'AI_ORIGINAL',
      benchmarkValidated: false,
    },
  });
  piRepo.saveContract(contract);

  return {
    ok: submitAllowed,
    contractId,
    decision: judge.decision,
    reason: scope.variantId ? judge.reason : `${judge.reason}；当前 SKU 未确认，只允许产品级公共知识，禁止提交`,
    blockedBy: judge.blockedBy,
    ruleRefs: judge.ruleRefs,
    applied_rule_ids: [...learning.applied_rule_ids],
    learningExcluded: [...learning.excluded],
    replacementShot: judge.replacementShot,
    originalPrompt: input.originalPrompt,
    finalPrompt,
    promptHash,
    submitAllowed,
    scope,
    memorySummary: {
      facts: facts.length,
      confirmed: memory.facts.filter((f) => f.status === 'CONFIRMED').length,
      contradicted: memory.facts.filter((f) => f.status === 'CONTRADICTED').length,
      unknownBlockers: memory.unknownBlockers.length,
      defectRules: memory.defectRules.length,
    },
  };
}

/** submit：只核验已通过审核回执的身份、版本与内容一致性；失败 Fail Closed。 */
export function verifyApprovedSubmission(
  deps: GateDeps,
  candidate: SubmitCandidate,
): VerifyResult {
  const reject = (blockers: string[]): VerifyResult => ({
    ok: false, blockers, finalPrompt: null, approvedRequest: null, scope: null, decision: null,
  });
  if (!candidate.contractId) return reject(['MISSING_APPROVAL_CONTRACT']);
  const piRepo = deps.piRepo ?? new ProductIntelligenceRepo(deps.db);
  const contract = piRepo.getContract(candidate.contractId);
  if (!contract) return reject([`APPROVAL_NOT_FOUND:${candidate.contractId}`]);
  if (candidate.expectedProjectId && candidate.expectedProjectId !== contract.productId) {
    return reject(['APPROVAL_PROJECT_MISMATCH']);
  }
  if (candidate.declaredTenantId && candidate.declaredTenantId !== contract.tenantId) {
    return reject(['TENANT_SWITCH_REUSED_APPROVAL']);
  }
  if (candidate.declaredSkuId !== undefined && candidate.declaredSkuId !== contract.variantId) {
    return reject(['SKU_SWITCH_REUSED_APPROVAL']);
  }
  const approval = contract.generationApproval;
  if (!approval) return reject(['APPROVAL_RECEIPT_MISSING']);
  if (!approval.submitAllowed || (contract.replicationDecision !== 'PASS' && contract.replicationDecision !== 'ADAPT')) {
    return reject([`APPROVAL_NOT_SUBMITTABLE:${contract.replicationDecision}`]);
  }
  let scope: GateScope;
  try {
    scope = resolveGateScope(deps.db, {
      projectId: contract.productId,
      tenantId: contract.tenantId,
      skuId: contract.variantId,
    });
  } catch (err) {
    return reject([`APPROVAL_SCOPE_INVALID:${err instanceof Error ? err.message : String(err)}`]);
  }
  if (
    approval.scope.tenantId !== scope.tenantId ||
    approval.scope.productId !== scope.productId ||
    approval.scope.variantId !== scope.variantId
  ) {
    return reject(['APPROVAL_SCOPE_MISMATCH']);
  }
  const repo = deps.repo ?? new WorksRepo(deps.db);
  const activeIdentity = productIdentity(scope.variantId ? repo.getProductTruthBySku(scope.productId, scope.variantId) : null);
  if (activeIdentity && approval.productFactVersion !== activeIdentity.version) {
    return reject(['APPROVAL_PRODUCT_FACT_VERSION_MISMATCH']);
  }
  const finalPrompt = contract.lineage.finalPrompt ?? '';
  if (!finalPrompt || hashPrompt(finalPrompt) !== approval.promptHash) {
    return reject(['APPROVAL_PROMPT_HASH_MISMATCH']);
  }
  if (!candidate.prompt || candidate.prompt !== finalPrompt || hashPrompt(candidate.prompt) !== approval.promptHash) {
    return reject(['SUBMITTED_PROMPT_NOT_APPROVED']);
  }
  if (!requestMatches(approvedRequestOf(candidate.request), approval.approvedRequest as ApprovedRequest)) {
    return reject(['SUBMITTED_CONTEXT_CHANGED']);
  }
  return {
    ok: true,
    blockers: [],
    finalPrompt,
    approvedRequest: approval.approvedRequest as ApprovedRequest,
    scope,
    decision: contract.replicationDecision,
  };
}
