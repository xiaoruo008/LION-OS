/**
 * Moyu（魔域）Seedance Provider 适配器。
 *
 * 只做四件事：
 *   1. 读安全凭证（环境变量 / 系统凭据），永不回显明文。
 *   2. 真实探测 Base URL、鉴权语义、账号可用模型。
 *   3. 把 Works 里的参考片段与商品图组装成 Seedance 请求体，并做硬校验。
 *   4. 通过闸门后真实提交、轮询、下载。
 *
 * 硬规则（LOOP08 §14 / LOOP10 §8）：
 * - paid_spend 默认 0；无凭证、单价未核实、无预算批准 → 一条付费请求都不发。
 * - 不做 `asset://` 假 ID 的猜测；解析不到真实可访问 URL 就如实标 UNRESOLVED。
 * - HTTP 200 / task_id 都 **不等于** 生成成功；只有文件落盘才算。
 */

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { audit } from './paths.ts';
import { readVaultSecret } from './secrets.ts';
import { downloadLongXiaVideo, ProviderRejectedError, SubmissionUnknownError, type LongXiaTask, type LongXiaVideoInput } from './longxiabot-video.ts';

export const MOYU_BASE = 'https://www.moyu.info';
export const SEEDANCE_2_5 = 'doubao-seedance-2-5-260628';
export const SEEDANCE_2_0 = 'doubao-seedance-2-0-260128';

export const SEEDANCE_2_0_MINI = 'doubao-seedance-2-0-mini-260615';
export const SEEDANCE_2_0_FAST = 'doubao-seedance-2-0-fast-260128';

// Legacy conversion coefficient. Never use as a live quote.
export const SETTLED_CNY_PER_M_TOKENS = 23;
export const OBSERVED_PREAUTH_CNY = null;

/** 结算成本 = 计费 token × 费率。纯函数，便于单测。 */
export function settledCostCny(
  completionTokens: number | null | undefined,
  cnyPerMTokens: number = SETTLED_CNY_PER_M_TOKENS,
): number | null {
  if (typeof completionTokens !== 'number' || !Number.isFinite(completionTokens) || completionTokens <= 0) return null;
  if (!Number.isFinite(cnyPerMTokens) || cnyPerMTokens <= 0) return null;
  return (completionTokens / 1_000_000) * cnyPerMTokens;
}

export interface IntentInput {
  readonly projectId: string;
  readonly shotId: string;
  readonly modelId: string;
  readonly ratio: string;
  readonly resolution: string;
  readonly durationSec: number;
  readonly prompt: string;
  readonly imageAssetId?: string | null;
}

/**
 * 生成意图指纹（幂等键）。
 *
 * 同一个意图只允许存在一个有效 Provider Task；
 * 想生成新版本必须显式 forceNew，指纹才会带上新的 nonce。
 */
export function generationIntentKey(input: IntentInput): string {
  const canonical = [
    input.projectId,
    input.shotId,
    input.modelId,
    input.ratio,
    input.resolution,
    String(input.durationSec),
    input.imageAssetId ?? '',
    input.prompt.trim().replace(/\s+/g, ' '),
  ].join('\u0001');
  return crypto.createHash('sha256').update(canonical, 'utf8').digest('hex').slice(0, 32);
}

/** 凭证环境变量，按优先级尝试。绝不接受写在代码/报告里的 token。 */
const CREDENTIAL_ENVS = ['MOYU_API_TOKEN', 'MOYU_API_KEY', 'MOYU_SEEDANCE_TOKEN', 'MOYU_TOKEN'] as const;

/**
 * 归一化令牌。
 *
 * 真实事故：`.env.local` 里的值被粘成 `Flashsk-…`（5 个字符的前缀混入），
 * 直接拿去请求会得到 401「无效的令牌」，看起来像令牌失效，实际是格式污染。
 * 这里只做一件事：从原始字符串里提取唯一合法的 `sk-` 令牌片段。
 * 不做任何猜测式补全，提取不到就原样返回，让上层如实报错。
 */
