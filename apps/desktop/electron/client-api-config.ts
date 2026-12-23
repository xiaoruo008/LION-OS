/**
 * LOOP05 客户 API 配置中心。
 *
 * - DeepSeek / 图片 / Seedance 三个 Provider 独立保存、独立测试、独立启停。
 * - 所有值通过 DPAPI vault 落盘（secrets.ts），renderer 永远看不到密钥值。
 * - 未配置或未确认服务商适配器时，只返回真实等待状态，绝不伪造 PASS。
 */

import {get as getHttps} from 'node:https';
import {resolveCatalogHost} from './hermes-public-research.ts';
import { audit } from './paths.ts';
import { configuredMoyuVideoAccount, orderVideoModels } from './moyu.ts';
import { VIDEO_BYOK, isVideoByokId, probeVideoByok, videoByokIds, videoByokStatus } from './video-byok.ts';
import type { ClientProviderId } from '../../../packages/core/src/ipc/contract.ts';
import {
  deleteVaultSecret,
  hasCredential,
  readVaultSecret,
  recordProbe,
  saveVaultSecret,
  setVaultSecretEnabled,
  vaultMeta,
  type ProbeRecord,
} from './secrets.ts';

export type { ClientProviderId };

interface FieldSpec {
  readonly key: string;
  readonly label: string;
  readonly kind: 'secret' | 'text';
  readonly default: string;
}

export interface ClientApiFieldView {
  readonly key: string;
  readonly label: string;
  readonly kind: 'secret' | 'text';
  readonly value: string;
  readonly configured: boolean;
}

export interface ClientApiProviderView {
  readonly id: ClientProviderId;
  readonly label: string;
  readonly capability: 'LLM' | 'IMAGE' | 'VIDEO';
  readonly capabilityLabel: '大语言模型' | '生图' | '生视频';
  readonly status:
    | 'WAITING_FOR_CONFIGURATION'
    | 'CONFIGURED'
    | 'DISABLED'
    | 'REACHABLE_ADAPTER_UNVERIFIED'
    | 'INVALID';
  readonly enabled: boolean;
  readonly updatedAt: string | null;
  readonly fields: readonly ClientApiFieldView[];
  readonly lastTest?: ClientApiTestResult;
}

export interface ClientApiTestResult {
  readonly provider: ClientProviderId;
  readonly status: string;
  readonly detail: string;
  readonly httpStatus: number | null;
  readonly at: string;
  readonly videoModels?: readonly string[];
}

