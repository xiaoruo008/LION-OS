import { VIDEO_BYOK, readLongXiaCredential } from './video-byok.ts';
import {vaultMeta} from './secrets.ts';
import {randomUUID} from 'node:crypto';
// No key hash or material is persisted. Unversioned process credentials cannot be
// identified across restarts, so reconciliation then requires the original vault.
let ephemeral:{matches:(value:string)=>boolean; version:string}|undefined;
export function videoAccountRevision():string{
  const value=process.env.LONGXIABOT_API_KEY?.trim();
  if(value){
    if(!ephemeral?.matches(value))ephemeral={matches:v=>v===value,version:'process:'+randomUUID()};
    return ephemeral.version;
  }
  ephemeral=undefined;
  const meta=vaultMeta(VIDEO_BYOK.longxiabot.credential);
  return meta.stored&&meta.enabled&&meta.updatedAt?'vault:'+meta.updatedAt:'';
}
import { lookup } from 'node:dns/promises';
import { BlockList, isIP } from 'node:net';
import { request as httpsRequest } from 'node:https';
import { createHash } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { rename, unlink } from 'node:fs/promises';
import { pipeline } from 'node:stream/promises';
import { Transform } from 'node:stream';
import { Readable } from 'node:stream';

export interface LongXiaVideoInput {
  readonly model: string;
  readonly prompt: string;
  readonly image: string;
  /** Additional ordered evidence. Only the host resolves local image assets. */
  readonly references?: readonly string[];
  readonly duration: number;
  readonly resolution: '480P' | '720P' | '1080P';
  readonly aspectRatio: '9:16' | '16:9' | '1:1';
  /** 按服务商文档：text2video / image2video / first_last_frame / reference2video / video2video */
  readonly mode?: 'text2video' | 'image2video' | 'first_last_frame' | 'reference2video' | 'video2video';
  readonly negativePrompt?: string;
  /** 按服务商文档：standard 或 high */
  readonly bitrateMode?: 'standard' | 'high';
  readonly seed?: number;
  readonly enableAudio?: boolean;
}

export interface LongXiaTask {
  readonly taskId: string;
  readonly status: 'QUEUED' | 'RUNNING' | 'SUCCEEDED' | 'FAILED' | 'UNKNOWN';
  readonly progress: number | null;
  readonly resultUrl: string | null;
  readonly actualCostCny: number | null;
}

export interface LongXiaTransport {
  request(path: string, init: { method: 'GET' | 'POST'; body?: unknown }): Promise<Response>;
}

/** A lost response to a paid POST is never treated as a failed submission. */
export class SubmissionUnknownError extends Error {
  constructor() { super('提交结果未知，请先核对原任务，不能重复提交。'); }
}

export class ProviderRejectedError extends Error {
  readonly status: number;
  constructor(status: number) {
    super(REJECTION_MESSAGES[status] ?? `视频服务拒绝请求（HTTP ${status}）。`);
    this.status = status;
  }
}

/** 服务商文档列出的失败语义：401 凭据、402 额度、403 分组、429 限流、5xx 上游故障。 */
const REJECTION_MESSAGES: Record<number, string> = {
  401: '视频服务未接受凭据（HTTP 401），请核对 API Key 是否有效。',
  402: '视频服务额度不足（HTTP 402），请充值或调整用量后再提交。',
  403: '视频服务拒绝访问（HTTP 403），请核对该 Key 的分组权限。',
  404: '视频服务未找到该资源（HTTP 404）。',
  422: '视频参数未被接受（HTTP 422），请核对模型、时长与分辨率。',
  429: '视频服务限流（HTTP 429），重试后仍被拒绝，请稍后再提交。',
};