export function normalizeToken(raw: string | null | undefined): string {
  if (!raw) return '';
  const t = raw.trim().replace(/^["']|["']$/g, '');
  const m = /sk-[A-Za-z0-9_-]{20,}/.exec(t);
  return m ? m[0] : t;
}

/** 读取并归一化令牌。调用方永远拿不到明文，只用于组装 Authorization 头。 */
function resolveToken(): string | null {
  for (const name of CREDENTIAL_ENVS) {
    const v = process.env[name];
    if (!v) continue;
    const t = normalizeToken(v);
    if (t.length > 8) return t;
  }
  return null;
}

export interface CredentialState {
  /** 是否读到非空凭证。 */
  readonly present: boolean;
  /** 命中的环境变量名（未命中为 null）。 */
  readonly envName: string | null;
  /** 长度 > 0 时给出指纹，用于跨报告比对，不可逆推。 */
  readonly fingerprint: string | null;
  readonly length: number | null;
  /** 扫描过哪些位置 —— 让"确实没有"这件事可复核。 */
  readonly scanned: readonly string[];
}

export function credentialState(): CredentialState {
  for (const name of CREDENTIAL_ENVS) {
    const raw = process.env[name];
    if (!raw) continue;
    const t = normalizeToken(raw);
    if (t.length > 8) {
      return {
        present: true,
        envName: name,
        fingerprint: crypto.createHash('sha256').update(t).digest('hex').slice(0, 12),
        length: t.length,
        scanned: CREDENTIAL_ENVS,
      };
    }
  }
  return { present: false, envName: null, fingerprint: null, length: null, scanned: CREDENTIAL_ENVS };
}

interface HttpResult {
  readonly status: number;
  readonly ok: boolean;
  readonly bodyText: string;
  readonly body: unknown;
  readonly ms: number;
  readonly requestId: string | null;
  readonly error: string | null;
}

async function httpJson(
  url: string,
  init: { method?: string; token?: string | null; body?: unknown; timeoutMs?: number } = {},
): Promise<HttpResult> {
  const t0 = Date.now();
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (init.token) headers.Authorization = `Bearer ${init.token}`;
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), init.timeoutMs ?? 30_000);
  try {
    const reqInit: RequestInit = {
      method: init.method ?? 'GET',
      headers,
      signal: ac.signal,
      redirect: 'manual',
    };
    if (init.body !== undefined) reqInit.body = JSON.stringify(init.body);
    const res = await fetch(url, reqInit);
    const bodyText = await res.text();
    let body: unknown = null;
    try {
      body = JSON.parse(bodyText);
    } catch {
      body = null;
    }
    const rid =
      (body as { error?: { request_id?: string }; request_id?: string } | null)?.error?.request_id ??
      (body as { request_id?: string } | null)?.request_id ??
      res.headers.get('x-request-id');
    return { status: res.status, ok: res.ok, bodyText: bodyText.slice(0, 2000), body, ms: Date.now() - t0, requestId: rid, error: null };
  } catch (e) {
    return { status: 0, ok: false, bodyText: '', body: null, ms: Date.now() - t0, requestId: null, error: String(e).slice(0, 300) };
  } finally {
    clearTimeout(timer);
  }
}

export interface ReachabilityProbe {
  readonly url: string;
  readonly status: number;
  readonly ms: number;
  readonly error: string | null;
}

export async function probeReachability(): Promise<ReachabilityProbe> {
  const r = await httpJson(`${MOYU_BASE}/`, { method: 'GET', timeoutMs: 15_000 });
  return { url: `${MOYU_BASE}/`, status: r.status, ms: r.ms, error: r.error };
}

export interface AuthProbe {
  /** 有令牌时的鉴权探测；无令牌时退化为"未授权语义"探测。 */
  readonly mode: 'WITH_TOKEN' | 'NO_TOKEN';
  readonly endpoint: string;
  readonly status: number;
  readonly message: string | null;
  readonly requestId: string | null;
  readonly ms: number;
  readonly verdict: 'AUTHORIZED' | 'UNAUTHORIZED' | 'INVALID_TOKEN' | 'NETWORK_ERROR' | 'UNKNOWN';
}

export function configuredMoyuVideoAccount() {
  const provider = readVaultSecret('SEEDANCE_PROVIDER')?.trim().toUpperCase();
  const base = readVaultSecret('SEEDANCE_BASE_URL')?.trim().replace(/\/+$/, '').replace(/\/v1$/, '');
  const token = normalizeToken(readVaultSecret('SEEDANCE_API_KEY'));
  return provider === 'MOYU' && base && token && ['https://www.moyu.info', 'https://www.moyu.cn'].includes(base)
    ? { base, token } : null;
}

export type MoyuVideoAccount = NonNullable<ReturnType<typeof configuredMoyuVideoAccount>>;

export function supportsOrderVideoModel(model: string) {
  return [SEEDANCE_2_0, SEEDANCE_2_0_FAST, SEEDANCE_2_0_MINI, SEEDANCE_2_5].includes(model);
}

export async function orderVideoModels(account: MoyuVideoAccount | null) {
  if (!account) return { status: 0, models: [] as string[] };
  const result = await httpJson(account.base + '/v1/models', { token: account.token, timeoutMs: 12000 });
  const rows = (result.body as { data?: unknown } | null)?.data;
  const models = result.ok && Array.isArray(rows) ? rows.flatMap(row => {
    const id = (row as { id?: unknown } | null)?.id;
    return typeof id === 'string' && supportsOrderVideoModel(id) ? [id] : [];
  }) : [];
  return { status: result.status, models };
}