const PROVIDERS: ReadonlyArray<{
  id: ClientProviderId;
  label: string;
  capability: ClientApiProviderView['capability'];
  capabilityLabel: ClientApiProviderView['capabilityLabel'];
  fields: readonly FieldSpec[];
  aliases?: ReadonlyArray<{ whenKey: string; whenValue: string; target: string }>;
}> = [
  ...(['astra','flash'] as const).map(id=>{
    const high=id==='astra',prefix='LION_CUSTOMER_'+id.toUpperCase();
    return {id,label:high?'Lazu · GPT-6.3 Astra（高级审阅）':'Flash（官方或中转）',capability:'LLM' as const,capabilityLabel:'大语言模型' as const,
     fields:[{key:prefix+'_KEY',label:'该地址专用 API Key',kind:'secret' as const,default:''},
       {key:prefix+'_BASE_URL',label:'HTTPS 服务根地址',kind:'text' as const,default:high?'https://api.lazu.ai':'https://api.deepseek.com'},
       {key:prefix+'_MODEL',label:'模型 ID',kind:'text' as const,default:high?'gpt-6.3-astra':'deepseek-v4-flash'}]};
  }),
  {
    id: 'deepseek',
    label: 'DeepSeek（任务理解 / 文案）',
    capability: 'LLM',
    capabilityLabel: '大语言模型',
    fields: [
      { key: 'DEEPSEEK_API_KEY', label: 'API Key', kind: 'secret', default: '' },
      // FINAL LOOP §4.1：DeepSeek 唯一认可路径 = Moyu 网关。默认地址指向 Moyu，
      // 禁止把 api.deepseek.com 作为本项目 DeepSeek 接入渠道。
      { key: 'DEEPSEEK_BASE_URL', label: '接口地址', kind: 'text', default: 'https://www.moyu.cn' },
      { key: 'DEEPSEEK_MODEL', label: '模型', kind: 'text', default: 'DeepSeek-V4.1-flash' },
    ],
  },
  {
    id: 'image',
    label: '图片生成服务商',
    capability: 'IMAGE',
    capabilityLabel: '生图',
    fields: [
      { key: 'IMAGE_API_KEY', label: 'API Key', kind: 'secret', default: '' },
      { key: 'IMAGE_PROVIDER', label: '服务商', kind: 'text', default: '' },
      { key: 'IMAGE_BASE_URL', label: '接口地址', kind: 'text', default: '' },
      { key: 'IMAGE_MODEL', label: '模型', kind: 'text', default: '' },
      { key: 'IMAGE_SIZE', label: '默认尺寸', kind: 'text', default: '1080x1920' },
      { key: 'IMAGE_QUALITY', label: '画质', kind: 'text', default: 'standard' },
      { key: 'IMAGE_TIMEOUT', label: '超时（毫秒）', kind: 'text', default: '120000' },
    ],
    aliases: [{ whenKey: 'IMAGE_PROVIDER', whenValue: 'OPENAI_COMPATIBLE', target: 'OPENAI_API_KEY' }],
  },
  {
    id: 'seedance',
    label: '魔芋 AI / Seedance',
    capability: 'VIDEO',
    capabilityLabel: '生视频',
    fields: [
      { key: 'SEEDANCE_API_KEY', label: 'API Key', kind: 'secret', default: '' },
      { key: 'SEEDANCE_PROVIDER', label: '服务商', kind: 'text', default: '' },
      { key: 'SEEDANCE_BASE_URL', label: '接口地址', kind: 'text', default: '' },
      { key: 'SEEDANCE_MODEL', label: '模型', kind: 'text', default: '' },
      { key: 'SEEDANCE_DEFAULT_RESOLUTION', label: '默认分辨率', kind: 'text', default: '1080x1920' },
      { key: 'SEEDANCE_DEFAULT_ASPECT_RATIO', label: '默认比例', kind: 'text', default: '9:16' },
      { key: 'SEEDANCE_TIMEOUT', label: '超时（毫秒）', kind: 'text', default: '600000' },
    ],
    aliases: [{ whenKey: 'SEEDANCE_PROVIDER', whenValue: 'MOYU', target: 'MOYU_API_TOKEN' }],
  },
  ...videoByokIds.map((id) => ({
    id, label: VIDEO_BYOK[id].label, capability: 'VIDEO' as const, capabilityLabel: '生视频' as const,
    fields: [{ key: VIDEO_BYOK[id].credential, label: 'API Key', kind: 'secret' as const, default: '' }],
  })),
];

function spec(id: ClientProviderId) {
  const found = PROVIDERS.find((p) => p.id === id);
  if (!found) throw new Error(`未知 Provider：${id}`);
  return found;
}

function fieldValue(key: string, fallback: string): string {
  if(key.startsWith('LION_CUSTOMER_'))return readVaultSecret(key)??fallback;
  // A saved key without a saved host predates the new default. Never redirect it.
  if (key === 'DEEPSEEK_BASE_URL' || key === 'DEEPSEEK_MODEL') {
    const saved = readVaultSecret(key);
    if (saved) return saved;
    if (key === 'DEEPSEEK_BASE_URL' && (vaultMeta('DEEPSEEK_API_KEY').stored || hasCredential('DEEPSEEK_API_KEY'))) {
      return process.env.DEEPSEEK_BASE_URL?.trim() || 'https://www.moyu.info';
    }
  }
  return process.env[key]?.trim() || fallback;
}

function providerView(id: ClientProviderId): ClientApiProviderView {
  const p = spec(id);
  const keySpec = p.fields.find((f) => f.kind === 'secret');
  const keyMeta = keySpec ? vaultMeta(keySpec.key) : null;
  const hasKey = keyMeta?.stored === true || (keySpec ? hasCredential(keySpec.key) : false);
  const enabled = keyMeta?.stored ? keyMeta.enabled : hasKey;
  const updatedAt = keyMeta?.updatedAt ?? null;

  let status: ClientApiProviderView['status'] = 'WAITING_FOR_CONFIGURATION';
  if (hasKey) status = enabled ? 'CONFIGURED' : 'DISABLED';

  const lastTest = isVideoByokId(id) ? videoByokStatus(id) : undefined;
  return {
    id,
    label: p.label,
    capability: p.capability,
    capabilityLabel: p.capabilityLabel,
    status,
    enabled,
    updatedAt,
    ...(lastTest ? { lastTest } : {}),
    fields: p.fields.map((f) => ({
      key: f.key,
      label: f.label,
      kind: f.kind,
      // 密钥永不回传；只回传是否已配置。
      value: f.kind === 'secret' ? '' : fieldValue(f.key, f.default),
      configured: f.kind === 'secret' ? hasKey : Boolean(fieldValue(f.key, f.default)),
    })),
  };
}

