/**
 * Product Intelligence V1 —— 通用产品认知引擎（纯逻辑，无客户 / 品类绑定）。
 *
 * 设计约束（与 benchmark-truth.ts 一致）：
 * - 不建立第二套数据库 / 任务系统 / 素材系统；持久化由调用方经 WorksDb + Repository 完成。
 * - 通用模型的常识只能产生候选事实，不能自动成为确定事实；Human decides.
 * - 三层认知：Universal（通用常识，仅候选）→ Category（品类知识，仅候选）→ Instance（具体产品已确认事实）。
 * - Judge 决策优先级：已确认硬事实 > 已确认瑕疵规则 > 使用规范 > 品类知识 > 通用常识 > LLM 建议。
 * - 所有决策必须给出正向替代动作（ADAPT），不允许只堆禁止词。
 *
 * 本模块不含 I/O、不含 API 调用、不含付费依赖，可在 node --test 下独立运行。
 */

import { scanForbidden, type ProductTruthProfile } from './benchmark-truth.ts';

// ---------------------------------------------------------------------------
// 1. 三层产品认知结构
// ---------------------------------------------------------------------------

export type CognitionLayer = 'UNIVERSAL' | 'CATEGORY' | 'INSTANCE';
export type FactStatus = 'CONFIRMED' | 'INFERRED' | 'UNKNOWN' | 'CONTRADICTED' | 'SUPERSEDED';
export type SourceKind =
  | 'PHYSICAL_TEST'
  | 'MANUFACTURER_SPEC'
  | 'OWN_LISTING'
  | 'CATALOG'
  | 'CLIENT_DOCUMENT'
  | 'AI_EXTRACTION'
  | 'GENERAL_KNOWLEDGE'
  | 'CEO_DIRECTIVE'
  | 'CEO_CONFIRMED';

/** 事实来源可信度优先级（1 最高）。PHYSICAL_TEST / CEO_DIRECTIVE / CEO_CONFIRMED 同属最高档。 */
export const SOURCE_RANK: Readonly<Record<SourceKind, number>> = {
  PHYSICAL_TEST: 1,
  CEO_DIRECTIVE: 1,
  CEO_CONFIRMED: 1,
  MANUFACTURER_SPEC: 2,
  OWN_LISTING: 3,
  CATALOG: 4,
  CLIENT_DOCUMENT: 5,
  AI_EXTRACTION: 6,
  GENERAL_KNOWLEDGE: 7,
};

/** 哪类事实允许由哪些来源确认；承重/内部结构等硬事实不接受 AI 视觉推断。 */
export const HARD_FACT_KEYS: ReadonlySet<string> = new Set([
  'load_bearing',
  'internal_reinforcement',
  'net_weight',
  'max_load',
  'structure',
  'dimensions',
]);

/** 可扩展事实：一条事实 = 一行，带 status / source / scope / version。 */
export interface ProductFact {
  factId: string;
  tenantId: string;
  productId: string;
  variantId: string | null;
  attributeKey: string;
  attributeValue: string;
  dataType: 'STRING' | 'NUMBER' | 'BOOLEAN' | 'ENUM';
  unit: string | null;
  scope: 'PRODUCT' | 'PACKAGE' | 'SKU' | 'VARIANT';
  status: FactStatus;
  sourceType: SourceKind;
  sourceReference: string;
  extractionMethod: string;
  confidence: number;
  layer: CognitionLayer;
  /** 人工维护的禁止表达别名（如 zipper 事实 → zip/unzip/zip off）。Human decides，不靠 AI 猜词形。 */
  forbiddenExpressions?: readonly string[];
  version: number;
  supersedes: string | null;
  createdAt: string;
  approvedAt: string | null;
  approvedBy: string | null;
}

export interface CandidateFact {
  tenantId: string;
  productId: string;
  variantId: string | null;
  attributeKey: string;
  attributeValue: string;
  sourceType: SourceKind;
  sourceReference: string;
  extractionMethod: string;
  confidence: number;
  layer: CognitionLayer;
  forbiddenExpressions?: readonly string[];
}

export type CandidateDecision = 'CONFIRM' | 'REJECT' | 'UNSURE' | 'NOT_APPLICABLE';