function object(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function taskId(value: unknown): string | null {
  return typeof value === 'string' && /^[a-zA-Z0-9_-]{1,160}$/.test(value) ? value : null;
}

const nativeClients = new WeakSet<LongXiaTransport>();
export const isNativeClient = (client:LongXiaTransport) => nativeClients.has(client);
export function longXiaTransport(): LongXiaTransport {
  const profile = VIDEO_BYOK.longxiabot;
  const client:LongXiaTransport = {
    async request(endpoint, init) {
      if (!endpoint.startsWith('/') || endpoint.startsWith('//')) throw new Error('无效的视频服务路径。');
      const credential = readLongXiaCredential();
      if (!credential) throw new Error('LongXiaBot 授权不可用，请在服务中心检查。');
      return fetch(profile.baseUrl + endpoint, {
        method: init.method,
        headers: { Authorization: `Bearer ${credential}`, Accept: 'application/json', 'Content-Type': 'application/json' },
        ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
        redirect: 'manual',
        signal: AbortSignal.timeout(120_000),
      });
    },
  };
  nativeClients.add(client);
  return Object.freeze(client);
}

export async function submitLongXiaVideo(input: LongXiaVideoInput, transport: LongXiaTransport): Promise<string> {
  const mode = input.mode ?? 'image2video';
  if (!/^[a-zA-Z0-9_.-]{1,100}$/.test(input.model) || !input.prompt.trim() || input.prompt.length > 10_000 ||
      !/^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/]+=*$/.test(input.image) ||
      input.image.length > 21_000_000 || !Number.isInteger(input.duration) || input.duration < 4 || input.duration > 15 ||
      !['text2video','image2video','first_last_frame','reference2video','video2video'].includes(mode) ||
      (input.bitrateMode !== undefined && !['standard','high'].includes(input.bitrateMode)) ||
      (input.negativePrompt !== undefined && input.negativePrompt.length > 2_000) ||
      (input.seed !== undefined && (!Number.isInteger(input.seed) || input.seed < 0 || input.seed > 2_147_483_647))) {
    throw new Error('视频生成参数无效。');
  }
  // 只发服务商文档里存在的字段；可选字段未传时不发，交给服务端默认值。
  const payload: Record<string, unknown> = {
    model: input.model, prompt: input.prompt, mode, image: input.image, duration: input.duration,
    resolution: input.resolution.toUpperCase(), aspect_ratio: input.aspectRatio,
    enable_audio: input.enableAudio ?? true,
  };
  if (input.negativePrompt) payload.negative_prompt = input.negativePrompt;
  if(mode==='first_last_frame'){
    const last=input.references?.[0];
    if(input.references?.length!==1||!last||!/^data:image\/(?:png|jpeg|webp);base64,[A-Za-z0-9+/]+=*$/.test(last)||
      input.image.length+last.length>21_000_000)throw Error('首尾帧无效。');
    delete payload.image;
    delete payload.mode;
    payload.first_frame=input.image;
    payload.last_frame=last;
  }else if(input.references?.length){
    const images=[input.image,...input.references];
    if(mode!=='reference2video'||images.length>9||images.some(u=>!/^data:image\/(?:png|jpeg|webp);base64,[A-Za-z0-9+/]+=*$/.test(u)) ||
      images.reduce((n,u)=>n+u.length,0)>21_000_000)throw Error('参考图组无效。');
    delete payload.image;
    payload.images=images;
  }
  if (input.bitrateMode) payload.bitrate_mode = input.bitrateMode;
  if (input.seed !== undefined) payload.seed = input.seed;

  let response: Response;
  // A rejected or lost response is not a reason to submit a paid job again.
  try {
    response = await transport.request('/videos', { method: 'POST', body: payload });
  } catch {
    throw new SubmissionUnknownError();
  }
  if (response.status === 429) throw new SubmissionUnknownError();
  if (!response.ok) {
    if (response.status >= 400 && response.status < 500 && response.status !== 408) {
      throw new ProviderRejectedError(response.status);
    }
    throw new SubmissionUnknownError();
  }
  const body = object(await response.json().catch(() => null));
  const id = taskId(body.id);
  if (!id) throw new SubmissionUnknownError();
  return id;
}