export function clientApiList(): readonly ClientApiProviderView[] {
  return PROVIDERS.map((p) => providerView(p.id));
}

export function clientApiSave(
  id: ClientProviderId,
  fields: Record<string, string>,
): ClientApiProviderView {
  const p = spec(id);
  if (id === 'deepseek' && fields.DEEPSEEK_API_KEY?.trim()) {
    const current = fieldValue('DEEPSEEK_BASE_URL', 'https://www.moyu.cn');
    const host = (fields.DEEPSEEK_BASE_URL?.trim() || current).replace(/\/+$/, '');
    if (!['https://www.moyu.info','https://www.moyu.cn'].includes(host)) throw Error('请核对魔芋账户绑定的正式服务地址。');
    fields = { ...fields, DEEPSEEK_BASE_URL:host, DEEPSEEK_MODEL:fields.DEEPSEEK_MODEL?.trim() || fieldValue('DEEPSEEK_MODEL','DeepSeek-V4.1-flash') };
  }
  const allowed = new Set(p.fields.map((f) => f.key));
  for (const [key, value] of Object.entries(fields)) {
    if (!allowed.has(key)) throw new Error('配置项不属于此服务。');
    if (typeof value !== 'string') throw new Error('配置项必须是字符串。');
  }
  const secretKey = p.fields.find(f => f.kind === 'secret')?.key;
  const replacement = secretKey && fields[secretKey]?.trim();
  if (replacement && (/\s/.test(replacement) || replacement.length < 9 || replacement.length > 2048)) {
    throw new Error('请粘贴该服务的完整 API Key，去掉前后的引号及空白。');
  }
  const base = p.fields.find(f => f.key.endsWith('_BASE_URL'));
  const requestedBase = base && fields[base.key]?.trim();
  if (base && requestedBase && requestedBase !== fieldValue(base.key, base.default)) {
    let address: URL;
    try { address = new URL(requestedBase); }
    catch { throw new Error('请输入有效的 HTTPS 服务地址。'); }
    if (address.protocol !== 'https:' || address.username || address.password || address.search || address.hash) {
      throw new Error('服务地址须为 HTTPS，并且不能包含凭据、参数或片段。');
    }
    if (id === 'deepseek' && !['https://www.moyu.info', 'https://www.moyu.cn'].includes(address.origin)) {
      throw new Error('此项仅用于魔芋的 DeepSeek 服务。');
    }
    if (secretKey && (vaultMeta(secretKey).stored || hasCredential(secretKey)) && !replacement) {
      throw new Error('修改服务地址时，请重新输入这个地址对应的 API Key。');
    }
  }
  if(id==='astra'||id==='flash'){
    const model=p.fields.find(f=>f.key.endsWith('_MODEL'))!;
    const chosen=fields[model.key]?.trim()||fieldValue(model.key,model.default);
    const host=requestedBase||fieldValue(base!.key,base!.default);
    if(!/^https:\/\/[a-z0-9.-]+\.[a-z]{2,}$/.test(host)||new URL(host).origin!==host||
       !/^[a-zA-Z0-9_.:/-]{1,96}$/.test(chosen))throw Error('请核对服务根地址及模型 ID。');
    if(replacement)fields={...fields,[secretKey!]:JSON.stringify({host,token:replacement}),[base!.key]:host,[model.key]:chosen};
  }
  for (const [key, value] of Object.entries(fields)) {
    if (!value.trim()) continue;
    saveVaultSecret(key, value, true);
  }

  for (const alias of p.aliases ?? []) {
    const when = fields[alias.whenKey] ?? fieldValue(alias.whenKey, '');
    const secretKey = p.fields.find((f) => f.kind === 'secret')?.key;
    const secret = secretKey ? fields[secretKey] : undefined;
    if (when.trim().toUpperCase() === alias.whenValue && secret?.trim()) {
      saveVaultSecret(alias.target, secret, true);
    }
  }

  audit('clientapi.save', { provider: id, fields: Object.keys(fields).length });
  return providerView(id);
}

