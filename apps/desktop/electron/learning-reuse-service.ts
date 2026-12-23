/**
 * CODEX_LOOP_01 · 学习复用服务（P0-C）。
 *
 * 铁律：
 * - 不新建第二套学习引擎。只从既有的 human_correction / reusable_learning 行读取，
 *   筛出「真实用户来源 + 已生效」的规则，输出到下一次任务的 prompt / Shot Contract。
 * - 来源真实性：只有 source=UI 且 actorId 非空的行才算 HUMAN；PI 建议 / 测试构造 /
 *   系统审核一律排除，绝不把 AI 自己的建议标记为 HUMAN。
 * - 客户/SKU 严格隔离：PRIVATE 规则只对同 workspace + customer + sku 生效；
 *   GENERAL 规则只对同 workspace 生效。不同 SKU 不串用。
 * - 时间顺序：新规则替代旧规则（同 subject 只保留最新生效行）；
 *   status=SUPERSEDED/REVOKED/ARCHIVED 的行不参与。
 * - applied_rule_ids 由本服务返回，由调用方写入 generation_request.paramsJson 审计字段。
 */

export type CorrectionSource = 'UI' | 'CEO_EXTERNAL_REVIEW' | 'PI_SUGGESTION' | 'SYSTEM_REVIEW' | 'TEST_FIXTURE' | 'TEST_SIMULATED' | 'UNKNOWN';
export type CorrectionStatus = 'ACTIVE' | 'SUPERSEDED' | 'REVOKED' | 'ARCHIVED' | 'PENDING_VERIFICATION';

export interface CorrectionInput {
  readonly correctionId: string;
  readonly projectId: string;
  readonly workspaceId: string;
  readonly customerId: string;
  readonly skuId: string | null;
  readonly source: CorrectionSource;
  readonly actorId: string | null;
  readonly status: CorrectionStatus;
  readonly subject: string;
  readonly rule: string;
  readonly createdAt: string;
}

export interface ReusableLearningInput {
  readonly learningId: string;
  readonly workspaceId: string;
  readonly customerId: string;
  readonly scope: 'PRIVATE' | 'GENERAL';
  readonly kind: string;
  readonly rule: string;
  readonly createdAt: string;
}

export interface AppliedRule {
  readonly ruleId: string;
  readonly origin: 'HUMAN_CORRECTION' | 'REUSABLE_LEARNING' | 'DEFECT_MEMORY';
  readonly subject: string;
  readonly rule: string;
  readonly createdAt: string;
}

export interface LearningReuseResult {
  readonly applied_rule_ids: readonly string[];
  readonly rules: readonly AppliedRule[];
  readonly promptConstraints: string;
  readonly excluded: readonly { id: string; reason: string }[];
}

/** 只接受真实 UI 用户来源 + 生效状态；其余明确排除并给出原因。 */
export function isGenuineHumanRule(row: CorrectionInput): boolean {
  if (row.source !== 'UI') return false;
  if (!row.actorId || !row.actorId.trim()) return false;
  if (row.status !== 'ACTIVE') return false;
  return true;
}

function exclusionReason(row: CorrectionInput): string | null {
  if (row.source !== 'UI') return `source=${row.source} 非真实用户`;
  if (!row.actorId?.trim()) return 'actorId 为空，无法追溯用户';
  if (row.status !== 'ACTIVE') return `status=${row.status} 非生效`;
  return null;
}

/**
 * 下一次任务的规则解析。返回 applied_rule_ids 与可注入 prompt 的约束文本。
 * scope: { workspaceId, customerId, skuId } 必须与任务本身一致，杜绝跨客户/跨 SKU 串用。
 */
export function resolveRulesForNextTask(input: {
  readonly workspaceId: string;
  readonly customerId: string;
  readonly skuId: string | null;
  readonly corrections: readonly CorrectionInput[];
  readonly learnings: readonly ReusableLearningInput[];
}): LearningReuseResult {
  const excluded: { id: string; reason: string }[] = [];
  const candidates: AppliedRule[] = [];

  // 同 subject 只保留最新生效规则（新事实替代旧规则）。
  const bySubject = new Map<string, CorrectionInput>();
  for (const row of input.corrections) {
    const reason = exclusionReason(row);
    if (reason) { excluded.push({ id: row.correctionId, reason }); continue; }
    if (row.workspaceId !== input.workspaceId || row.customerId !== input.customerId) {
      excluded.push({ id: row.correctionId, reason: '跨 workspace/customer，已隔离' });
      continue;
    }
    // PRIVATE（skuId 非空）只对同 SKU 生效；全局规则（skuId=null）对所有 SKU 生效。
    if (row.skuId !== null && row.skuId !== input.skuId) {
      excluded.push({ id: row.correctionId, reason: '跨 SKU，已隔离' });
      continue;
    }
    const prev = bySubject.get(row.subject);
    if (!prev || row.createdAt > prev.createdAt) bySubject.set(row.subject, row);
  }
  for (const row of bySubject.values()) {
    candidates.push({
      ruleId: row.correctionId, origin: 'HUMAN_CORRECTION',
      subject: row.subject, rule: row.rule, createdAt: row.createdAt,
    });
  }

  const seenLearning = new Set<string>();
  for (const l of input.learnings) {
    if (l.workspaceId !== input.workspaceId) {
      excluded.push({ id: l.learningId, reason: '跨 workspace，已隔离' });
      continue;
    }
    if (l.scope === 'PRIVATE' && l.customerId !== input.customerId) {
      excluded.push({ id: l.learningId, reason: 'PRIVATE 跨客户，已隔离' });
      continue;
    }
    if (seenLearning.has(l.kind)) continue;
    seenLearning.add(l.kind);
    candidates.push({
      ruleId: l.learningId, origin: 'REUSABLE_LEARNING',
      subject: l.kind, rule: l.rule, createdAt: l.createdAt,
    });
  }

  candidates.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  const promptConstraints = candidates.length
    ? `[Applied Learning Rules — apply to this task]\n${candidates.map((r, i) => `${i + 1}. (${r.subject}) ${r.rule}`).join('\n')}`
    : '';

  return {
    applied_rule_ids: candidates.map((r) => r.ruleId),
    rules: candidates,
    promptConstraints,
    excluded,
  };
}

/** 把 applied_rule_ids 序列化进 generation_request.paramsJson 的审计字段。 */
export function withAppliedRules(paramsJson: string, appliedRuleIds: readonly string[]): string {
  let base: Record<string, unknown> = {};
  try {
    const parsed = JSON.parse(paramsJson || '{}') as Record<string, unknown>;
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) base = parsed;
  } catch {
    base = {};
  }
  return JSON.stringify({ ...base, applied_rule_ids: [...appliedRuleIds] });
}

/** 从 paramsJson 读回 applied_rule_ids（用于验证重启后仍有效）。 */
export function readAppliedRules(paramsJson: string): readonly string[] {
  try {
    const parsed = JSON.parse(paramsJson || '{}') as { applied_rule_ids?: unknown };
    if (Array.isArray(parsed?.applied_rule_ids)) {
      return parsed.applied_rule_ids.filter((x): x is string => typeof x === 'string');
    }
  } catch {
    // 空/损坏 JSON → 无规则，不伪造。
  }
  return [];
}
