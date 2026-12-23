/**
 * LOOP30 Reality Learning Loop 后端（主控 A 实现）
 *
 * 正式 Authority（零迁移）：
 *  - human_correction：原始表达(before_json immutable) + 结构化知识(after_json) + 人工确认
 *  - qa_result：Reality Delta 分析(findings_json)
 *  - generation_request.params_json：记录使用的规则 ID/版本（在 main.ts 生成链路写）
 *
 * 纯函数 + 依赖注入，不 new 第二个 DB 连接，不写独立 JSON 冒充数据库。
 */
import { createHash, randomUUID } from 'node:crypto';
import type {
  CaptureExpressionRequest, CaptureExpressionResult, ConfirmKnowledgeRequest, ConfirmKnowledgeResult,
  RealityKnowledge, RealityDeltaFinding, KnowledgeQuery, VerifiedRule,
  FounderExpressionRaw, KnowledgeScope, KnowledgeStatus,
} from '@lion-os/core';

/* ---------------------------------------------------------------- 依赖 */

export interface RealityDbRow { [k: string]: unknown }

export interface RealityDeps {
  /** 现有 WorksRepo 的 correction 读写（正式 Authority） */
  readonly repo: {
    addCorrection(input: {
      projectId: string; targetKind: string; targetId: string;
      before: unknown; after: unknown; reason?: string;
      source?: string; actorId?: string; status?: string; skuId?: string; subject?: string;
    }): { correctionId: string; createdAt: string };
    listCorrections(projectId: string): readonly {
      correctionId: string; projectId: string; targetKind: string; targetId: string;
      before: unknown; after: unknown; reason: string | null; createdAt: string;
    }[];
  };
  /** qa_result 只读 + 追加 delta（通过现有 saveQa / raw 注入） */
  readonly saveDelta?: (input: {
    projectId: string; targetAssetId: string | null; finding: RealityDeltaFinding;
  }) => void;
  /** 把旧 correction 的 after_json.status 标为 SUPERSEDED（正式 Authority UPDATE） */
  readonly markSuperseded?: (correctionId: string, supersededBy: string) => void;
  readonly now?: () => string;
  readonly audit?: (event: string, payload: Record<string, unknown>) => void;
}

const TARGET_EXPRESSION = 'FOUNDER_EXPRESSION';
const TARGET_DELTA = 'REALITY_DELTA';
const nowOf = (d: RealityDeps): string => d.now?.() ?? new Date().toISOString();
const sha = (s: string): string => createHash('sha256').update(s, 'utf-8').digest('hex');

/* ---------------------------------------------------------------- 确定性理解 */

/**
 * 结构化理解：确定性规则（LOOP28 模型质量门 FAIL，不调用模型）。
 * 只提取有证据的特征，标 INFERRED / 低置信度，绝不自动 VERIFIED。
 */
const FEATURES: readonly { re: RegExp; label: string }[] = [
  { re: /座垫|座椅|坐垫|seat/i, label: '座垫' },
  { re: /条纹|黑白条|stripe/i, label: '条纹纹理' },
  { re: /车架|三角|空洞|frame/i, label: '车架结构' },
  { re: /轮|轮胎|wheel|tire/i, label: '车轮' },
  { re: /logo|标志|商标/i, label: '品牌标识' },
  { re: /纹路|纹理|texture/i, label: '纹理' },
  { re: /颜色|纯黑|color/i, label: '颜色' },
  { re: /动作|拿|握|操作/i, label: '人物动作' },
  { re: /环境|现场|干净|声音/i, label: '环境' },
];
const NEG = /(\S{1,6})(没问题|没有问题|是对的)/g;

function understand(text: string, deps: RealityDeps, scope: KnowledgeScope): RealityKnowledge {
  const negated = new Set<string>();
  for (const m of text.matchAll(NEG)) negated.add(m[1] ?? '');
  const features = FEATURES.filter((f) => f.re.test(text)).map((f) => {
    const hit = text.match(f.re)?.[0] ?? '';
    return { label: f.label, negated: [...negated].some((n) => n && (n.includes(hit) || hit.includes(n))) };
  });
  const active = features.filter((f) => !f.negated).map((f) => f.label);
  const forbid = /不要改|不能改|不得|别改|别变成/.test(text);
  const content = active.length
    ? `${active.join('、')}${forbid ? '：必须保留原始特征，不得自动修改' : '：记录为待确认的真实观察'}`
    : '未能识别明确物理特征，需人工核对';
  return {
    knowledgeType: 'AI_REALITY_DEVIATION',
    content,
    scope,
    status: 'INFERRED',
    confidence: active.length ? 0.45 : 0.2,
    version: 1,
    sourceRef: null,
    evidenceRefs: [],
    productRef: null,
    supersedes: null,
    author: 'system:deterministic-understanding',
    createdAt: nowOf(deps),
  };
}