export function clientApiDelete(id: ClientProviderId): ClientApiProviderView {
  const p = spec(id);
  for (const f of p.fields) deleteVaultSecret(f.key);
  for (const alias of p.aliases ?? []) deleteVaultSecret(alias.target);
  audit('clientapi.delete', { provider: id });
  return providerView(id);
}

export function clientApiSetEnabled(id: ClientProviderId, enabled: boolean): ClientApiProviderView {
  const p = spec(id);
  for (const f of p.fields) setVaultSecretEnabled(f.key, enabled);
  for (const alias of p.aliases ?? []) setVaultSecretEnabled(alias.target, enabled);
  audit('clientapi.setEnabled', { provider: id, enabled });
  return providerView(id);
}

function redact(text: string, secrets: readonly string[]): string {
  let out = text;
  for (const s of secrets) {
    if (s.length >= 4) out = out.split(s).join('[REDACTED]');
  }
  return out.slice(0, 600);
}

async function reachable(url: string, secrets: readonly string[], timeoutMs: number): Promise<{
  status: string;
  detail: string;
  httpStatus: number | null;
}> {
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) });
    const body = await res.text();
    return {
      status: res.ok ? 'REACHABLE_ADAPTER_UNVERIFIED' : 'INVALID',
      detail: redact(`HTTP ${res.status} ${body.slice(0, 200)}`, secrets),
      httpStatus: res.status,
    };
  } catch (error) {
    return {
      status: 'INVALID',
      detail: redact(error instanceof Error ? error.message : String(error), secrets),
      httpStatus: null,
    };
  }
}

export function customerDirector(id:'astra'|'flash'){
 const p=spec(id);
 const read=(suffix:string)=>{
    const field=p.fields.find(f=>f.key.endsWith(suffix))!;
    return fieldValue(field.key,field.default);
 };
 return {origin:read('_BASE_URL'),model:read('_MODEL')};
}