/** 候选事实不能自动成为正式事实：AI 抽取只产出 layer=INSTANT? 不，统一 INFERRED。 */
export function toCandidateFact(
  extract: Omit<CandidateFact, 'layer'> & { layer?: CognitionLayer },
): CandidateFact {
  return {
    tenantId: extract.tenantId,
    productId: extract.productId,
    variantId: extract.variantId ?? null,
    attributeKey: extract.attributeKey.trim().toLowerCase(),
    attributeValue: String(extract.attributeValue ?? '').trim(),
    sourceType: extract.sourceType,
    sourceReference: extract.sourceReference,
    extractionMethod: extract.extractionMethod,
    confidence: clamp01(extract.confidence),
    ...(extract.forbiddenExpressions ? { forbiddenExpressions: extract.forbiddenExpressions } : {}),
    layer:
      extract.layer ??
      (extract.sourceType === 'GENERAL_KNOWLEDGE'
        ? 'UNIVERSAL'
        : extract.sourceType === 'CATALOG'
          ? 'CATEGORY'
          : 'INSTANCE'),
  };
}

/**
 * AI 抽取 → 候选事实层（绝不直接 CONFIRMED）。
 * 硬事实（承重/内部加固/净重/尺寸/结构）来自 AI 视觉或通用常识时一律 UNKNOWN 候选，禁止确认。
 */
export function extractCandidateFacts(
  input: Omit<CandidateFact, 'layer'> & { layer?: CognitionLayer },
): { candidate: CandidateFact; allowedStatuses: readonly FactStatus[] } {
  const candidate = toCandidateFact(input);
  const isHard = HARD_FACT_KEYS.has(candidate.attributeKey);
  const weakSource = SOURCE_RANK[candidate.sourceType] >= 6;
  const allowedStatuses: readonly FactStatus[] =
    isHard && weakSource ? ['UNKNOWN', 'CONTRADICTED'] : ['INFERRED', 'UNKNOWN', 'CONTRADICTED'];
  return { candidate, allowedStatuses };
}

/** 人类确认候选事实：只有显式 CONFIRM 且来源允许，才能升级为 CONFIRMED。 */
export function confirmCandidate(
  candidate: CandidateFact,
  decision: CandidateDecision,
  opts: { factId: string; approvedBy: string; now: string; version?: number },
): ProductFact {
  const status: FactStatus =
    decision === 'CONFIRM'
      ? 'CONFIRMED'
      : decision === 'REJECT'
        ? 'CONTRADICTED'
        : decision === 'NOT_APPLICABLE'
          ? 'SUPERSEDED'
          : 'UNKNOWN';
  return {
    factId: opts.factId,
    tenantId: candidate.tenantId,
    productId: candidate.productId,
    variantId: candidate.variantId,
    attributeKey: candidate.attributeKey,
    attributeValue: candidate.attributeValue,
    dataType: inferDataType(candidate.attributeKey, candidate.attributeValue),
    unit: null,
    scope: candidate.variantId ? 'VARIANT' : 'PRODUCT',
    status,
    sourceType: candidate.sourceType,
    sourceReference: candidate.sourceReference,
    extractionMethod: candidate.extractionMethod,
    confidence: candidate.confidence,
    layer: candidate.layer,
    ...(candidate.forbiddenExpressions ? { forbiddenExpressions: candidate.forbiddenExpressions } : {}),
    version: opts.version ?? 1,
    supersedes: null,
    createdAt: opts.now,
    approvedAt: decision === 'CONFIRM' || decision === 'REJECT' ? opts.now : null,
    approvedBy: decision === 'CONFIRM' || decision === 'REJECT' ? opts.approvedBy : null,
  };
}

/** 新事实覆盖旧事实：SUPERSEDE 不删除历史。 */
export function supersedeFacts(
  prior: readonly ProductFact[],
  replacement: ProductFact,
  now: string,
): ProductFact[] {
  const touched = prior.map((f) =>
    f.tenantId === replacement.tenantId &&
    f.productId === replacement.productId &&
    f.attributeKey === replacement.attributeKey &&
    f.variantId === replacement.variantId &&
    f.status !== 'SUPERSEDED'
      ? { ...f, status: 'SUPERSEDED' as const, supersedes: null }
      : f,
  );
  return [...touched, { ...replacement, supersedes: prior.find((f) => f.status !== 'SUPERSEDED')?.factId ?? null, version: prior.length + 1, createdAt: now }];
}