/* ---------------------------------------------------------------- 公开 API */

/** A. 捕获 CEO/用户原始表达 → 写 human_correction（before 不可变 + after 理解） */
export function captureExpression(
  req: CaptureExpressionRequest, deps: RealityDeps, externalReview?: { actorId:string; reason:string },
): CaptureExpressionResult {
  const text = typeof req.text === 'string' ? req.text.trim() : '';
  if (!text) return { ok: false, correctionId: '', rawSha256: '', understanding: null, error: '原始表达不能为空' };
  if (!req.projectId) return { ok: false, correctionId: '', rawSha256: '', understanding: null, error: 'projectId 不能为空' };

  const raw: FounderExpressionRaw = {
    text,
    sha256: sha(text),
    source: req.source || 'unknown',
    attachments: (req.attachments ?? []).map((a) => ({ path: a.path, sha256: a.sha256 })),
    capturedAt: nowOf(deps),
    immutable: true,
  };
  const scope: KnowledgeScope = externalReview ? 'CUSTOMER' : req.productId ? 'PRODUCT' : 'FOUNDER';
  const understanding = understand(text, deps, scope);
  const enriched: RealityKnowledge = {
    ...understanding,
    sourceRef: `${raw.source}#${raw.sha256.slice(0, 12)}`,
    productRef: req.productId ?? null,
    evidenceRefs: raw.attachments.map((a) => a.sha256),
    ...(externalReview ? { content:text, status:'PENDING_VERIFICATION', knowledgeType:'HUMAN_CORRECTION', author:externalReview.actorId } : {}),
  };

  if (externalReview) {
    const prior = deps.repo.listCorrections(req.projectId).find(row =>
      row.targetKind === 'COMMERCIAL_QUALITY_REVIEW' && row.targetId === raw.sha256.slice(0,16));
    if (prior) return { ok:true,correctionId:prior.correctionId,rawSha256:raw.sha256,understanding:knowledgeOf(prior.after),error:null };
  }

  const row = deps.repo.addCorrection({
    projectId: req.projectId,
    targetKind: externalReview ? 'COMMERCIAL_QUALITY_REVIEW' : TARGET_EXPRESSION,
    targetId: raw.sha256.slice(0, 16),
    before: raw,
    after: enriched,
    reason: externalReview?.reason ?? 'Founder Reality Inbox 原始表达与确定性理解（待人工确认）',
    ...(externalReview ? { source:'CEO_EXTERNAL_REVIEW', actorId:externalReview.actorId,
      status:'PENDING_VERIFICATION',subject:'COMMERCIAL_QUALITY_REVIEW',...(req.productId ? {skuId:req.productId} : {}) } : {}),
  });
  deps.audit?.('reality.capture', { correctionId: row.correctionId, scope, sha256: raw.sha256.slice(0, 12) });
  return { ok: true, correctionId: row.correctionId, rawSha256: raw.sha256, understanding: enriched, error: null };
}

/** 从 correction 的 after_json 安全解析知识对象 */
function knowledgeOf(after: unknown): RealityKnowledge | null {
  if (!after || typeof after !== 'object') return null;
  const o = after as Record<string, unknown>;
  if (typeof o['content'] !== 'string' || typeof o['status'] !== 'string') return null;
  return o as unknown as RealityKnowledge;
}