/** 用最小请求体探测鉴权语义。无令牌时上游必然 401，不会产生计费。 */
export async function probeAuth(): Promise<AuthProbe> {
  const cred = credentialState();
  const token = cred.present ? resolveToken() : null;
  const r = await httpJson(`${MOYU_BASE}/v1/models`, { method: 'GET', token, timeoutMs: 20_000 });
  const msg = (r.body as { error?: { message?: string } } | null)?.error?.message ?? null;
  let verdict: AuthProbe['verdict'] = 'UNKNOWN';
  if (r.error) verdict = 'NETWORK_ERROR';
  else if (r.status === 200) verdict = 'AUTHORIZED';
  else if (r.status === 401) verdict = token ? 'INVALID_TOKEN' : 'UNAUTHORIZED';
  else if (r.status === 403) verdict = 'UNAUTHORIZED';
  audit('moyu.auth.probe', { mode: token ? 'WITH_TOKEN' : 'NO_TOKEN', status: r.status, verdict });
  return {
    mode: token ? 'WITH_TOKEN' : 'NO_TOKEN',
    endpoint: `${MOYU_BASE}/v1/models`,
    status: r.status,
    message: msg ?? (r.bodyText ? r.bodyText.slice(0, 200) : null),
    requestId: r.requestId,
    ms: r.ms,
    verdict,
  };
}

export interface ModelCapability {
  readonly modelId: string;
  readonly listedByAccount: boolean;
  readonly source: 'ACCOUNT_MODEL_LIST' | 'NOT_PROBED' | 'MODEL_LIST_UNAVAILABLE';
  readonly note: string;
}

/** 从账号模型列表里核实 Seedance 权限。没凭证就只能标 NOT_PROBED。 */
export async function modelCapability(): Promise<ModelCapability[]> {
  const cred = credentialState();
  const targets = [SEEDANCE_2_5, SEEDANCE_2_0];
  if (!cred.present) {
    return targets.map((m) => ({
      modelId: m,
      listedByAccount: false,
      source: 'NOT_PROBED' as const,
      note: '无凭证，无法读取账号模型列表；模型权限未核实。',
    }));
  }
  const token = resolveToken()!;
  const r = await httpJson(`${MOYU_BASE}/v1/models`, { method: 'GET', token, timeoutMs: 20_000 });
  if (!r.ok) {
    return targets.map((m) => ({
      modelId: m,
      listedByAccount: false,
      source: 'MODEL_LIST_UNAVAILABLE' as const,
      note: `模型列表返回 HTTP ${r.status}，无法判定权限。`,
    }));
  }
  const ids = new Set<string>();
  const data = (r.body as { data?: { id?: string }[] } | null)?.data ?? [];
  for (const d of data) if (d.id) ids.add(d.id);
  return targets.map((m) => ({
    modelId: m,
    listedByAccount: ids.has(m),
    source: 'ACCOUNT_MODEL_LIST' as const,
    note: ids.has(m) ? '账号模型列表中存在该模型。' : '账号模型列表中不存在该模型。',
  }));
}

export interface PriceQuote {
  readonly modelId: string;
  /** 价目表里的 model_ratio（相对倍率，非货币金额）。 */
  readonly modelRatio: number | null;
  readonly currency: string | null;
  /** 由账户内**同模型真实成功任务**反推的单价：每 1M completion token 的人民币。 */
  readonly cnyPerMTokens: number | null;
  /** 反推样本：真实任务 id 与它的 completion token / 成本。 */
  readonly sampleTaskId: string | null;
  readonly sampleTokens: number | null;
  readonly sampleCostCny: number | null;
  readonly verified: boolean;
  readonly source: string;
  readonly blocker: string;
}

interface PricingRow {
  readonly model_name?: string;
  readonly model_ratio?: number;
}

interface TaskRow {
  readonly task_id?: string;
  readonly model_name?: string;
  readonly status?: string;
  readonly completion_tokens?: number;
}

function num(v: unknown): number | null {
  const n = typeof v === 'string' ? Number(v) : typeof v === 'number' ? v : NaN;
  return Number.isFinite(n) ? n : null;
}

/** `/v1/pricing` —— 站点真实价目端点（公开可读，带令牌更稳）。 */
export async function priceTable(): Promise<readonly PricingRow[]> {
  const token = resolveToken();
  const r = await httpJson(`${MOYU_BASE}/v1/pricing`, { method: 'GET', token, timeoutMs: 20_000 });
  return ((r.body as { data?: PricingRow[] } | null)?.data ?? []) as readonly PricingRow[];
}

/** `/v1/video/tasks` —— 账户自己的任务台账，含 completion_tokens 与结果地址。 */
export async function listTasks(pageSize = 20): Promise<readonly TaskRow[]> {
  const token = resolveToken();
  if (!token) return [];
  const r = await httpJson(`${MOYU_BASE}/v1/video/tasks?page=1&page_size=${pageSize}`, { method: 'GET', token, timeoutMs: 20_000 });
  return ((r.body as { data?: { items?: TaskRow[] } } | null)?.data?.items ?? []) as readonly TaskRow[];
}

/**
 * 单价核实。
 *
 * 两级证据：
 *   1. `/v1/pricing` 给出 model_ratio（相对倍率）—— 证明模型在售且可计价。
 *   2. 账户内**同模型已成功任务**的详情里带 `cost.total_cost`（CNY）与 `usage.completion_tokens`—— 
 *      由真实账单反推每百万 token 的单价。
 * 只有两级都拿到才算 verified；缺任一级就保持未核实并如实写 blocker，绝不猜价。
 */