// ---------------------------------------------------------------------------
// 2. 通用瑕疵理论 + 产品专属案例（tenant + product + variant 隔离）
// ---------------------------------------------------------------------------

export const DEFECT_TAXONOMY = [
  'STRUCTURE_FABRICATION',
  'FEATURE_MIGRATION',
  'DIMENSION_SCALE_DRIFT',
  'MATERIAL_TEXTURE_DRIFT',
  'PHYSICAL_MOTION_IMPLAUSIBILITY',
  'USAGE_SCENE_MISMATCH',
  'MAINTENANCE_MISMATCH',
  'PRODUCT_IDENTITY_DRIFT',
  'BENCHMARK_ELEMENT_CONFLICT',
  'SHOT_TEXT_MISMATCH',
  'BENCHMARK_LINEAGE_DRIFT',
  'UNSUPPORTED_CLAIM',
] as const;
export type DefectType = (typeof DEFECT_TAXONOMY)[number];

export type DefectStatus = 'DRAFT' | 'PENDING_REVIEW' | 'CONFIRMED' | 'REJECTED' | 'SUPERSEDED';

export interface DefectCase {
  defectId: string;
  tenantId: string;
  productId: string;
  variantId: string | null;
  defectType: DefectType;
  sourceAssetId: string;
  sourceVideoId: string;
  timestamp: string;
  observedError: string;
  reason: string;
  relatedProductFacts: readonly string[];
  correctReplacement: string;
  evidence: string;
  status: DefectStatus;
  approvedBy: string | null;
  version: number;
  createdAt: string;
  supersedes: string | null;
}

/** AI 只能提 DRAFT，人工确认后才成为 CONFIRMED 硬规则。 */
export function proposeDefect(
  input: Omit<DefectCase, 'status' | 'approvedBy' | 'version' | 'supersedes' | 'createdAt'> & {
    createdAt?: string;
  },
): DefectCase {
  return {
    ...input,
    createdAt: input.createdAt ?? new Date().toISOString(),
    status: 'DRAFT',
    approvedBy: null,
    version: 1,
    supersedes: null,
  };
}

export function approveDefect(
  defect: DefectCase,
  decision: 'CONFIRM' | 'REJECT',
  approvedBy: string,
): DefectCase {
  return {
    ...defect,
    status: decision === 'CONFIRM' ? 'CONFIRMED' : 'REJECTED',
    approvedBy,
    version: defect.version + 1,
  };
}

/** 按任务检索相关记忆：只返回 scope 匹配、CONFIRMED、且与任务关键词相关的案例。 */
export function retrieveDefectMemory(
  cases: readonly DefectCase[],
  scope: { tenantId: string; productId: string; variantId?: string | null },
  taskKeywords: readonly string[],
): DefectCase[] {
  const keys = taskKeywords.map((k) => k.toLowerCase());
  return cases.filter((c) => {
    if (c.status !== 'CONFIRMED') return false;
    if (c.tenantId !== scope.tenantId || c.productId !== scope.productId) return false;
    if (c.variantId && c.variantId !== scope.variantId) return false;
    const hay = `${c.defectType} ${c.observedError} ${c.correctReplacement}`.toLowerCase();
    return keys.length === 0 || keys.some((k) => hay.includes(k));
  });
}

// ---------------------------------------------------------------------------
// 3. 产品记忆按任务检索（不把全部资料塞进 Prompt）
// ---------------------------------------------------------------------------

export interface MemoryBundle {
  facts: ProductFact[];
  defectRules: DefectCase[];
  categoryNotes: string[];
  universalNotes: string[];
  unknownBlockers: string[];
  loadedKeys: string[];
}