/** D. 人工确认/修正 → 写回 human_correction（正式 Authority），支持 supersedes */
export function confirmKnowledge(req: ConfirmKnowledgeRequest, deps: RealityDeps): ConfirmKnowledgeResult {
  const actor = typeof req.actorId === 'string' ? req.actorId.trim() : '';
  if (!actor) return { ok: false, correctionId: req.correctionId, status: null, error: 'actorId 不能为空：人工确认必须由人显式提交' };

  // 通过现有 WorksRepo.listCorrections(project_id) 找目标（正式 Authority，精确项目过滤）。
  const all = deps.repo.listCorrections(req.projectId);
  const target = all.find((r) => r.correctionId === req.correctionId);
  if (!target) return { ok: false, correctionId: req.correctionId, status: null, error: 'correctionId 不存在' };
  const before = knowledgeOf(target.after);
  if (!before) return { ok: false, correctionId: req.correctionId, status: null, error: '原始理解结构损坏' };
  const raw = target.before as FounderExpressionRaw;

  if (req.decision === 'VERIFY') {
    // 显式确认 → VERIFIED（仅此路径可升级）
    const verified: RealityKnowledge = {
      ...before,
      status: 'VERIFIED',
      scope: req.scope ?? before.scope,
      version: before.version + 1,
      supersedes: req.correctionId,
      author: actor,
    };
    const newRow = deps.repo.addCorrection({
      projectId: target.projectId,
      targetKind: TARGET_EXPRESSION,
      targetId: target.targetId,
      before: raw,
      after: verified,
      reason: `人工确认 VERIFY by ${actor}（原 ${req.correctionId} 标 SUPERSEDED）`,
    });
    deps.markSuperseded?.(req.correctionId, newRow.correctionId);
    deps.audit?.('reality.confirm', { correctionId: req.correctionId, decision: 'VERIFY', actor });
    return { ok: true, correctionId: req.correctionId, status: 'VERIFIED', error: null };
  }

  if (req.decision === 'REJECT') {
    const archived: RealityKnowledge = { ...before, status: 'ARCHIVED', supersedes: req.correctionId, author: actor };
    const newRow = deps.repo.addCorrection({
      projectId: target.projectId, targetKind: TARGET_EXPRESSION, targetId: target.targetId,
      before: raw, after: archived, reason: `人工驳回 by ${actor}（原 ${req.correctionId} 标 SUPERSEDED）`,
    });
    deps.markSuperseded?.(req.correctionId, newRow.correctionId);
    deps.audit?.('reality.confirm', { correctionId: req.correctionId, decision: 'REJECT', actor });
    return { ok: true, correctionId: req.correctionId, status: 'ARCHIVED', error: null };
  }

  // NOT_THIS / REVISE → 旧理解 SUPERSEDED + 新建修正条目（保留原话，不传播错误）
  const revisedText = req.decision === 'REVISE' && req.revisionText?.trim()
    ? req.revisionText.trim()
    : (raw?.text ?? '');
  const revised = understand(revisedText, deps, req.scope ?? before.scope);
  const newKnowledge: RealityKnowledge = {
    ...revised,
    status: 'PENDING_VERIFICATION',
    version: before.version + 1,
    sourceRef: before.sourceRef,
    productRef: before.productRef,
    evidenceRefs: before.evidenceRefs,
    supersedes: req.correctionId,
    author: actor,
  };
  const newRow = deps.repo.addCorrection({
    projectId: target.projectId,
    targetKind: TARGET_EXPRESSION,
    targetId: target.targetId,
    before: raw,
    after: newKnowledge,
    reason: `人工修正 ${req.decision} by ${actor}（原理解标 SUPERSEDED，不传播）`,
  });
  deps.markSuperseded?.(req.correctionId, newRow.correctionId);
  deps.audit?.('reality.confirm', { correctionId: req.correctionId, decision: req.decision, newCorrectionId: newRow.correctionId, actor });
  return { ok: true, correctionId: req.correctionId, status: 'PENDING_VERIFICATION', newCorrectionId: newRow.correctionId, error: null };
}

