/**
 * LOOP32 产品内规则 QA 门（纯函数，可独立单测）。
 *
 * 纪律：
 * - 没有 VERIFIED 保真规则，AI 不得自判商品保真通过（经验必须真实复用）。
 * - 血缘或真实参考不确定，一律 NOT_DETERMINED，禁止自动升级 SUCCEEDED。
 * - 商品主体差异超阈值直接 REJECT；只有低差异 + 规则复用才允许 PASS。
 * - 本函数只产生结论，不写库；结论由 comfyui:fidelity 落到 qa_result 与 knowledge_audit。
 */

export type QaVerdict = 'PASS' | 'REJECT' | 'NEEDS_HUMAN' | 'NOT_DETERMINED' | 'BLOCKED';

export interface FidelityQaGateInput {
  readonly ruleCount: number;
  readonly ruleSignature: string;
  readonly meanAbsDiff: number | null;
  readonly candidate: string | null;
  readonly lineageVerified: boolean;
  readonly referenceAvailable: boolean;
  readonly qaExecuted: boolean;
}

export interface FidelityQaGateResult {
  readonly verdict: QaVerdict;
  readonly reason: string;
  readonly ruleSignature: string;
  readonly meanAbsDiff: number | null;
  readonly enforced: true;
}

export const REALITY_DELTA_REJECT_THRESHOLD = 12;
export const REALITY_DELTA_REVIEW_THRESHOLD = 5;

export function evaluateFidelityQaGate(input: FidelityQaGateInput): FidelityQaGateResult {
  const base = {
    ruleSignature: input.ruleSignature,
    meanAbsDiff: input.meanAbsDiff,
    enforced: true as const,
  };
  if (!input.qaExecuted || !input.referenceAvailable || input.meanAbsDiff === null) {
    return {
      ...base,
      verdict: 'NOT_DETERMINED',
      reason: '真实参考或差异度量不可用；商品差异未确定，AI 不得自判通过',
    };
  }
  const diff = input.meanAbsDiff.toFixed(2);
  // 独立 QA B3：明确的商品主体偏差是硬证据，优先拒绝，不受血缘/规则状态影响，
  // 否则「血缘未建立」会让篡改产物反而以 NOT_DETERMINED 蒙混过关。
  if (input.candidate === 'AI_REALITY_DEVIATION' || input.meanAbsDiff >= REALITY_DELTA_REJECT_THRESHOLD) {
    return {
      ...base,
      verdict: 'REJECT',
      reason: `商品主体平均绝对差 ${diff} 超过拒绝阈值 ${REALITY_DELTA_REJECT_THRESHOLD}，疑似 AI 现实偏差`,
    };
  }
  if (input.ruleCount <= 0) {
    return {
      ...base,
      verdict: 'NOT_DETERMINED',
      reason: '没有 VERIFIED 保真规则，经验未被复用，禁止自动判定商品保真通过',
    };
  }
  if (!input.lineageVerified) {
    return {
      ...base,
      verdict: 'NOT_DETERMINED',
      reason: '真实参考与产物血缘未验证，按 NOT_DETERMINED 处理',
    };
  }
  if (input.candidate === 'PRODUCT_VARIATION' || input.meanAbsDiff >= REALITY_DELTA_REVIEW_THRESHOLD) {
    return {
      ...base,
      verdict: 'NEEDS_HUMAN',
      reason: `商品主体存在可见差异（${diff}），需人工复核后方可采用`,
    };
  }
  return {
    ...base,
    verdict: 'PASS',
    reason: `规则 ${input.ruleSignature} 已复用，商品主体差异 ${diff} 在保真范围内`,
  };
}