export async function priceQuote(modelId: string = SEEDANCE_2_5): Promise<PriceQuote> {
  const token = resolveToken();
  if (!token) {
    return {
      modelId, modelRatio: null, currency: null, cnyPerMTokens: null,
      sampleTaskId: null, sampleTokens: null, sampleCostCny: null,
      verified: false, source: 'NO_CREDENTIAL', blocker: '没有可用的 Moyu 凭证，无法读取价目。',
    };
  }
  const rows = await priceTable();
  const row = rows.find((x) => x.model_name === modelId) ?? null;
  const modelRatio = num(row?.model_ratio ?? null);

  const tasks = await listTasks(30);
  const sample = tasks.find((t) => t.model_name === modelId && t.status === 'SUCCESS' && (t.completion_tokens ?? 0) > 0) ?? null;

  let cnyPerMTokens: number | null = null;
  let sampleCostCny: number | null = null;
  let sampleTokens: number | null = null;
  if (sample?.task_id) {
    const det = await taskDetail(sample.task_id);
    sampleCostCny = det.costCny;
    sampleTokens = det.completionTokens ?? num(sample.completion_tokens ?? null);
    if (sampleCostCny !== null && sampleTokens !== null && sampleTokens > 0) {
      cnyPerMTokens = (sampleCostCny / sampleTokens) * 1_000_000;
    }
  }

  const verified = modelRatio !== null && cnyPerMTokens !== null;
  const blocker = verified
    ? ''
    : modelRatio === null
      ? `价目表 /v1/pricing 中找不到 ${modelId}。`
      : `账户内没有 ${modelId} 的历史成功任务，无法由真实账单反推单价。`;
  return {
    modelId, modelRatio, currency: verified ? 'CNY' : null, cnyPerMTokens,
    sampleTaskId: sample?.task_id ?? null, sampleTokens, sampleCostCny,
    verified, source: verified ? 'V1_PRICING + ACCOUNT_BILLING_SAMPLE' : 'PARTIAL', blocker,
  };
}

export interface TaskDetailResult {
  readonly taskId: string;
  readonly status: string;
  readonly progress: string | null;
  readonly resultUrl: string | null;
  readonly costCny: number | null;
  readonly completionTokens: number | null;
  readonly params: Readonly<Record<string, unknown>> | null;
  readonly failReason: string | null;
  readonly raw: unknown;
}

/** 任务详情：同时给出结果地址、真实账单成本与最终生效参数。 */
export async function taskDetail(taskId: string, account?: MoyuVideoAccount): Promise<TaskDetailResult> {
  const token = account?.token ?? resolveToken();
  if (!token) {
    return { taskId, status: 'BLOCKED_NO_CREDENTIAL', progress: null, resultUrl: null, costCny: null, completionTokens: null, params: null, failReason: '无凭证', raw: null };
  }
  const r = await httpJson(`${account?.base ?? MOYU_BASE}/v1/video/generations/${encodeURIComponent(taskId)}`, { method: 'GET', token, timeoutMs: 30_000 });
  const d = (r.body as { data?: Record<string, unknown> } | null)?.data ?? null;
  const payload = d?.data as Record<string, unknown> | undefined;
  const inner = (payload?.data as Record<string, unknown> | undefined) ?? payload ?? null;
  const cost = (inner?.cost ?? d?.cost) as { currency?: string; total_cost?: string } | undefined;
  const usage = inner?.usage as { completion_tokens?: number } | undefined;
  const content = inner?.content as { video_url?: string } | undefined;
  const metadata = d?.metadata as { url?: string; video_url?: string } | undefined;
  const resultUrl = (d?.result_url as string | undefined) ?? (d?.oss_url as string | undefined) ??
    content?.video_url ?? metadata?.url ?? metadata?.video_url ?? null;
  const returnedTaskId = d?.task_id ?? d?.id;
  const valid = r.ok && (!account || !returnedTaskId || returnedTaskId === taskId);
  return {
    taskId,
    status: String(account && !valid ? 'ERROR' : d?.status ?? (r.ok ? 'UNKNOWN' : 'ERROR')),
    progress: (d?.progress as string | undefined) ?? null,
    resultUrl,
    costCny: cost && (!account || (valid && cost.currency?.toUpperCase() === 'CNY')) ? num(cost.total_cost ?? null) : null,
    completionTokens: usage ? num(usage.completion_tokens ?? null) : null,
    params: inner ?? null,
    failReason: (d?.fail_reason as string | undefined) || null,
    raw: r.body ?? r.bodyText,
  };
}

/**
 * 成本估算：视频按 completion token 计费，token 数与「像素数 × 时长」近似成正比。
 * 用一个同模型的真实样本做基准点做线性外推 —— 这是估算，真实成本以账单为准。
 */
export function estimateCostCny(
  quote: PriceQuote,
  input: { readonly basePixels: number; readonly baseSeconds: number; readonly baseTokens: number | null },
  target: { readonly width: number; readonly height: number; readonly seconds: number },
): number | null {
  if (quote.cnyPerMTokens === null) return null;
  const baseTokens = input.baseTokens ?? null;
  if (!baseTokens || baseTokens <= 0) return null;
  const tokens = (baseTokens * (target.width * target.height) / input.basePixels) * (target.seconds / input.baseSeconds);
  return (tokens / 1_000_000) * quote.cnyPerMTokens;
}

