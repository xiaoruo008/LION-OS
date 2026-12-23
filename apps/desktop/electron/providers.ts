/**
 * 图片 / 视频生成 Provider 注册表。
 *
 * 硬规则（LOOP08 §14）：
 * - paid_spend 默认 0。没有明确预算批准不得触发任何非零付费生成。
 * - 不因存在 API Key 就默认授权付费。
 * - 没有合法 Provider 时，绝不把 FFmpeg 图片轮播当作"UGC 视频生成成功"。
 * - 价格字段若未核实，必须为 null 并标注，不得编造。
 */

import { audit } from './paths.ts';
import { loadProbes } from './secrets.ts';

export type CredentialStatus = 'CONFIGURED' | 'NOT_CONFIGURED' | 'INVALID';
export type HealthStatus = 'UNKNOWN' | 'REACHABLE' | 'UNREACHABLE' | 'NOT_ATTEMPTED';

export interface ProviderEntry {
  providerId: string;
  label: string;
  modelId: string;
  apiVersion: string;
  capability: 'IMAGE' | 'VIDEO' | 'IMAGE_TO_VIDEO' | 'UGC';
  inputSchema: Record<string, string>;
  outputSchema: Record<string, string>;
  referenceImageSupport: boolean;
  productConsistency: 'CLAIMED' | 'UNVERIFIED' | 'NOT_SUPPORTED';
  ugcCapability: boolean;
  resolutions: string[];
  durations: string[];
  /** 单价。未核实时为 null —— 不得猜测。 */
  price: { amount: number | null; unit: string | null; currency: string | null; verified: boolean };
  watermarkPolicy: string;
  commercialTerms: string;
  aiDisclosureRequired: boolean;
  credentialStatus: CredentialStatus;
  credentialEnv: string;
  healthStatus: HealthStatus;
  healthDetail: string;
  notes: string;
}

function cred(env: string): CredentialStatus {
  const v = process.env[env];
  return v && v.trim().length > 8 ? 'CONFIGURED' : 'NOT_CONFIGURED';
}

export function providerMatrix(): ProviderEntry[] {
  return [
    {
      providerId: 'moyu-seedance',
      label: 'Moyu Seedance',
      modelId: 'doubao-seedance-2-5-260628',
      apiVersion: 'v1',
      capability: 'VIDEO',
      inputSchema: {
        model: 'string',
        prompt: 'string',
        'metadata.content[]': 'array<text|video_url|image_url>',
        'metadata.ratio': 'string (9:16)',
        'metadata.duration': 'number (4-15)',
        'metadata.resolution': 'string (720p)',
        'metadata.generate_audio': 'boolean',
        'metadata.omni_reference_task_type': 'reference',
      },
      outputSchema: { id: 'string (task_id)', status: 'string', video_url: 'string?' },
      referenceImageSupport: true,
      productConsistency: 'UNVERIFIED',
      ugcCapability: true,
      resolutions: ['720p'],
      durations: ['4', '15'],
      price: { amount: null, unit: null, currency: null, verified: false },
      watermarkPolicy: 'Provider 强制水印不得擦除；实际水印状态需在真实输出上核实。',
      commercialTerms: '需在 Moyu 账户条款内确认商业使用许可；未核实前不得用于交付。',
      aiDisclosureRequired: true,
      credentialStatus: cred('MOYU_API_TOKEN'),
      credentialEnv: 'MOYU_API_TOKEN',
      healthStatus: 'NOT_ATTEMPTED',
      healthDetail: '由 Seedance Studio 页的「审计凭证」发起真实探测。',
      notes:
        'Base URL https://www.moyu.info 已验证可达；未带令牌调用 /v1/video/generations 返回 401 未提供令牌。请求体结构按 LOOP10 任务书构造，尚未获得成功响应样本。',
    },
    {
      providerId: 'runway',
      label: 'Runway',
      modelId: 'gen4_image_to_video',
      apiVersion: 'v1',
      capability: 'IMAGE_TO_VIDEO',
      inputSchema: {
        promptImage: 'string (URL or base64)',
        promptText: 'string',
        ratio: 'string (e.g. 720:1280)',
        duration: 'number (seconds)',
        seed: 'number?',
      },
      outputSchema: { taskId: 'string', status: 'PENDING|RUNNING|SUCCEEDED|FAILED', output: 'string[] (URL)' },
      referenceImageSupport: true,
      productConsistency: 'CLAIMED',
      ugcCapability: true,
      resolutions: ['720x1280', '1080x1920', '1280x720'],
      durations: ['5', '10'],
      price: { amount: null, unit: null, currency: null, verified: false },
      watermarkPolicy:
        '取决于套餐与账户层级；免费/试用层通常带水印。必须在 Dry Run 阶段确认，禁止用裁切或遮盖去水印。',
      commercialTerms: '需在账户条款内确认商业使用许可；未核实前不得用于交付。',
      aiDisclosureRequired: true,
      credentialStatus: cred('RUNWAY_API_KEY'),
      credentialEnv: 'RUNWAY_API_KEY',
      healthStatus: 'NOT_ATTEMPTED',
      healthDetail: '未发起请求：无凭证。',
      notes: 'Product UGC 需单独确认模型可用性与账户权限。',
    },
    {
      providerId: 'tiktok-symphony',
      label: 'TikTok Symphony',
      modelId: 'symphony-creative',
      apiVersion: 'unverified',
      capability: 'UGC',
      inputSchema: { productImage: 'string', script: 'string', avatarId: 'string?' },
      outputSchema: { jobId: 'string', status: 'string', output: 'string[]' },
      referenceImageSupport: true,
      productConsistency: 'UNVERIFIED',
      ugcCapability: true,
      resolutions: ['1080x1920'],
      durations: ['variable'],
      price: { amount: null, unit: null, currency: null, verified: false },
      watermarkPolicy:
        'TikTok 对 AI 生成内容有强制标识要求。标识属于平台合规要求，不得擦除。',
      commercialTerms: '需要通过 TikTok 商务渠道开通；本轮无任何授权。',
      aiDisclosureRequired: true,
      credentialStatus: cred('TIKTOK_SYMPHONY_TOKEN'),
      credentialEnv: 'TIKTOK_SYMPHONY_TOKEN',
      healthStatus: 'NOT_ATTEMPTED',
      healthDetail: '未发起请求：无凭证。',
      notes: '仅在 AI 标识与输出政策符合目标市场时才可使用。',
    },
    {
      providerId: 'openai-images',
      label: 'OpenAI Images',
      modelId: 'gpt-image-1',
      apiVersion: 'v1',
      capability: 'IMAGE',
      inputSchema: { prompt: 'string', size: 'string', n: 'number' },
      outputSchema: { created: 'number', data: 'array<{b64_json|url}>' },
      referenceImageSupport: true,
      productConsistency: 'UNVERIFIED',
      ugcCapability: false,
      resolutions: ['1024x1024', '1024x1536', '1536x1024'],
      durations: [],
      price: { amount: null, unit: null, currency: null, verified: false },
      watermarkPolicy: 'API 输出无强制水印；需遵守使用政策与 AI 披露要求。',
      commercialTerms: '需确认账户商业使用条款。',
      aiDisclosureRequired: true,
      credentialStatus: cred('OPENAI_API_KEY'),
      credentialEnv: 'OPENAI_API_KEY',
      healthStatus: 'NOT_ATTEMPTED',
      healthDetail: '未发起请求：无凭证。',
      notes: '仅图片。不能当作视频生成 Provider。',
    },
  ];
}

