/**
 * FINAL DELIVERY：图片生成 —— 应用内 Moyu 云端通道（Qwen-Image）。
 *
 * 唯一路径：LION OS -> https://www.moyu.info/v1/images/generations -> Qwen-Image。
 * 凭证读 secrets.ts 装载的 OPENAI_API_KEY（vault 中为用户提供的魔芋 image key）。
 * 下载结果图落到指定绝对路径，返回 SHA256/字节；密钥不回显。
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { audit } from './paths.ts';
import { MOYU_BASE } from './moyu.ts';

export const IMAGE_ENDPOINT = `${MOYU_BASE}/v1/images/generations`;
export const IMAGE_MODEL = 'qwen-image-3.0-pro';

const CREDENTIAL_ENVS = ['IMAGE_API_KEY', 'OPENAI_API_KEY'] as const;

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
function fp(t: string): string { return crypto.createHash('sha256').update(t).digest('hex').slice(0, 12); }
function redact(text: string, secrets: readonly string[]): string {
  let out = text;
  for (const s of secrets) if (s.length >= 4) out = out.split(s).join('[REDACTED]');
  return out.slice(0, 800);
}

export interface ImageGenerateInput {
  readonly prompt: string;
  readonly size?: string | undefined;
  readonly model?: string | undefined;
  readonly savePath: string;
  readonly timeoutMs?: number | undefined;
}

export interface ImageGenerateResult {
  readonly ok: boolean;
  readonly provider: 'moyu';
  readonly route: string;
  readonly endpoint: string;
  readonly model: string;
  readonly httpStatus: number | null;
  readonly requestId: string | null;
  readonly credentialFingerprint: string | null;
  readonly sourceUrl: string | null;
  readonly savedPath: string | null;
  readonly bytes: number | null;
  readonly sha256: string | null;
  readonly durationMs: number;
  readonly error: string | null;
}

export async function imageGenerate(input: ImageGenerateInput): Promise<ImageGenerateResult> {
  const t0 = Date.now();
  const cred = resolveToken();
  const model = input.model || IMAGE_MODEL;
  const base: Omit<ImageGenerateResult, 'ok' | 'httpStatus' | 'requestId' | 'sourceUrl' | 'savedPath' | 'bytes' | 'sha256' | 'error'> = {
    provider: 'moyu', route: 'LION OS -> Moyu -> ' + model, endpoint: IMAGE_ENDPOINT,
    model, credentialFingerprint: cred ? fp(cred.token) : null, durationMs: 0,
  };
  if (!cred) {
    return { ...base, ok: false, httpStatus: null, requestId: null, sourceUrl: null, savedPath: null, bytes: null, sha256: null, durationMs: Date.now() - t0, error: '缺少图片生成凭证' };
  }
  const body = {
    model,
    prompt: input.prompt,
    size: input.size || '1080x1920',
    n: 1,
    response_format: 'url',
  };
  let status = 0;
  let parsed: Record<string, unknown> | null = null;
  let errMsg: string | null = null;
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), input.timeoutMs ?? 180000);
  try {
    const res = await fetch(IMAGE_ENDPOINT, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${cred.token}` },
      body: JSON.stringify(body),
      signal: ac.signal,
    });
    status = res.status;
    const text = await res.text();
    try { parsed = JSON.parse(text); } catch { /* keep raw */ }
    if (!res.ok) errMsg = redact((parsed?.error as { message?: string } | undefined)?.message ?? text.slice(0, 200), [cred.token]);
  } catch (e) {
    errMsg = redact(String(e), [cred.token]);
  } finally {
    clearTimeout(timer);
  }
  const requestId = (parsed as { id?: string; request_id?: string } | null)?.id ?? (parsed as { request_id?: string } | null)?.request_id ?? null;
  const url = ((parsed?.data as { url?: string }[] | undefined)?.[0]?.url ?? null) as string | null;

  let savedPath: string | null = null;
  let bytes: number | null = null;
  let sha256: string | null = null;
  if (status === 200 && url && /^https?:\/\//.test(url)) {
    try {
      const ac2 = new AbortController();
      const t2 = setTimeout(() => ac2.abort(), 300000);
      const imgRes = await fetch(url, { signal: ac2.signal });
      clearTimeout(t2);
      if (imgRes.ok) {
        const buf = Buffer.from(await imgRes.arrayBuffer());
        fs.mkdirSync(path.dirname(input.savePath), { recursive: true });
        fs.writeFileSync(input.savePath, buf);
        savedPath = input.savePath;
        bytes = buf.length;
        sha256 = crypto.createHash('sha256').update(buf).digest('hex');
      } else {
        errMsg = `DOWNLOAD_HTTP_${imgRes.status}`;
      }
    } catch (e) {
      errMsg = redact(String(e), [cred.token]);
    }
  }
  const ok = status === 200 && !!savedPath && bytes !== null;
  audit('moyu.image.generate', { ok, model, http: status, requestId, bytes });
  return {
    ...base, ok, httpStatus: status, requestId,
    sourceUrl: url ? redact(url, [cred.token]) : null,
    savedPath, bytes, sha256, durationMs: Date.now() - t0,
    error: ok ? null : (errMsg ?? 'HTTP 200 但无可用图片 URL'),
  };
}
