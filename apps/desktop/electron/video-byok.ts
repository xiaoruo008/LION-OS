import type { ClientApiTestResult } from '../../../packages/core/src/ipc/contract.ts';
import { loadProbes, readVaultSecret, recordProbe, vaultMeta } from './secrets.ts';
import { createHash } from 'node:crypto';

export const VIDEO_BYOK = {
  longxiabot: {
    label: 'LongXiaBot',
    baseUrl: 'https://longxiabot.com/v1',
    credential: 'LION_VIDEO_BYOK_LONGXIABOT',
  },
  zerofa: {
    label: 'ZeroFA',
    baseUrl: 'https://api.fornai.im/v1',
    credential: 'LION_VIDEO_BYOK_ZEROFA',
  },
} as const;

export type VideoByokId = keyof typeof VIDEO_BYOK;

/** Server-only environment override, with the established encrypted vault as fallback. */
const orderCredential=process.env.LION_EXPLICIT_OFFLINE!=='1'&&/^[a-f0-9]{64}$/.test(process.env.LION_ORDER_SESSION??'')
  ?process.env.LION_SESSION_LONGXIA?.trim():undefined;
delete process.env.LION_SESSION_LONGXIA;
export function readLongXiaCredential(): string | null {
  return orderCredential || process.env.LONGXIABOT_API_KEY?.trim() || readVaultSecret(VIDEO_BYOK.longxiabot.credential) || null;
}

export function isVideoByokId(id: string): id is VideoByokId {
  return Object.hasOwn(VIDEO_BYOK, id);
}

export const videoByokIds = Object.keys(VIDEO_BYOK).filter(isVideoByokId);

export function videoByokStatus(id: VideoByokId): ClientApiTestResult | undefined {
  const profile = VIDEO_BYOK[id];
  const meta = vaultMeta(profile.credential);
  const envToken = id === 'longxiabot' ? process.env.LONGXIABOT_API_KEY?.trim() : undefined;
  const probeId = envToken ? profile.credential + '_ENV_' + createHash('sha256').update(envToken).digest('hex') : profile.credential;
  const probe = loadProbes()[probeId];
  if (!probe || (!envToken && (!meta.stored || !meta.enabled || !meta.updatedAt || probe.at < meta.updatedAt))) return undefined;
  return {
    provider: id, status: probe.status === 'VALID' ? 'PASS' : 'FAIL',
    detail: probe.detail, httpStatus: probe.httpStatus, at: probe.at,
    videoModels: probe.videoModels ?? [],
  };
}

function readVideoModels(body: unknown): string[] | null {
  if (!body || typeof body !== 'object' || !('data' in body) || !Array.isArray(body.data)) return null;
  const models = new Set<string>();
  for (const value of body.data) {
    if (!value || typeof value !== 'object' || typeof value.id !== 'string') continue;
    const id: string = value.id;
    if (!/^[a-z0-9_.:/-]{1,100}$/i.test(id)) continue;
    const tasks = [value.type, value.category, ...(Array.isArray(value.capabilities) ? value.capabilities : [])];
    if (tasks.some(task => typeof task === 'string' && /^(video|video[-_]generation|image[-_]to[-_]video|text[-_]to[-_]video)$/i.test(task)) ||
        /(^|[/.:-])(seedance|hailuo|happyhorse|video|veo|sora|kling|vidu)([_.:/-]|$)/i.test(id)) models.add(id);
    if (models.size >= 50) break;
  }
  return [...models].sort();
}

export async function probeVideoByok(id: VideoByokId, transport: typeof fetch = fetch, persist = true): Promise<ClientApiTestResult> {
  const { baseUrl, credential } = VIDEO_BYOK[id];
  const at = new Date().toISOString();
  const endpoint = `${baseUrl}/models`;
  const meta = vaultMeta(credential);
  const envToken = id === 'longxiabot' ? process.env.LONGXIABOT_API_KEY?.trim() : undefined;
  if (!envToken && (!meta.stored || !meta.enabled)) return {
    provider: id, status: meta.stored ? 'DISABLED' : 'WAITING_FOR_CONFIGURATION',
    detail: meta.stored ? '此授权已停用。' : '请先在服务中心保存此账户的 API Key。',
    httpStatus: null, at, videoModels: [],
  };

  const token = id === 'longxiabot' ? readLongXiaCredential() : readVaultSecret(credential);
  let httpStatus: number | null = null;
  let videoModels: string[] | null = null;
  let detail = '当前 Windows 账户无法解密此凭据，请重新保存。';
  if (token) {
    try {
      const response = await transport(endpoint, {
        headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
        redirect: 'manual',
        signal: AbortSignal.timeout(8_000),
      });
      httpStatus = response.status;
      if (response.ok) {
        videoModels = readVideoModels(await response.json());
        detail = videoModels
          ? videoModels.length ? '已读取账户可见视频模型。生成权限与费用仍需核对。' : '模型列表已连接。此回执未返回可识别的视频模型。'
          : '服务返回的模型列表格式不兼容。';
      } else if (response.status === 401 || response.status === 403) {
        detail = response.status === 401 ? '服务未接受凭据，请核对它对应的控制台。' : '服务拒绝模型目录访问，请核对该令牌的分组或账户权限。';
      } else if (response.status >= 300 && response.status < 400) {
        detail = '此地址要求跳转。请核对账号专用的 API 地址，当前凭据未随跳转发送。';
      } else {
        detail = `服务未返回模型列表（HTTP ${response.status}）。`;
      }
    } catch {
      detail = '读取模型目录失败。请检查网络后重试。';
    }
  }
  const current = vaultMeta(credential);
  if (envToken ? process.env.LONGXIABOT_API_KEY?.trim() !== envToken : !current.enabled || current.updatedAt !== meta.updatedAt) return {
    provider: id, status: 'CONFIGURATION_CHANGED', detail: '授权在检查期间已变更，请重新测试。',
    httpStatus: null, at, videoModels: [],
  };
  const status = videoModels === null ? 'FAIL' : 'PASS';
  const probeId = envToken ? credential + '_ENV_' + createHash('sha256').update(envToken).digest('hex') : credential;
  if (persist) recordProbe(probeId, {
    status: status === 'PASS' ? 'VALID' : 'INVALID', detail, httpStatus, at, endpoint,
    videoModels: videoModels ?? [],
  });
  return { provider: id, status, detail, httpStatus, at, videoModels: videoModels ?? [] };
}
