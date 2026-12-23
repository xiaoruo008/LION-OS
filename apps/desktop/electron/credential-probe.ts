/**
 * 凭证真实可用性探测。
 *
 * 只调"读模型列表"这类**零计费**元数据端点：
 *   - 魔芋   GET https://www.moyu.info/v1/models
 *   - OpenAI GET https://api.openai.com/v1/models
 *   - DeepSeek GET https://www.moyu.info/v1/models（FINAL LOOP §4.1：DeepSeek 只经 Moyu 网关，
 *     禁止直连 api.deepseek.com；同一端点、同一 sk- 令牌，仅模型可见性不同）
 *
 * 绝不调生成端点，绝不产生推理费用。
 * 结果写进 credentials-probe.json（%LOCALAPPDATA%\LIONOS），只存状态与服务端原话。
 *
 * 为什么必须有这一层：
 * "有值" 和 "服务端认" 是两件事。只看 env 非空就显示"已配置"，
 * 会让人以为接好了，实际第一次真跑才发现 401。本机实测三个 key 全部 401，
 * 就是这一层的价值。
 */

import { credentialSlot, recordProbe, type ProbeRecord, type ProbeStatus } from './secrets.ts';

interface ProbeTarget {
  readonly env: string;
  readonly endpoint: string;
  readonly label: string;
}

const TARGETS: readonly ProbeTarget[] = [
  { env: 'MOYU_API_TOKEN', endpoint: 'https://www.moyu.info/v1/models', label: '魔芋 AI' },
  { env: 'OPENAI_API_KEY', endpoint: 'https://api.openai.com/v1/models', label: '图片生成' },
  { env: 'DEEPSEEK_API_KEY', endpoint: 'https://www.moyu.info/v1/models', label: 'DeepSeek（经 Moyu）' },
];

/** 服务端错误原话里可能带回被掩码的 key 片段，做一次兜底脱敏。 */
function sanitize(text: string): string {
  return text
    .replace(/\b(sk|xV|Flashsk)-[A-Za-z0-9*]{8,}/g, '<redacted>')
    .replace(/\*{2,}/g, '<masked>')
    // 有些厂商会在掩码后附带原 key 的尾部几位（如 "****NbVI"），一并抹掉
    .replace(/<masked>[A-Za-z0-9]{1,8}/g, '<masked>')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 300);
}

async function probeOne(target: ProbeTarget): Promise<ProbeRecord> {
  const at = new Date().toISOString();
  const slot = credentialSlot(target.env);
  if (slot.status !== 'CONFIGURED') {
    return {
      status: 'INVALID',
      detail: '未配置，无法探测',
      httpStatus: null,
      at,
      endpoint: target.endpoint,
    };
  }

  const token = process.env[target.env] as string;
  try {
    const res = await fetch(target.endpoint, {
      method: 'GET',
      headers: { Authorization: `Bearer ${token.trim()}`, Accept: 'application/json' },
      signal: AbortSignal.timeout(20_000),
    });

    const bodyText = await res.text();
    let status: ProbeStatus = 'INVALID';
    let detail = '';

    if (res.ok) {
      status = 'VALID';
      // 只统计模型条数，不回传模型清单本体（避免给 UI 塞一堆无关信息）
      let count: number | null = null;
      try {
        const parsed = JSON.parse(bodyText) as { data?: unknown[] };
        count = Array.isArray(parsed.data) ? parsed.data.length : null;
      } catch {
        count = null;
      }
      detail = count === null ? '服务端接受凭证' : `服务端接受凭证，账号可见 ${count} 个模型`;
    } else {
      let msg = bodyText;
      try {
        const parsed = JSON.parse(bodyText) as { error?: { message?: string } };
        msg = parsed.error?.message ?? bodyText;
      } catch {
        /* 非 JSON 就原样截断 */
      }
      detail = sanitize(msg);
    }

    return { status, detail, httpStatus: res.status, at, endpoint: target.endpoint };
  } catch (err) {
    return {
      status: 'INVALID',
      detail: `网络不可达：${sanitize(String(err))}`,
      httpStatus: null,
      at,
      endpoint: target.endpoint,
    };
  }
}

export interface CredentialProbeResult {
  readonly at: string;
  readonly rows: readonly {
    env: string;
    label: string;
    status: ProbeStatus;
    httpStatus: number | null;
    detail: string;
  }[];
  readonly validCount: number;
  readonly invalidCount: number;
  /** 明确告诉调用方：本次探测是否产生费用。恒为 false。 */
  readonly billable: false;
}

/**
 * 探测三个凭证。
 *
 * 注意：会把凭证作为 Bearer 发给对应厂商的**元数据端点**。
 * 这是"接入"这一动作的必要组成 —— 不探测就不知道接没接上。
 */
export async function probeCredentials(): Promise<CredentialProbeResult> {
  const rows: Array<CredentialProbeResult['rows'][number]> = [];
  for (const target of TARGETS) {
    const rec = await probeOne(target);
    recordProbe(target.env, rec);
    rows.push({
      env: target.env,
      label: target.label,
      status: rec.status,
      httpStatus: rec.httpStatus,
      detail: rec.detail,
    });
  }
  return {
    at: new Date().toISOString(),
    rows,
    validCount: rows.filter((r) => r.status === 'VALID').length,
    invalidCount: rows.filter((r) => r.status === 'INVALID').length,
    billable: false,
  };
}