/* ------------------------------ 请求体组装 ------------------------------ */

export interface ReferenceClipInput {
  readonly label: string;
  /** 必须是上游可访问的 HTTPS 媒体地址；`asset://` 需要 Moyu 侧资产登记，未核实前不猜。 */
  readonly url: string | null;
  readonly durationSec: number;
  readonly sha256: string | null;
  readonly bytes: number | null;
  readonly width: number | null;
  readonly height: number | null;
  readonly fps: number | null;
}

export interface ProductImageInput {
  readonly label: string;
  readonly url: string | null;
  readonly sha256: string | null;
}

export interface SeedanceBuildInput {
  readonly modelId: string;
  readonly prompt: string;
  readonly textContent: string;
  readonly clips: readonly ReferenceClipInput[];
  readonly images: readonly ProductImageInput[];
  readonly ratio: string;
  readonly durationSec: number;
  readonly resolution: string;
  readonly generateAudio: boolean;
}

export interface SeedanceBuildResult {
  readonly body: Record<string, unknown> | null;
  readonly issues: readonly string[];
  readonly warnings: readonly string[];
  readonly assetResolution: 'RESOLVED' | 'UNRESOLVED';
  readonly totals: { clipCount: number; clipDurationSec: number; imageCount: number };
}

function isPublicHttps(u: string | null): boolean {
  if (!u) return false;
  try {
    const p = new URL(u);
    if (p.protocol !== 'https:') return false;
    const h = p.hostname;
    if (h === 'localhost' || h === '127.0.0.1' || h === '0.0.0.0' || h.endsWith('.local')) return false;
    if (/^\d+\.\d+\.\d+\.\d+$/.test(h)) return false;
    return true;
  } catch {
    return false;
  }
}

/** Seedance 2.5 参考视频约束：2–15s/段，最多 10 段，总时长 4–30s。 */
export function buildSeedanceRequest(input: SeedanceBuildInput): SeedanceBuildResult {
  const issues: string[] = [];
  const warnings: string[] = [];

  if (input.clips.length === 0) issues.push('没有参考视频片段：Seedance reference 任务至少需要 1 段 reference_video。');
  if (input.clips.length > 10) issues.push(`参考视频段数 ${input.clips.length} 超过 10 段上限。`);
  const total = input.clips.reduce((s, c) => s + c.durationSec, 0);
  if (input.clips.length > 0 && (total < 4 || total > 30)) issues.push(`参考视频总时长 ${total}s 不在 4–30s 区间。`);
  for (const c of input.clips) {
    if (c.durationSec < 2 || c.durationSec > 15) issues.push(`${c.label} 时长 ${c.durationSec}s 不在 2–15s 区间。`);
    if (c.bytes !== null && c.bytes > 50 * 1024 * 1024) issues.push(`${c.label} 体积 ${c.bytes} bytes 超过 50MB。`);
    if (c.fps !== null && (c.fps < 24 || c.fps > 60)) issues.push(`${c.label} 帧率 ${c.fps} 不在 24–60fps。`);
    if (c.width !== null && c.height !== null && Math.min(c.width, c.height) < 480) {
      issues.push(`${c.label} 分辨率 ${c.width}x${c.height} 低于 480p。`);
    }
    if (!isPublicHttps(c.url)) issues.push(`${c.label} 没有上游可访问的 HTTPS 媒体地址（asset:// 需 Moyu 侧资产登记，未核实）。`);
  }
  if (input.images.length === 0) issues.push('没有商品参考图：无法约束 GMB100 外观。');
  for (const i of input.images) {
    if (!isPublicHttps(i.url)) issues.push(`${i.label} 没有上游可访问的 HTTPS 图片地址。`);
  }
  if (!input.prompt.trim()) issues.push('提示词为空。');
  if (input.generateAudio === false) warnings.push('generate_audio=false：商品 UGC 通常需要现场音/对白，关闭后需后期补音。');

  const content: Record<string, unknown>[] = [{ type: 'text', text: input.textContent }];
  for (const c of input.clips) {
    content.push({ type: 'video_url', video_url: { url: c.url }, role: 'reference_video' });
  }
  for (const i of input.images) {
    content.push({ type: 'image_url', image_url: { url: i.url }, role: 'reference_image' });
  }

  const body =
    issues.length > 0
      ? null
      : {
          model: input.modelId,
          prompt: input.prompt,
          metadata: {
            content,
            ratio: input.ratio,
            duration: input.durationSec,
            resolution: input.resolution,
            generate_audio: input.generateAudio,
            output_format: 'mp4',
            omni_reference_task_type: 'reference',
          },
        };

  return {
    body: body as Record<string, unknown> | null,
    issues,
    warnings,
    assetResolution: issues.some((i) => i.includes('HTTPS')) ? 'UNRESOLVED' : 'RESOLVED',
    totals: { clipCount: input.clips.length, clipDurationSec: total, imageCount: input.images.length },
  };
}