export function retrieveProductMemory(
  facts: readonly ProductFact[],
  defects: readonly DefectCase[],
  scope: { tenantId: string; productId: string; variantId?: string | null },
  task: { keywords: readonly string[]; requiredFactKeys?: readonly string[] },
): MemoryBundle {
  const keys = task.keywords.map((k) => k.toLowerCase());
  const inScope = facts.filter(
    (f) =>
      f.tenantId === scope.tenantId &&
      f.productId === scope.productId &&
      (f.status === 'CONFIRMED' || f.status === 'CONTRADICTED') &&
      (!f.variantId || (!!scope.variantId && f.variantId === scope.variantId)),
  );
  const relevant = inScope.filter(
    (f) =>
      keys.some((k) => f.attributeKey.includes(k)) ||
      (task.requiredFactKeys ?? []).some((r) => r.toLowerCase() === f.attributeKey),
  );
  const required = (task.requiredFactKeys ?? []).map((r) => r.toLowerCase());
  const unknown = required.filter(
    (r) => !inScope.some((f) => f.attributeKey === r && f.status === 'CONFIRMED'),
  );
  return {
    facts: relevant,
    defectRules: retrieveDefectMemory(defects, scope, task.keywords),
    categoryNotes: [], // 由调用方注入品类知识（候选，不自动确认）
    universalNotes: [], // 由调用方注入通用常识（候选，不自动确认）
    unknownBlockers: unknown,
    loadedKeys: relevant.map((f) => f.attributeKey),
  };
}

// ---------------------------------------------------------------------------
// 4. 生成前 Product Judge（两层：结构规则 + LLM 建议 Adapter）
// ---------------------------------------------------------------------------

export type JudgeDecision = 'PASS' | 'ADAPT' | 'BLOCK' | 'ASK' | 'UNKNOWN';

export interface BenchmarkShot {
  benchmarkId: string;
  benchmarkTimestamp: string;
  evidenceGrade: 'E0' | 'E1' | 'E2' | 'E3' | 'E4';
  action: string;
  productBehaviour: string;
  scene: string;
  intent: string;
  preservedElements: readonly string[];
}

export interface JudgeInput {
  shot: BenchmarkShot;
  memory: MemoryBundle;
  profile?: ProductTruthProfile;
  verifiedOriginalProductEvidence?: boolean;
}

export interface JudgeResult {
  decision: JudgeDecision;
  reason: string;
  preservedElements: readonly string[];
  adaptedElements: readonly string[];
  replacementShot: string;
  blockedBy: readonly string[];
  ruleRefs: readonly string[];
  llmNote: string | undefined;
}

/** 第二层 LLM Judge 的标准接口；未接入时返回 null，规则引擎单独可运行。 */
export interface JudgeAdapter {
  evaluate(input: JudgeInput, rules: ReadonlyArray<{ defectType: DefectType; reason: string }>): Promise<{
    decision: JudgeDecision;
    reason: string;
    replacementShot: string;
    note?: string;
  } | null>;
}

/**
 * 第一层：结构化规则引擎（确定性）。
 * 关键红线：已确认事实冲突绝不能被判 PASS；关键词匹配用于发现结构/功能/动作冲突。
 */
