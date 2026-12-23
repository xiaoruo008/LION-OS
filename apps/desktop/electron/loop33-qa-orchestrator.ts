/**
 * LOOP33 统一 QA 编排层。
 *
 * 所有真实生产路线共用同一判定真源，不再让 comfyui:fidelity 单独持有「强制门」。
 * 纪律：明确偏差必须 REJECT；证据不足 NOT_DETERMINED；人工判断 NEEDS_HUMAN；
 * 运行时不可用 BLOCKED；非 PASS 一律不得成为正式合格交付物。
 *
 * 纯函数，无 IO / 无数据库依赖，可独立单测。
 */

export type QaRoute =
  | 'FIDELITY_COMPOSITE'
  | 'AI_IMAGE'
  | 'AI_VIDEO'
  | 'TIMELINE_RENDER'
  | 'REAL_FOOTAGE'
  | 'AI_ASSISTED'
  | 'VOICE'
  | 'EXPORT';

export type QaVerdict = 'PASS' | 'REJECT' | 'NEEDS_HUMAN' | 'NOT_DETERMINED' | 'BLOCKED';

export type DeltaCandidate =
  | 'REAL_TRACE'
  | 'PRODUCT_VARIATION'
  | 'PHYSICAL_DEFECT'
  | 'CAPTURE_ARTIFACT'
  | 'AI_REALITY_DEVIATION'
  | 'HUMAN_CORRECTION';

export interface QaCheck {
  readonly name: string;
  readonly ok: boolean;
  readonly evidence: string | null;
  readonly severity: 'BLOCKING' | 'REVIEW' | 'INFO';
}

export interface QaGateInput {
  readonly route: QaRoute;
  readonly runtimeAvailable: boolean;
  readonly qaExecuted: boolean;
  readonly checks: readonly QaCheck[];
  readonly meanAbsDiff: number | null;
  readonly candidate: DeltaCandidate | null;
  readonly ruleCount: number;
  readonly lineageVerified: boolean;
  readonly humanApproved: boolean;
}

export interface QaGateResult {
  readonly verdict: QaVerdict;
  readonly reason: string;
  readonly route: QaRoute;
  readonly failedChecks: readonly string[];
  readonly missingChecks: readonly string[];
  readonly ruleSignature: string;
  readonly enforced: true;
}

export const REJECT_DIFF_THRESHOLD = 12;
export const REVIEW_DIFF_THRESHOLD = 5;

/** 不同生产方式使用不同质量检查方法；缺少必需检查即为证据不足。 */
const REQUIRED_CHECKS: Readonly<Record<QaRoute, readonly string[]>> = {
  FIDELITY_COMPOSITE: ['reference_available', 'product_mask', 'alpha_subject_diff', 'asset_hash'],
  AI_IMAGE: ['prompt_scope', 'reference_available', 'product_mask', 'asset_hash'],
  AI_VIDEO: ['shot_plan', 'frame_sample', 'motion_check', 'output_hash'],
  TIMELINE_RENDER: ['ffprobe_decode', 'duration_match', 'output_hash'],
  REAL_FOOTAGE: ['original_preserved', 'capture_metadata', 'sha256', 'consent'],
  AI_ASSISTED: ['source_asset', 'edit_log', 'output_hash'],
  VOICE: ['script_scope', 'audio_decode', 'duration'],
  EXPORT: ['qa_passed', 'asset_hash', 'customer_scope'],
};

export function requiredChecks(route: QaRoute): readonly string[] {
  return REQUIRED_CHECKS[route];
}

export function orchestrateQa(input: QaGateInput): QaGateResult {
  const required = REQUIRED_CHECKS[input.route];
  const names = new Set(input.checks.map((c) => c.name));
  const missingChecks = required.filter((n) => !names.has(n));
  const failedChecks = input.checks.filter((c) => !c.ok).map((c) => c.name);
  const ruleSignature = `${input.route}:rules=${input.ruleCount}:lineage=${input.lineageVerified ? 1 : 0}:${input.candidate ?? 'none'}`;
  const base = {
    route: input.route,
    failedChecks,
    missingChecks,
    ruleSignature,
    enforced: true as const,
  };
  const done = (verdict: QaVerdict, reason: string): QaGateResult => ({ ...base, verdict, reason });

  // 1. 运行时不可用：门没有真正执行，不能宣称 PASS。
  if (!input.runtimeAvailable) {
    return done('BLOCKED', '生产运行时或依赖工具不可用，本次 QA 门未执行');
  }
  // 2. QA 未执行：结果未确定。
  if (!input.qaExecuted) {
    return done('NOT_DETERMINED', '质量检查未执行，禁止 AI 自判通过');
  }
  // 3. 明确的现实偏差是硬证据，优先拒绝，不受规则数 / 血缘状态影响。
  if (input.candidate === 'AI_REALITY_DEVIATION'
      || (input.meanAbsDiff !== null && input.meanAbsDiff >= REJECT_DIFF_THRESHOLD)) {
    return done('REJECT',
      `商品主体平均绝对差 ${(input.meanAbsDiff ?? 0).toFixed(2)} 达到拒绝阈值 ${REJECT_DIFF_THRESHOLD}，疑似 AI 现实偏差`);
  }
  // 4. 阻断级检查失败：有明确失败证据，直接拒绝。
  const blockingFailures = input.checks.filter((c) => !c.ok && c.severity === 'BLOCKING');
  if (blockingFailures.length > 0) {
    return done('REJECT', `阻断级检查未通过：${blockingFailures.map((c) => c.name).join(', ')}`);
  }
  // 5. 证据不足：必需检查缺失 / 血缘未验证 / 无适用已验证规则。
  if (missingChecks.length > 0) {
    return done('NOT_DETERMINED', `缺少必需质量检查证据：${missingChecks.join(', ')}`);
  }
  if (!input.lineageVerified) {
    return done('NOT_DETERMINED', '真实参考与产物血缘未验证，来源无法确认');
  }
  if (input.ruleCount <= 0) {
    return done('NOT_DETERMINED', '没有已验证的适用保真规则，经验未被复用，禁止自动判定通过');
  }
  // 6. 需要人类判断的候选类型 / 差异区间。
  const needsHumanCandidate = input.candidate !== null
    && ['PRODUCT_VARIATION', 'PHYSICAL_DEFECT', 'CAPTURE_ARTIFACT', 'HUMAN_CORRECTION'].includes(input.candidate);
  if (needsHumanCandidate
      || (input.meanAbsDiff !== null && input.meanAbsDiff >= REVIEW_DIFF_THRESHOLD)) {
    return done('NEEDS_HUMAN', `差异 ${(input.meanAbsDiff ?? 0).toFixed(2)} 或候选类型 ${input.candidate ?? '未知'} 需要人工复核`);
  }
  const reviewFailures = input.checks.filter((c) => !c.ok && c.severity === 'REVIEW');
  if (reviewFailures.length > 0 && !input.humanApproved) {
    return done('NEEDS_HUMAN', `复核级检查未通过：${reviewFailures.map((c) => c.name).join(', ')}`);
  }
  // 7. 全部证据齐备、无偏差硬证据、规则与血缘成立，才允许 PASS。
  return done('PASS', `全部 ${required.length} 项必需检查通过，规则与血缘已验证，商品主体差异在保真范围内`);
}

/** 非 PASS 一律不得进入正式资产库 / 交付目录。 */
export function mayPublish(verdict: QaVerdict): boolean {
  return verdict === 'PASS';
}