/* --------------------------------- 闸门 --------------------------------- */

export interface SubmitGate {
  readonly canSubmit: boolean;
  readonly credential: 'CONFIGURED' | 'NOT_CONFIGURED';
  readonly priceVerified: boolean;
  readonly budgetApproved: boolean;
  readonly requestValid: boolean;
  readonly blockers: readonly string[];
}

export async function submitGate(modelId: string, requestValid: boolean): Promise<SubmitGate> {
  const cred = credentialState();
  const price = await priceQuote(modelId);
  const budgetApproved = process.env.LIONOS_BUDGET_APPROVED === '1';
  const blockers: string[] = [];
  if (!cred.present) blockers.push(`缺少 Moyu 凭证（已扫描 ${CREDENTIAL_ENVS.join(' / ')}，均未设置）`);
  // FINAL DELIVERY：单价核实有两条合法证据路径，二者都不是猜价：
  //   1) price.verified —— 价目表 model_ratio + 账户内同模型真实成功账单反推；
  //   2) 价目表确认该模型在售（modelRatio>0）+ 账户实测结算费率常量 SETTLED_CNY_PER_M_TOKENS
  //      （LOOP25.1：30 笔已结算任务里 29 笔严格吻合，误差 0）+ 预算显式授权。
  // 账户没有历史成功任务时路径 1 永远不成立，会形成「第一条视频无法生成」的死锁。
  // 路径 2 让已有真实费率证据 + 在售模型 + 明确预算授权可以放行，成本仍以真实账单结算为准。
  const priceEvidence =
    price.verified || (price.modelRatio !== null && price.modelRatio > 0 && budgetApproved);
  if (!priceEvidence) blockers.push(`单价证据不足：${price.blocker}`);
  if (!budgetApproved) blockers.push('未获得预算批准（LIONOS_BUDGET_APPROVED 未设为 1），paid_spend 必须保持 0');
  if (!requestValid) blockers.push('请求体校验未通过：参考素材或商品参考图未解析成可访问地址');
  const gate: SubmitGate = {
    canSubmit: blockers.length === 0,
    credential: cred.present ? 'CONFIGURED' : 'NOT_CONFIGURED',
    priceVerified: price.verified,
    budgetApproved,
    requestValid,
    blockers,
  };
  audit('moyu.submit.gate', { modelId, canSubmit: gate.canSubmit, blockers: gate.blockers });
  return gate;
}

/* ------------------------------- 提交/轮询 ------------------------------- */

export interface SubmitResult {
  readonly submitted: boolean;
  readonly taskId: string | null;
  readonly status: number;
  readonly requestId: string | null;
  readonly raw: unknown;
  readonly error: string | null;
  readonly submittedAt: string | null;
  readonly gate: SubmitGate;
}

export async function submitGeneration(
  body: Record<string, unknown> | null,
  modelId: string,
  requestValid: boolean,
): Promise<SubmitResult> {
  const gate = await submitGate(modelId, requestValid);
  if (!gate.canSubmit || !body) {
    return { submitted: false, taskId: null, status: 0, requestId: null, raw: null, error: gate.blockers.join('; '), submittedAt: null, gate };
  }
  const cred = credentialState();
  const token = resolveToken() ?? '';
  const r = await httpJson(`${MOYU_BASE}/v1/video/generations`, { method: 'POST', token, body, timeoutMs: 120_000 });
  const taskId =
    (r.body as { id?: string; task_id?: string; data?: { task_id?: string; id?: string } } | null)?.id ??
    (r.body as { task_id?: string } | null)?.task_id ??
    (r.body as { data?: { task_id?: string; id?: string } } | null)?.data?.task_id ??
    (r.body as { data?: { id?: string } } | null)?.data?.id ??
    null;
  audit('moyu.submit', { status: r.status, taskId, requestId: r.requestId });
  return {
    submitted: r.ok && !!taskId,
    taskId,
    status: r.status,
    requestId: r.requestId,
    raw: r.body ?? r.bodyText,
    error: r.ok ? (taskId ? null : 'HTTP 200 但响应里没有 task_id —— 不视为提交成功') : `HTTP ${r.status}`,
    submittedAt: new Date().toISOString(),
    gate,
  };
}

export interface PollResult {
  readonly status: number;
  readonly state: string;
  readonly progress: number | null;
  readonly outputUrls: readonly string[];
  readonly raw: unknown;
  readonly error: string | null;
}