/** E. 检索知识（生成链路与 UI 共用）。默认只返回最新非 SUPERSEDED/ARCHIVED 条目。 */
export function queryKnowledge(q: KnowledgeQuery, deps: RealityDeps): RealityKnowledge[] {
  const rows = deps.repo.listCorrections(q.projectId ?? '');
  const out = rows
    .filter((r) => r.targetKind === TARGET_EXPRESSION)
    .map((r) => ({ correctionId: r.correctionId, k: knowledgeOf(r.after) }))
    .filter((x): x is { correctionId: string; k: RealityKnowledge } => x.k !== null)
    .filter((x) => !q.status || x.k.status === q.status)
    .filter((x) => !q.scope || x.k.scope === q.scope)
    .filter((x) => !q.knowledgeType || x.k.knowledgeType === q.knowledgeType)
    .filter((x) => !q.productId || x.k.productRef === q.productId || x.k.productRef === null);
  // 同一 sourceRef+scope 只保留最新版本（避免 SUPERSEDED 旧条目被误用）
  const latest = new Map<string, { correctionId: string; k: RealityKnowledge }>();
  for (const x of out) {
    const key = `${x.k.sourceRef ?? x.correctionId}|${x.k.scope}`;
    const prev = latest.get(key);
    if (!prev || x.k.version > prev.k.version) latest.set(key, x);
  }
  return [...latest.values()].map((x) => ({ ...x.k, sourceRef: `${x.k.sourceRef ?? ''}@${x.correctionId}` }));
}

/** 检索已确认规则供生成链路使用（只有 VERIFIED） */
export function getVerifiedRules(q: KnowledgeQuery, deps: RealityDeps): VerifiedRule[] {
  return queryKnowledge({ ...q, status: 'VERIFIED' }, deps).map((k) => ({
    knowledgeId: (k.sourceRef ?? '').split('@').pop() ?? '',
    content: k.content,
    scope: k.scope,
    version: k.version,
    status: 'VERIFIED',
    productRef: k.productRef,
  }));
}

/** C. Reality Delta 建结构化 finding（写 qa_result 由 deps.saveDelta 完成） */
export function buildDeltaFinding(input: {
  projectId: string; realAssetId: string | null; generatedAssetId: string | null;
  meanAbsDiff?: number | null | undefined; region?: string | null | undefined; note?: string | undefined; lineageVerified: boolean;
}, deps: RealityDeps): RealityDeltaFinding {
  const id = `delta_${randomUUID().replace(/-/g, '').slice(0, 12)}`;
  const undetermined = !input.lineageVerified || input.realAssetId == null;
  const finding: RealityDeltaFinding = {
    deltaId: id,
    kind: undetermined ? 'NOT_DETERMINED' : 'AI_REALITY_DEVIATION',
    region: input.region ?? null,
    realRef: input.realAssetId,
    generatedRef: input.generatedAssetId,
    meanAbsDiff: input.meanAbsDiff ?? null,
    note: undetermined
      ? '数据血缘或真实参考缺失，无法判定商品偏差（NOT_DETERMINED）'
      : (input.note ?? '基于对齐区域的结构化差异分析'),
    status: undetermined ? 'INFERRED' : 'PENDING_VERIFICATION',
    createdAt: nowOf(deps),
  };
  if (deps.saveDelta) deps.saveDelta({ projectId: input.projectId, targetAssetId: input.generatedAssetId, finding });
  deps.audit?.('reality.delta', { deltaId: id, kind: finding.kind, lineageVerified: input.lineageVerified });
  return finding;
}

/** 测试用依赖（内存，仅测试脚本使用，不是第二套业务数据库） */
export function createMemoryDeps(): RealityDeps {
  const store: {
    correctionId: string; projectId: string; targetKind: string; targetId: string;
    before: unknown; after: unknown; reason: string | null; createdAt: string;
  }[] = [];
  const deltas: RealityDeltaFinding[] = [];
  return {
    repo: {
      addCorrection(input) {
        const row = {
          correctionId: `cor_${randomUUID().replace(/-/g, '').slice(0, 12)}`,
          projectId: input.projectId, targetKind: input.targetKind, targetId: input.targetId,
          before: input.before, after: input.after, reason: input.reason ?? null,
          createdAt: new Date().toISOString(),
        };
        store.push(row);
        return row;
      },
      listCorrections(projectId) {
        return store.filter((r) => !projectId || r.projectId === projectId).map((r) => ({ ...r }));
      },
    },
    saveDelta({ finding }) { deltas.push(finding); },
    markSuperseded(correctionId, supersededBy) {
      const row = store.find((r) => r.correctionId === correctionId);
      if (row && row.after && typeof row.after === 'object') {
        row.after = { ...(row.after as Record<string, unknown>), status: 'SUPERSEDED', supersededBy };
      }
    },
    now: () => new Date().toISOString(),
    audit: () => undefined,
  };
}