export interface DryRunEstimate {
  providerId: string;
  modelId: string;
  requestUnits: number;
  estimatedCost: number | null;
  currency: string | null;
  priceVerified: boolean;
  budgetApproved: boolean;
  canExecute: boolean;
  blockers: string[];
  summary: string;
}

export function dryRun(providerId: string, units: number): DryRunEstimate {
  const p = providerMatrix().find((x) => x.providerId === providerId);
  if (!p) {
    return {
      providerId,
      modelId: 'UNAVAILABLE',
      requestUnits: units,
      estimatedCost: null,
      currency: null,
      priceVerified: false,
      budgetApproved: false,
      canExecute: false,
      blockers: [`未知 provider：${providerId}`],
      summary: 'Provider 不在注册表中。',
    };
  }

  const blockers: string[] = [];
  if (p.credentialStatus !== 'CONFIGURED') {
    blockers.push(`缺少凭证 ${p.credentialEnv}（当前状态 ${p.credentialStatus}）`);
  } else {
    // 有值 ≠ 服务端认。探测过且被判无效，必须作为阻塞项，不能悄悄放行。
    const probe = loadProbes()[p.credentialEnv];
    if (probe && probe.status === 'INVALID') {
      blockers.push(
        `凭证 ${p.credentialEnv} 被服务端拒绝（HTTP ${probe.httpStatus ?? 'N/A'}）：${probe.detail}`,
      );
    }
  }
  if (!p.price.verified || p.price.amount === null) {
    blockers.push('单价未核实 —— 无法给出可信成本估算');
  }
  const budgetApproved = process.env.LIONOS_BUDGET_APPROVED === '1';
  if (!budgetApproved) {
    blockers.push('未获得预算批准（LIONOS_BUDGET_APPROVED 未设为 1），paid_spend 必须保持 0');
  }

  const estimatedCost =
    p.price.amount !== null && p.price.verified ? Math.round(p.price.amount * units * 100) / 100 : null;

  audit('provider.dryrun', {
    providerId,
    units,
    credentialStatus: p.credentialStatus,
    budgetApproved,
    canExecute: blockers.length === 0,
  });

  return {
    providerId,
    modelId: p.modelId,
    requestUnits: units,
    estimatedCost,
    currency: p.price.currency,
    priceVerified: p.price.verified,
    budgetApproved,
    canExecute: blockers.length === 0,
    blockers,
    summary:
      blockers.length === 0
        ? '凭证与预算齐备，可执行（仍需人工确认本次调用）。'
        : `不可执行：${blockers.length} 项阻塞。`,
  };
}

/** 计费闸门。任何付费调用都必须先过这里。 */
export function assertPaidSpendAllowed(providerId: string, units: number): DryRunEstimate {
  const est = dryRun(providerId, units);
  if (!est.canExecute) {
    audit('provider.blocked', { providerId, blockers: est.blockers });
  }
  return est;
}