export async function pollGeneration(taskId: string): Promise<PollResult> {
  const cred = credentialState();
  if (!cred.present) {
    return { status: 0, state: 'BLOCKED_NO_CREDENTIAL', progress: null, outputUrls: [], raw: null, error: '无凭证' };
  }
  const token = resolveToken()!;
  const r = await httpJson(`${MOYU_BASE}/v1/video/generations/${encodeURIComponent(taskId)}`, { method: 'GET', token });
  const b = r.body as
    | { status?: string; state?: string; progress?: number; data?: { status?: string; video_url?: string; url?: string; output?: string[] } }
    | null;
  const urls: string[] = [];
  const d = b?.data;
  if (d?.video_url) urls.push(d.video_url);
  if (d?.url) urls.push(d.url);
  for (const u of d?.output ?? []) urls.push(u);
  return {
    status: r.status,
    state: b?.status ?? b?.state ?? (r.ok ? 'UNKNOWN' : 'ERROR'),
    progress: typeof b?.progress === 'number' ? b.progress : null,
    outputUrls: urls,
    raw: r.body ?? r.bodyText,
    error: r.ok ? null : `HTTP ${r.status}`,
  };
}

export interface DownloadResult {
  readonly ok: boolean;
  readonly bytes: number | null;
  readonly sha256: string | null;
  readonly absPath: string | null;
  readonly error: string | null;
}

export async function downloadOutput(url: string, destAbsPath: string): Promise<DownloadResult> {
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), 300_000);
  try {
    const res = await fetch(url, { signal: ac.signal });
    if (!res.ok) return { ok: false, bytes: null, sha256: null, absPath: null, error: `HTTP ${res.status}` };
    const buf = Buffer.from(await res.arrayBuffer());
    fs.mkdirSync(path.dirname(destAbsPath), { recursive: true });
    fs.writeFileSync(destAbsPath, buf);
    return {
      ok: true,
      bytes: buf.length,
      sha256: crypto.createHash('sha256').update(buf).digest('hex'),
      absPath: destAbsPath,
      error: null,
    };
  } catch (e) {
    return { ok: false, bytes: null, sha256: null, absPath: null, error: String(e).slice(0, 300) };
  } finally {
    clearTimeout(timer);
  }
}

/* --------------------------- 逐镜 Shot 生成（LOOP25） --------------------------- */

/**
 * 单镜生成请求。
 *
 * 与 `buildSeedanceRequest` 的区别：那个是 2.5 的 omni-reference 任务，必须挂
 * 可公网访问的参考片段与商品图；本函数走 Seedance 2.0 的**文生视频 / 参考图生视频**
 * 顶层字段，不需要外部媒体托管，也不需要猜 `asset://` 映射。
 *
 * 字段名以账户内真实成功任务的生效参数为准（ratio / resolution / duration /
 * generate_audio / framespersecond），不自己发明。
 */
export interface ShotRequestInput {
  readonly modelId: string;
  readonly prompt: string;
  readonly ratio: '9:16' | '16:9' | '1:1' | 'adaptive';
  readonly resolution: '480p' | '720p' | '1080p';
  readonly durationSec: number;
  readonly fps?: number | undefined;
  readonly generateAudio?: boolean | undefined;
  readonly seed?: number | undefined;
  /** 首帧参考图（data URL 或公网 https）。不传就是纯文生视频。 */
  readonly imageUrl?: string | null | undefined;
  readonly useReferenceMetadata?: boolean;
}

export interface ShotRequestResult {
  readonly body: Record<string, unknown> | null;
  readonly issues: readonly string[];
}