async function customerCatalog(id:'astra'|'flash',at:string):Promise<ClientApiTestResult>{
 const fail={provider:id,at,status:'FAIL',httpStatus:null,detail:'目录不可用，未发起推理。'};
 if(process.env.LION_EXPLICIT_OFFLINE==='1')return fail;
 try{
   const {origin,model}=customerDirector(id);
   const key=JSON.parse(readVaultSecret('LION_CUSTOMER_'+id.toUpperCase()+'_KEY')||'{}');
   if(!key.token||key.host!==origin)return fail;
   const addr=await resolveCatalogHost(origin);
   return await new Promise<ClientApiTestResult>(resolve=>{
     const request=getHttps(origin+'/v1/models',{agent:false,family:4,lookup:(_host,_opts,cb)=>cb(null,addr,4),
       signal:AbortSignal.timeout(12000),headers:{Authorization:'Bearer '+key.token,Accept:'application/json'}},r=>{
       let s='';r.setEncoding('utf8');
       r.on('data',chunk=>{s+=chunk;if(s.length>2000000)request.destroy(Error('limit'))});
       r.on('error',()=>resolve(fail));
       r.on('end',()=>{
         try{
           if(r.statusCode===200&&JSON.parse(s).data.some((m:{id:string})=>m.id===model)){
             resolve({provider:id,at,status:'PASS',httpStatus:200,detail:'目录中可见，价格和推理仍待核。',videoModels:[model]});return;
           }
         }catch{}
         resolve({...fail,httpStatus:r.statusCode??null});
       });
     });
     request.on('error',()=>resolve(fail));
   });
 }catch{return fail}
}
export async function clientApiTest(id: ClientProviderId): Promise<ClientApiTestResult> {
  if(id==='astra'||id==='flash')return customerCatalog(id,new Date().toISOString());
  if (isVideoByokId(id)) return probeVideoByok(id);
  const p = spec(id);
  const view = providerView(id);
  const at = new Date().toISOString();
  const keySpec = p.fields.find((f) => f.kind === 'secret');
  const apiKey = keySpec ? (process.env[keySpec.key] ?? readVaultSecret(keySpec.key) ?? '') : '';
  const secrets = apiKey ? [apiKey] : [];

  if (view.status === 'WAITING_FOR_CONFIGURATION' || view.status === 'DISABLED') {
    const result: ClientApiTestResult = {
      provider: id,
      status: view.status,
      detail: view.status === 'DISABLED' ? '该 Provider 已停用' : '尚未配置 API Key',
      httpStatus: null,
      at,
    };
    audit('clientapi.test', { provider: id, status: result.status });
    return result;
  }

  let result: ClientApiTestResult;
  if (id === 'deepseek') {
    // FINAL LOOP §4.1：DeepSeek 只经 Moyu 网关。Moyu 的模型端点是 /v1/models，
    // 不是 DeepSeek 官方的 /models。base 已是网关根，这里补 /v1/models。
    const base = fieldValue('DEEPSEEK_BASE_URL', 'https://www.moyu.cn').replace(/\/+$/, '');
    const modelEndpoint = /\/v1\/?$/.test(base) ? `${base}/models` : `${base}/v1/models`;
    const model = fieldValue('DEEPSEEK_MODEL', 'DeepSeek-V4.1-flash');
    if (!['https://www.moyu.info','https://www.moyu.cn'].includes(base)) return {provider:id,status:'FAIL',at,httpStatus:null,detail:'服务地址与授权不匹配。'};
    try {
      const res = await fetch(modelEndpoint, {
        headers: { Authorization: `Bearer ${apiKey}` },
        redirect: 'error',
        signal: AbortSignal.timeout(15000),
      });
      const body = await res.json().catch(() => null) as { data?: readonly { id?: string }[] } | null;
      const modelsOk = res.ok && Array.isArray(body?.data);
      const flash = modelsOk && (body?.data ?? []).some(item => item?.id === model);
      const probe: ProbeRecord = {
        status: modelsOk ? 'VALID' : 'INVALID',
        detail: redact(
          `HTTP ${res.status}；Moyu 模型列表${modelsOk ? '可用' : '不可用'}；${model}${flash ? ' 可见' : ' 未在列表中'}`,
          secrets,
        ),
        httpStatus: res.status,
        at,
        endpoint: modelEndpoint,
      };
      recordProbe('DEEPSEEK_API_KEY', probe);
      result = {
        provider: id,
        status: modelsOk && flash ? 'PASS' : 'FAIL',
        detail: probe.detail,
        httpStatus: res.status,
        at,
      };
    } catch (error) {
      const detail = redact(error instanceof Error ? error.message : String(error), secrets);
      recordProbe('DEEPSEEK_API_KEY', {
        status: 'INVALID', detail, httpStatus: null, at, endpoint: modelEndpoint,
      });
      result = { provider: id, status: 'FAIL', detail, httpStatus: null, at };
    }
  } else {
    const providerName = fieldValue(id === 'image' ? 'IMAGE_PROVIDER' : 'SEEDANCE_PROVIDER', '');
    const base = fieldValue(id === 'image' ? 'IMAGE_BASE_URL' : 'SEEDANCE_BASE_URL', '');
    if (!providerName || !base) {
      result = {
        provider: id,
        status: 'WAITING_FOR_PROVIDER_CONFIRMATION',
        detail: '请先确认实际购买的服务商、官方 API 文档和模型名，再配置适配器；不会假定接口兼容。',
        httpStatus: null,
        at,
      };
    } else if (id === 'seedance' && providerName.trim().toUpperCase() === 'MOYU') {
      const auth = await orderVideoModels(configuredMoyuVideoAccount());
      result = {
        provider:id, status:auth.models.length?'PASS':'FAIL',
        detail:auth.models.length?'视频账户返回了可识别的 Seedance 模型。费用仍需核对。' :
          auth.status===200?'视频账户没有返回受支持的 Seedance 模型。' :
          auth.status===403?'服务商拒绝访问。请核对令牌的模型分组、额度和 IP 限制。' :
          auth.status===401?'服务商未接受此视频授权。请核对后重新保存。':'视频服务暂未连接成功。',
        httpStatus:auth.status || null, at,
      };
    } else {
      const probe = await reachable(base.replace(/\/+$/, ''), secrets, id === 'seedance' ? 30000 : 15000);
      result = { provider: id, status: probe.status, detail: probe.detail, httpStatus: probe.httpStatus, at };
    }
  }

  audit('clientapi.test', { provider: id, status: result.status });
  return result;
}