/** 有界轮询：间隔退避、总超时、可取消；只在 succeeded / failed 时返回，不猜中间态。 */
export async function pollLongXiaVideo(
  id: string, transport: LongXiaTransport,
  options: { intervalMs?: number; timeoutMs?: number; signal?: AbortSignal } = {},
): Promise<LongXiaTask> {
  const interval = Math.max(2_000, options.intervalMs ?? 5_000);
  const deadline = Date.now() + Math.max(30_000, options.timeoutMs ?? 15 * 60_000);
  let delay = interval;
  for (;;) {
    if (options.signal?.aborted) throw new Error('视频轮询已取消。');
    const task = await queryLongXiaVideo(id, transport);
    if (task.status === 'SUCCEEDED' || task.status === 'FAILED') return task;
    if (Date.now() + delay > deadline) throw new Error('视频轮询超时，任务仍在处理中；请用同一任务编号继续查询，不要重新提交。');
    await new Promise(resolve => setTimeout(resolve, delay));
    delay = Math.min(Math.round(delay * 1.5), 30_000);
  }
}

export async function queryLongXiaVideo(id: string, transport: LongXiaTransport): Promise<LongXiaTask> {
  if (!taskId(id)) throw new Error('任务编号无效。');
  const response = await transport.request('/videos/' + encodeURIComponent(id), { method: 'GET' });
  if (!response.ok) throw new ProviderRejectedError(response.status);
  const body = object(await response.json());
  if (taskId(body.id) !== id) throw new Error('服务返回的任务编号不匹配。');
  const metadata = object(body.metadata);
  const rawStatus = String(body.status ?? '').toLowerCase();
  const status = rawStatus === 'completed' || rawStatus === 'succeeded' ? 'SUCCEEDED' : rawStatus === 'failed' ? 'FAILED' :
    rawStatus === 'queued' ? 'QUEUED' : rawStatus === 'in_progress' || rawStatus === 'processing' ? 'RUNNING' : 'UNKNOWN';
  const amount = object(body.billing);
  const actualCostCny = amount.settled === true && amount.currency === 'CNY' && typeof amount.amount === 'number' &&
    Number.isFinite(amount.amount) && amount.amount >= 0 ? amount.amount : null;
  return {
    taskId: id, status,
    progress: typeof body.progress === 'number' && Number.isFinite(body.progress) ? body.progress : null,
    resultUrl: typeof metadata.url === 'string' ? metadata.url : null,
    actualCostCny,
  };
}

const forbidden = new BlockList();
for (const [network, bits] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8],
  ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24],
  ['192.168.0.0', 16], ['198.18.0.0', 15], ['198.51.100.0', 24], ['203.0.113.0', 24],
  ['224.0.0.0', 3],
] as const) forbidden.addSubnet(network, bits);