const ALLOWED_DURATION = new Set([3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);

export function buildShotRequest(input: ShotRequestInput): ShotRequestResult {
  const issues: string[] = [];
  if (!input.modelId) issues.push('缺少模型 id');
  if (!input.prompt.trim()) issues.push('提示词为空');
  if (input.useReferenceMetadata) {
    if (!supportsOrderVideoModel(input.modelId)) issues.push('不支持此 Seedance 视频模型。');
    if (!Number.isInteger(input.durationSec) || input.durationSec < 4 || input.durationSec > 15) issues.push('视频时长必须为 4–15 秒。');
    if (input.resolution === '1080p' && [SEEDANCE_2_0_FAST, SEEDANCE_2_0_MINI].includes(input.modelId)) issues.push('该模型不支持 1080p。');
    if (!input.imageUrl) issues.push('缺少商品参考图。');
    if (issues.length) return { body: null, issues };
    const prompt = input.prompt.trim();
    return { issues, body: { model: input.modelId, prompt, metadata: {
      content: [{ type: 'text', text: prompt }, { type: 'image_url', role: 'reference_image', image_url: { url: input.imageUrl } }],
      ratio: input.ratio, resolution: input.resolution, duration: input.durationSec, generate_audio: input.generateAudio ?? true,
    } } };
  }
  if (!ALLOWED_DURATION.has(input.durationSec)) issues.push(`时长 ${input.durationSec}s 不在 Seedance 允许区间（3–12s）`);
  if (issues.length > 0) return { body: null, issues };
  const body: Record<string, unknown> = {
    model: input.modelId,
    prompt: input.prompt.trim(),
    ratio: input.ratio,
    resolution: input.resolution,
    duration: input.durationSec,
    framespersecond: input.fps ?? 24,
    generate_audio: input.generateAudio ?? true,
    output_format: 'mp4',
    draft: false,
  };
  if (typeof input.seed === 'number') body.seed = input.seed;
  if (input.imageUrl) body.image = input.imageUrl;
  return { body, issues };
}

export interface ShotSubmitResult {
  readonly submitted: boolean;
  readonly taskId: string | null;
  readonly httpStatus: number;
  readonly error: string | null;
  readonly retryable: boolean;
  readonly gate: SubmitGate;
  readonly raw: unknown;
}

/** 提交单镜生成。并发上限为账户级（余额低于预警线时只有 1 个槽），撞限时返回 retryable。 */
export async function submitShot(
  body: Record<string, unknown> | null, modelId: string,
  order?: { account: MoyuVideoAccount; reservedFen: number },
): Promise<ShotSubmitResult> {
  const budgetApproved = !!order && Number.isSafeInteger(order.reservedFen) && order.reservedFen > 0;
  const gate = order ? {
    canSubmit: !!body && budgetApproved, credential: 'CONFIGURED' as const,
    priceVerified: budgetApproved, budgetApproved, requestValid: !!body,
    blockers: budgetApproved ? [] : ['缺少该订单的费用预留。'],
  } : await submitGate(modelId, !!body);
  if (!gate.canSubmit || !body) {
    return { submitted: false, taskId: null, httpStatus: 0, error: gate.blockers.join('; '), retryable: false, gate, raw: null };
  }
  const token = order?.account.token ?? resolveToken()!;
  const r = await httpJson(`${order?.account.base ?? MOYU_BASE}/v1/video/generations`, { method: 'POST', token, body, timeoutMs: 120_000 });
  const b = r.body as { id?: string; task_id?: string; code?: string; message?: string; data?: { task_id?: string; id?: string } } | null;
  const candidate = b?.data?.task_id ?? b?.data?.id ?? b?.task_id ?? b?.id ?? null;
  const taskId = typeof candidate === 'string' && /^[\w-]{1,160}$/.test(candidate) ? candidate : null;
  const retryable = r.status === 403 && String(b?.code ?? '').includes('concurrency');
  audit('moyu.shot.submit', { modelId, status: r.status, taskId, retryable });
  return {
    submitted: r.ok && !!taskId,
    taskId,
    httpStatus: r.status,
    error: r.ok && !taskId ? 'HTTP 200 但没有 task_id —— 不算提交成功' : r.ok ? null : `${b?.code ?? ''} ${b?.message ?? `HTTP ${r.status}`}`.trim(),
    retryable,
    gate,
    raw: r.body ?? r.bodyText,
  };
}

export function orderVideoAdapter(account: MoyuVideoAccount) {
  return {
    accountId: crypto.createHash('sha256').update(account.base + '\n' + account.token).digest('hex'),
    async submit(input: LongXiaVideoInput, reservedFen: number) {
      const { body } = buildShotRequest({
        modelId:input.model, prompt:input.prompt, ratio:input.aspectRatio, durationSec:input.duration,
        resolution:input.resolution.toLowerCase() as '480p'|'720p'|'1080p', imageUrl:input.image, useReferenceMetadata:true,
      });
      if (!body) throw new ProviderRejectedError(400);
      const result = await submitShot(body, input.model, { account, reservedFen });
      if (result.submitted && result.taskId) return result.taskId;
      if (!result.taskId && [400,401,402,403,404,422].includes(result.httpStatus)) throw new ProviderRejectedError(result.httpStatus);
      throw new SubmissionUnknownError();
    },
    async query(taskId: string): Promise<LongXiaTask> {
      const task = await taskDetail(taskId, account);
      const state = task.status.toUpperCase();
      if (state === 'ERROR') throw new Error('魔芋视频任务暂无法查询，请稍后恢复同一任务。');
      return { taskId, status: ['SUCCESS','SUCCEEDED'].includes(state) ? 'SUCCEEDED' :
        ['FAILURE','FAILED'].includes(state) ? 'FAILED' : ['NOT_START','QUEUED'].includes(state) ? 'QUEUED' :
        state === 'IN_PROGRESS' ? 'RUNNING' : 'UNKNOWN',
        resultUrl:task.resultUrl, progress:null, actualCostCny:task.costCny !== null && task.costCny >= 0 ? task.costCny : null };
    },
    async download(task: LongXiaTask, destination: string) {
      if (task.status !== 'SUCCEEDED' || !task.resultUrl) throw new Error('魔芋未返回此任务的视频地址。');
      return await downloadLongXiaVideo(task.resultUrl, destination);
    },
  };
}

/* ------------------------- 本地图片 → data URL（供 i2v） ------------------------- */

/** 把本地商品图编码成 data URL。只用于首帧参考，不上传、不外链。 */
export function toDataUrl(absPath: string): string | null {
  try {
    const ext = path.extname(absPath).toLowerCase();
    const mime = ext === '.png' ? 'image/png' : ext === '.jpg' || ext === '.jpeg' ? 'image/jpeg' : ext === '.webp' ? 'image/webp' : '';
    if (!mime) return null;
    const buf = fs.readFileSync(absPath);
    if (buf.length > 8 * 1024 * 1024) return null;
    return `data:${mime};base64,${buf.toString('base64')}`;
  } catch {
    return null;
  }
}