export function judgeShotRules(input: JudgeInput): JudgeResult {
  const { shot, memory, profile } = input;
  const hay = `${shot.action} ${shot.productBehaviour} ${shot.scene} ${shot.intent}`.toLowerCase();
  const blockedBy: string[] = [];
  const ruleRefs: string[] = [];

  // 1) 禁词扫描（复用 benchmark-truth）：CONTRADICTED 事实 / forbiddenClaims。
  if (profile) {
    for (const t of scanForbidden(hay, profile)) blockedBy.push(`FORBIDDEN_CLAIM:${t}`);
  }
  // 1b) 事实冲突分级：CONTRADICTED（功能不存在）→ BLOCK；
  // CONFIRMED 且人工维护了禁止别名（已有正确值）→ 可安全 ADAPT，用正确值替换错误镜头。
  for (const f of memory.facts) {
    const isContradicted = f.status === 'CONTRADICTED';
    if (!isContradicted && !(f.forbiddenExpressions && f.forbiddenExpressions.length > 0)) continue;
    const aliases = (f.forbiddenExpressions ?? f.attributeKey.split(/[_\s-]+/)).map((t) => t.toLowerCase());
    if (!aliases.some((t) => t.length >= 3 && hay.includes(t))) continue;
    if (isContradicted) {
      blockedBy.push(`CONFIRMED_FACT_CONFLICT:${f.factId}:${f.attributeKey}`);
    } else {
      blockedBy.push(`SAFE_ADAPT_CONFLICT:${f.factId}:${f.attributeKey}`);
    }
  }

  // 2) 已确认瑕疵规则匹配（含正向替代）。
  const adapted: string[] = [];
  const replacements: string[] = [];
  for (const d of memory.defectRules) {
    const hit = `${d.defectType} ${d.observedError}`.toLowerCase().split(/[\s,，、]+/).some(
      (tok) => tok.length >= 3 && hay.includes(tok),
    );
    if (hit) {
      ruleRefs.push(d.defectId);
      if (d.correctReplacement) {
        adapted.push(d.correctReplacement);
        replacements.push(d.correctReplacement);
      }
      blockedBy.push(`DEFECT_RULE:${d.defectType}`);
    }
  }
  for (const b of blockedBy) {
    if (!b.startsWith('SAFE_ADAPT_CONFLICT:')) continue;
    const factId = b.split(':')[1] ?? '';
    const f = memory.facts.find((x) => x.factId === factId);
    if (!f) continue;
    const correct = f.attributeValue.replace(/_/g, ' ');
    adapted.push(`${f.attributeKey} → ${correct}`);
    replacements.push(correct);
  }

  // 3) 通用物理常识关键词（只触发警告/ASK，不制造新事实）。
  const needsAsk = memory.unknownBlockers.length > 0;

  // 决策：硬冲突 → BLOCK；有瑕疵规则但需要保留意图 → ADAPT；仅未知 → ASK；无冲突 → PASS。
  let decision: JudgeDecision;
  if (blockedBy.some((b) => b.startsWith('CONFIRMED_FACT_CONFLICT') || b.startsWith('FORBIDDEN_CLAIM'))) {
    decision = 'BLOCK';
  } else if (ruleRefs.length > 0 || blockedBy.some((b) => b.startsWith('SAFE_ADAPT_CONFLICT'))) {
    decision = 'ADAPT';
  } else if (needsAsk) {
    decision = 'ASK';
  } else if ((shot.evidenceGrade === 'E0' || shot.evidenceGrade === 'E1') &&
      !(input.verifiedOriginalProductEvidence && !shot.benchmarkId)) {
    decision = 'UNKNOWN';
  } else {
    decision = 'PASS';
  }

  const defaultReplacement = `保留「${shot.intent}」的营销目的与镜头节奏，改为符合已确认产品事实的动作/场景：${
    replacements.join('；') || '使用客户真实产品图片作为外观真值，只调整宠物/摄影机/场景'
  }`;

  return {
    decision,
    reason:
      blockedBy.length > 0
        ? `检测到 ${blockedBy.join('、')}；${decision === 'BLOCK' ? '与已确认事实直接冲突，禁止复刻该动作' : '需要改造后复刻'}`
        : needsAsk
          ? `关键事实 ${memory.unknownBlockers.join('、')} 未确认，需客户确认后判断`
          : `无已确认事实冲突，证据等级 ${shot.evidenceGrade}`,
    preservedElements: shot.preservedElements,
    adaptedElements: adapted,
    replacementShot: decision === 'BLOCK' || decision === 'ADAPT' || decision === 'ASK' ? defaultReplacement : '',
    blockedBy,
    ruleRefs,
    llmNote: undefined,
  };
}

/** 两层 Judge：规则先行；规则 BLOCK 时仍允许 LLM 给替代，但不得推翻硬事实。 */
export async function judgeShot(input: JudgeInput, adapter?: JudgeAdapter | null): Promise<JudgeResult> {
  const rules = judgeShotRules(input);
  if (!adapter) return rules;
  try {
    const llm = await adapter.evaluate(
      input,
      input.memory.defectRules.map((d) => ({ defectType: d.defectType, reason: d.observedError })),
    );
    if (!llm) return rules;
    // 硬事实冲突不可被 LLM 翻案为 PASS。
    const hardBlock = rules.blockedBy.some(
      (b) => b.startsWith('CONFIRMED_FACT_CONFLICT') || b.startsWith('FORBIDDEN_CLAIM'),
    );
    const safeAdapt = rules.blockedBy.some(
      (b) => b.startsWith('SAFE_ADAPT_CONFLICT') || b.startsWith('DEFECT_RULE'),
    );
    const decision = hardBlock ? 'BLOCK' : safeAdapt && llm.decision === 'PASS' ? 'ADAPT' : llm.decision;
    return {
      ...rules,
      decision,
      reason: hardBlock ? `${rules.reason}（LLM 建议不得推翻已确认事实）` : llm.reason,
      replacementShot: llm.replacementShot || rules.replacementShot,
      llmNote: llm.note,
    };
  } catch {
    return rules; // LLM 不可用不阻塞规则层
  }
}

