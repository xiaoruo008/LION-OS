/**
 * 文本推理 Provider 注册表（LLM）。
 *
 * 与 providers.ts 分开的原因：
 * - providers.ts 的 capability 只有 IMAGE / VIDEO / IMAGE_TO_VIDEO / UGC，是"出像素"的层。
 * - LLM 不出像素，它服务的是 Brief 文案 / 分析摘要 / 结构化抽取，语义不同，混在一个
 *   矩阵里会让"渲染层能不能花钱"的判断变模糊。
 *
 * 硬规则同 providers.ts：
 * - 单价未核实 → price 必须为 null 且 verified=false，不得编造。
 * - 无预算批准 → canExecute=false，绝不发起真实调用。
 * - 本模块不发起任何网络请求。连通性由独立探针在获授权后单独验证。
 */

import { credentialSlot, loadProbes, type CredentialSlot } from './secrets.ts';

export interface LlmProviderEntry {
  readonly providerId: string;
  readonly label: string;
  readonly baseUrl: string;
  /** 官方模型标识。未用 /models 核实前不得用于真实请求。 */
  readonly modelId: string;
  readonly modelIdVerified: boolean;
  /** 用户侧声明的版本，与 modelId 分开记，避免把"版本号"当"模型串"用。 */
  readonly declaredVersion: string;
  readonly capability: readonly ('TEXT' | 'VISION' | 'JSON_MODE' | 'TOOL_CALLING')[];
  readonly price: {
    readonly amount: number | null;
    readonly unit: string | null;
    readonly currency: string | null;
    readonly verified: boolean;
  };
  readonly credentialEnv: string;
  readonly credential: CredentialSlot;
  readonly notes: string;
}

export function llmProviderMatrix(): LlmProviderEntry[] {
  return [
    {
      providerId: 'deepseek',
      label: 'DeepSeek（经 Moyu 网关）',
      // FINAL LOOP §4.1：DeepSeek 唯一认可路径 = LION OS -> Moyu API -> DeepSeek 模型。
      // 禁止直连 api.deepseek.com，禁止第三方中转。
      baseUrl: 'https://www.moyu.info',
      // 2026-11-28 GET https://www.moyu.info/v1/models 实测：DEEPSEEK_API_KEY(fingerprint
      // e23375b7f657) 返回 200，账号可见 deepseek-v4-flash / DeepSeek-V4.1-flash / glm-5.3-prime。
      // 同日经 POST /v1/chat/completions 真实调用 DeepSeek-V4.1-flash 返回 200（见
      // reports/final-loop/evidence/DEEPSEEK_MOYU_CALL.json），modelId 已核实。
      modelId: 'DeepSeek-V4.1-flash',
      modelIdVerified: true,
      declaredVersion: 'V4.1-flash（Moyu /v1/models 实测可见 + 真实调用 200）',
      capability: ['TEXT', 'JSON_MODE'],
      // 单价以 Moyu 账单为准；未在账单样本中反推出每 token 单价前保持 null/unverified，
      // 不用官方价目冒充 Moyu 结算价。
      price: { amount: null, unit: null, currency: null, verified: false },
      credentialEnv: 'DEEPSEEK_API_KEY',
      credential: credentialSlot('DEEPSEEK_API_KEY'),
      notes:
        '唯一认可接入路径：LION OS -> https://www.moyu.info -> DeepSeek-V4.1-flash。' +
        '禁止直连 api.deepseek.com。凭证是 Moyu 网关签发的 sk- 令牌，不是 DeepSeek 官方 key。' +
        '接入落点：Creative Brief 文案层 / 内容策略（LLM 只在骨架上填文案，不决定真实性约束）。',
    },
  ];
}

export interface LlmDryRun {
  readonly providerId: string;
  readonly modelId: string;
  readonly requestUnits: number;
  readonly credentialStatus: string;
  readonly priceVerified: boolean;
  readonly budgetApproved: boolean;
  readonly canExecute: boolean;
  readonly blockers: readonly string[];
  readonly summary: string;
}

/** 计费闸门，与 provider.dryRun 同构。不联网、不写库。 */
export function llmDryRun(providerId: string, units: number): LlmDryRun {
  const p = llmProviderMatrix().find((x) => x.providerId === providerId);
  if (!p) {
    return {
      providerId,
      modelId: 'UNAVAILABLE',
      requestUnits: units,
      credentialStatus: 'NOT_CONFIGURED',
      priceVerified: false,
      budgetApproved: false,
      canExecute: false,
      blockers: [`未知 LLM provider：${providerId}`],
      summary: 'Provider 不在注册表中。',
    };
  }

  const blockers: string[] = [];
  if (p.credential.status !== 'CONFIGURED') {
    blockers.push(`缺少凭证 ${p.credentialEnv}（当前状态 ${p.credential.status}）`);
  } else {
    const probe = loadProbes()[p.credentialEnv];
    if (probe && probe.status === 'INVALID') {
      blockers.push(
        `凭证 ${p.credentialEnv} 被服务端拒绝（HTTP ${probe.httpStatus ?? 'N/A'}）：${probe.detail}`,
      );
    }
  }
  if (!p.modelIdVerified) {
    blockers.push(`模型标识 ${p.modelId} 未经 /models 核实，不得用于真实请求`);
  }
  if (!p.price.verified || p.price.amount === null) {
    blockers.push('单价未核实 —— 无法给出可信成本估算');
  }
  const budgetApproved = process.env.LIONOS_BUDGET_APPROVED === '1';
  if (!budgetApproved) {
    blockers.push('未获得预算批准（LIONOS_BUDGET_APPROVED 未设为 1），不得产生任何调用');
  }

  return {
    providerId: p.providerId,
    modelId: p.modelId,
    requestUnits: units,
    credentialStatus: p.credential.status,
    priceVerified: p.price.verified,
    budgetApproved,
    canExecute: blockers.length === 0,
    blockers,
    summary:
      blockers.length === 0
        ? '凭证、模型标识、单价、预算齐备，可执行（仍需人工确认本次调用）。'
        : `不可执行：${blockers.length} 项阻塞。`,
  };
}