/** Download a provider-returned signed URL without forwarding the API key. */
export async function downloadLongXiaVideo(url: string, destination: string): Promise<{ bytes: number; sha256: string }> {
  const target = new URL(url);
  if (target.protocol !== 'https:' || target.username || target.password || target.port || isIP(target.hostname) ||
      !/^[a-z0-9.-]+\.[a-z]{2,}$/i.test(target.hostname) ||
      /\.(local|internal|localhost|home|lan|test|invalid|onion)$/i.test(target.hostname)) {
    throw new Error('视频下载地址无效。');
  }
  // 只解析本机可用的地址：优先 IPv4，没有 A 记录时用 IPv6（火山 TOS 的 CDN 域名在部分网络下只回 AAAA）。
  // 之前固定 family:4 会拿到空结果，地址为空再传给 https 就会 ERR_INVALID_IP_ADDRESS。
  const resolved = await lookup(target.hostname, { all: true, verbatim: true }).catch(() => []);
  const usable = resolved.filter(item => item.address && !forbidden.check(item.address));
  const chosen = usable.find(item => item.family === 4) ?? usable[0];
  if (!chosen) throw new Error('视频下载地址不可用。');
  const address = chosen.address;
  const family = chosen.family === 6 ? 6 : 4;
  const temporary = destination + '.part';
  const result = await new Promise<{ bytes: number; sha256: string }>((resolve, reject) => {
    const request = httpsRequest(target, {
      method: 'GET', servername: target.hostname,
      // Node 22 默认 autoSelectFamily，会以 all:true 调用 lookup 并要求返回地址数组；
      // 只按单地址回填会得到 ERR_INVALID_IP_ADDRESS。这里两种形态都支持。
      lookup: ((_hostname:string, options:unknown, callback:(error:null, value:string|{address:string;family:number}[], family?:number)=>void) => {
        if (options && typeof options === 'object' && (options as { all?: boolean }).all) {
          callback(null, [{ address, family }] as never);
          return;
        }
        callback(null, address, family);
      }) as never,
      timeout: 120_000,
    }, response => {
      if (response.statusCode !== 200) {
        response.resume();
        reject(new Error(`视频下载失败（HTTP ${response.statusCode ?? 0}）。`));
        return;
      }
      let bytes = 0;
      const hash = createHash('sha256');
      const limit = new Transform({
        transform(chunk: Buffer, _encoding, done) {
          bytes += chunk.length;
          if (bytes > 256 * 1024 * 1024) return done(new Error('视频文件超过允许大小。'));
          hash.update(chunk);
          done(null, chunk);
        },
      });
      void pipeline(response, limit, createWriteStream(temporary, { flags: 'w' })).then(
        () => resolve({ bytes, sha256: hash.digest('hex') }),
        reject,
      );
    });
    request.on('timeout', () => request.destroy(new Error('视频下载超时。')));
    request.on('error', reject);
    request.end();
  }).catch(async error => { await unlink(temporary).catch(() => undefined); throw error; });
  if (!result.bytes) {
    await unlink(temporary).catch(() => undefined);
    throw new Error('服务返回空视频。');
  }
  await rename(temporary, destination);
  return result;
}

export async function recoverLongXiaVideo(
  task: LongXiaTask, destination: string, transport: LongXiaTransport,
  downloadSigned: typeof downloadLongXiaVideo = downloadLongXiaVideo,
): Promise<{ bytes: number; sha256: string }> {
  if (task.status !== 'SUCCEEDED') throw new Error('视频任务尚未完成。');
  const recoverSigned = async () => {
    if (!task.resultUrl) throw Error('服务未提供可恢复的下载地址。');
    try { return await downloadSigned(task.resultUrl,destination); }
    catch (error) {
      if (!/HTTP (401|403|404|410)/.test(String(error))) throw error;
      const refreshed=await queryLongXiaVideo(task.taskId,transport);
      if (refreshed.status!=='SUCCEEDED' || !refreshed.resultUrl || refreshed.resultUrl===task.resultUrl) throw error;
      return downloadSigned(refreshed.resultUrl,destination);
    }
  };
  let response:Response;
  try {response = await transport.request('/videos/' + encodeURIComponent(task.taskId) + '/content', { method:'GET' });}
  catch(error){if(task.resultUrl) return recoverSigned();throw error;}
  if (([403,404,410,429].includes(response.status)||response.status>=500) && task.resultUrl) return recoverSigned();
  if (response.status >= 300 && response.status < 400) {
    const location = response.headers.get('location');
    if (!location) throw new Error('视频服务没有返回下载地址。');
    return downloadSigned(new URL(location, VIDEO_BYOK.longxiabot.baseUrl).href, destination);
  }
  if (!response.ok || !response.body) throw new Error(`视频下载失败（HTTP ${response.status}）。`);
  const temporary = destination + '.part';
  let bytes = 0;
  const hash = createHash('sha256');
  const limiter = new Transform({
    transform(chunk: Buffer, _encoding, callback) {
      bytes += chunk.length;
      if (bytes > 256 * 1024 * 1024) return callback(new Error('视频文件超过允许大小。'));
      hash.update(chunk);
      callback(null, chunk);
    },
  });
  try {
    await pipeline(Readable.fromWeb(response.body as import('node:stream/web').ReadableStream), limiter, createWriteStream(temporary, { flags:'w' }));
    if (!bytes) throw new Error('服务返回空视频。');
    await rename(temporary, destination);
    return { bytes, sha256:hash.digest('hex') };
  } catch (error) {
    await unlink(temporary).catch(() => undefined);
    throw error;
  }
}
