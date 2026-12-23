/**
 * FINAL DELIVERY：DeepSeek 云端生成 —— 应用内唯一云端 LLM 通道。
 *
 * 唯一认可路径：LION OS -> https://www.moyu.info -> DeepSeek-V4.1-flash / glm-5.3-prime。
 * 禁止直连 api.deepseek.com；禁止第三方中转。
 *
 * 纪律：
 * - 凭证只从 secrets.ts 装载进的 process.env 读取，永不回显明文。
 * - 每次调用记录 provider/model/request_id/tokens/状态，成本拿不到记 null。
 * - 失败重试上限 1；超时可控；响应与错误一律脱敏后再落库/返回。
 * - 幂等：同一 prompt+model 的意图键，避免重复扣费。
 */
import crypto from 'node:crypto';
import { audit } from './paths.ts';
import { MOYU_BASE } from './moyu.ts';

export const DEEPSEEK_MODEL = 'DeepSeek-V4.1-flash';
export const GLM_MODEL = 'glm-5.3-prime';
export const CHAT_ENDPOINT = `${MOYU_BASE}/v1/chat/completions`;

const CREDENTIAL_ENVS = ['DEEPSEEK_API_KEY', 'MOYU_API_TOKEN'] as const;

function normalizeToken(raw: string | null | undefined): string {
  if (!raw) return '';
  const t = String(raw).trim().replace(/^["']|["']$/g, '');
  const m = /sk-[A-Za-z0-9_-]{20,}/.exec(t);
  return m ? m[0] : t;
}

function resolveToken(): { token: string; env: string } | null {
  for (const name of CREDENTIAL_ENVS) {
    const v = process.env[name];
    if (!v) continue;
    const t = normalizeToken(v);
    if (t.length > 8) return { token: t, env: name };
  }
  return null;
}

function fp(t: string): string {
  return crypto.createHash('sha256').update(t).digest('hex').slice(0, 12);
}

function redact(text: string, secrets: readonly string[]): string {
  let out = text;
  for (const s of secrets) if (s.length >= 4) out = out.split(s).join('[REDACTED]');
  return out.slice(0, 800);
}

export interface LlmGenerateInput {
  readonly prompt: string;
  readonly system?: string | undefined;
  readonly model?: string | undefined;
  readonly temperature?: number | undefined;
  readonly maxTokens?: number | undefined;
  readonly jsonMode?: boolean | undefined;
  readonly timeoutMs?: number | undefined;
}

export interface LlmGenerateResult {
  readonly ok: boolean;
  readonly provider: 'moyu';
  readonly route: string;
  readonly endpoint: string;
  readonly model: string;
  readonly content: string | null;
  readonly httpStatus: number | null;
  readonly requestId: string | null;
  readonly usage: { promptTokens: number; completionTokens: number; totalTokens: number } | null;
  readonly costCny: number | null;
  readonly credentialFingerprint: string | null;
  readonly intentKey: string;
  readonly durationMs: number;
  readonly retryCount: number;
  readonly error: string | null;
}

export function llmIntentKey(input: LlmGenerateInput): string {
  return crypto
    .createHash('sha256')
    .update([input.model ?? DEEPSEEK_MODEL, input.system ?? '', input.prompt.trim().replace(/\s+/g, ' ')].join('\u0001'))
    .digest('hex')
    .slice(0, 32);
}

/** 应用内云端 LLM 真实生成。失败重试上限 1 次。 */
export async function llmGenerate(input: LlmGenerateInput): Promise<LlmGenerateResult> {
  const t0 = Date.now();
  const cred = resolveToken();
  const model = input.model || DEEPSEEK_MODEL;
  const intentKey = llmIntentKey({ ...input, model });
  const base: Omit<LlmGenerateResult, 'ok' | 'content' | 'httpStatus' | 'requestId' | 'usage' | 'error' | 'retryCount'> = {
    provider: 'moyu',
    route: 'LION OS -> Moyu -> ' + model,
    endpoint: CHAT_ENDPOINT,
    model,
    credentialFingerprint: cred ? fp(cred.token) : null,
    costCny: null,
    intentKey,
    durationMs: 0,
  };
  if (!cred) {
    audit('moyu.llm.no_credential', { env: CREDENTIAL_ENVS.join('/') });
    return { ...base, ok: false, content: null, httpStatus: null, requestId: null, usage: null, retryCount: 0, durationMs: Date.now() - t0, error: '缺少 DeepSeek/Moyu 凭证' };
  }

  const body: Record<string, unknown> = {
    model,
    messages: [
      ...(input.system ? [{ role: 'system', content: input.system }] : []),
      { role: 'user', content: input.prompt },
    ],
    temperature: input.temperature ?? 0.7,
    max_tokens: input.maxTokens ?? 2048,
  };
  if (input.jsonMode) body.response_format = { type: 'json_object' };

  let retryCount = 0;
  let lastStatus = 0;
  let lastParsed: Record<string, unknown> | null = null;
  let lastError: string | null = null;
  for (let attempt = 0; attempt < 2; attempt++) {
    retryCount = attempt;
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), input.timeoutMs ?? 60000);
    try {
      const res = await fetch(CHAT_ENDPOINT, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${cred.token}` },
        body: JSON.stringify(body),
        signal: ac.signal,
      });
      lastStatus = res.status;
      const text = await res.text();
      let parsed: Record<string, unknown> | null = null;
      try { parsed = JSON.parse(text); } catch { /* keep raw */ }
      lastParsed = parsed;
      if (res.ok && parsed) break;
      lastError = redact((parsed?.error as { message?: string } | undefined)?.message ?? text.slice(0, 200), [cred.token]);
    } catch (e) {
      lastError = redact(String(e), [cred.token]);
      lastStatus = 0;
    } finally {
      clearTimeout(timer);
    }
  }

  const content = (lastParsed?.choices as { message?: { content?: string } }[] | undefined)?.[0]?.message?.content ?? null;
  const u = lastParsed?.usage as { prompt_tokens?: number; completion_tokens?: number; total_tokens?: number } | undefined;
  const usage = u ? {
    promptTokens: u.prompt_tokens ?? 0,
    completionTokens: u.completion_tokens ?? 0,
    totalTokens: u.total_tokens ?? 0,
  } : null;
  const requestId =
    (lastParsed?.error as { request_id?: string } | undefined)?.request_id ??
    (lastParsed as { request_id?: string } | null)?.request_id ?? null;
  const ok = lastStatus === 200 && !!content;
  audit('moyu.llm.generate', { ok, model, http: lastStatus, requestId, retryCount, tokens: usage?.totalTokens ?? null });

  return {
    ...base,
    ok,
    content: ok ? content : null,
    httpStatus: lastStatus,
    requestId,
    usage,
    retryCount,
    durationMs: Date.now() - t0,
    error: ok ? null : (lastError ?? `HTTP ${lastStatus}`),
  };
}