// ---------------------------------------------------------------------------
// 5. Shot Contract + 来源追踪
// ---------------------------------------------------------------------------

export interface LineageEntry {
  briefId?: string;
  briefShotId?: string;
  benchmarkId: string;
  benchmarkTimestamp: string;
  benchmarkEvidenceGrade: 'E0' | 'E1' | 'E2' | 'E3' | 'E4';
  originalExpression: string;
  aiRewrite: string;
  rewriteReason: string;
  productFactRefs: readonly string[];
  judgeDecision: JudgeDecision;
  finalPrompt: string;
  finalAssetId: string | null;
  origin: 'BENCHMARK_REPLICATION' | 'AI_ORIGINAL';
  benchmarkValidated: boolean; // false → BENCHMARK_UNVALIDATED（低播放/低互动）
}

export interface ShotContract {
  contractId: string;
  tenantId: string;
  productId: string;
  variantId: string | null;
  benchmarkReference: string;
  benchmarkTimestamp: string;
  benchmarkIntent: string;
  replicationDecision: JudgeDecision;
  preservedElements: readonly string[];
  adaptedElements: readonly string[];
  productFactRefs: readonly string[];
  defectRuleRefs: readonly string[];
  visualIdentityInvariants: readonly string[];
  allowedActions: readonly string[];
  allowedCameraMotion: readonly string[];
  allowedProductMotion: readonly string[];
  forbiddenStructureChanges: readonly string[];
  unsupportedClaims: readonly string[];
  replacementShot: string;
  generationReferenceAssets: readonly string[];
  /**
   * PI-GATE-02：生成前审核回执。复用 shot_contract.contract_json 列，不新增表/列。
   * submit 端只凭此回执 + 同一 Judge 结果核验，绝不信任客户端 approved=true。
   */
  generationApproval?: {
    promptHash: string;
    submitAllowed: boolean;
    scope: { tenantId: string; productId: string; variantId: string | null };
    approvedRequest: Readonly<Record<string, unknown>>;
    appliedRuleIds?: readonly string[];
    preparedAt: string;
    productFactVersion?: string;
  };
  lineage: LineageEntry;
}

/** 生成 Prompt 前必须建立 Shot Contract；摄影机运动 ≠ 产品本体运动。 */
export function buildShotContract(
  input: Omit<ShotContract, 'contractId' | 'lineage'> & {
    contractId: string;
    lineage: Omit<LineageEntry, 'judgeDecision' | 'finalPrompt' | 'finalAssetId' | 'origin'> & {
      judgeDecision?: JudgeDecision;
      finalPrompt?: string;
      finalAssetId?: string | null;
      origin?: LineageEntry['origin'];
    };
  },
): ShotContract {
  const l = input.lineage;
  return {
    ...input,
    lineage: {
      benchmarkId: l.benchmarkId,
      benchmarkTimestamp: l.benchmarkTimestamp,
      benchmarkEvidenceGrade: l.benchmarkEvidenceGrade,
      originalExpression: l.originalExpression,
      aiRewrite: l.aiRewrite,
      rewriteReason: l.rewriteReason,
      productFactRefs: l.productFactRefs,
      judgeDecision: l.judgeDecision ?? input.replicationDecision,
      finalPrompt: l.finalPrompt ?? '',
      finalAssetId: l.finalAssetId ?? null,
      origin: l.origin ?? (l.benchmarkId ? 'BENCHMARK_REPLICATION' : 'AI_ORIGINAL'),
      benchmarkValidated: l.benchmarkValidated,
    },
  };
}

// ---------------------------------------------------------------------------
// helpers
// ---------------------------------------------------------------------------

function clamp01(n: number): number {
  if (!Number.isFinite(n)) return 0;
  return Math.max(0, Math.min(1, n));
}

function inferDataType(key: string, v: string): ProductFact['dataType'] {
  // 卖家 SKU 是标识符，即使看起来像数字或布尔值也要保留原文。
  if (key.trim().toLowerCase() === 'seller_sku') return 'STRING';
  if (/^(true|false)$/i.test(v)) return 'BOOLEAN';
  if (/^-?\d+(\.\d+)?$/.test(v)) return 'NUMBER';
  return 'STRING';
}
