/**
 * LOOP04 PHASE 4 — 统一模型注册、任务路由与有界 GPU 资源调度。
 *
 * 边界（LOOP04 §七）：
 * - 这是 LION 现有业务任务系统内的调度组件，不是第二套 Agent Authority。
 * - 不签发任务、不改业务主键、不替代 Agent/Worker。
 * - 所有不可确认字段写 UNKNOWN；DISCOVERED 不等于 LOADABLE/EXECUTABLE。
 * - GPU 单卡大型生成任务默认串行；资源不足明确拒绝，不无限等待。
 */
import fs from 'node:fs';
import path from 'node:path';
import type { SystemSnapshot } from './gpu-resource-service.ts';

export type ModelStatus =
  | 'DISCOVERED' | 'VERIFIED' | 'LOADABLE' | 'EXECUTABLE'
  | 'BENCHMARKED' | 'BLOCKED' | 'UNKNOWN';

export interface RegisteredModel {
  readonly modelId: string;
  readonly name: string;
  readonly category: 'llm' | 'vlm' | 'asr' | 'embedding' | 'reranker' | 'audio' | 'image' | 'video' | 'other';
  readonly runtime: string;
  readonly localPath: string;
  readonly supportedTasks: readonly string[];
  readonly requiredVramGb: number | 'UNKNOWN';
  readonly requiredRamGb: number | 'UNKNOWN';
  readonly estimatedLoadTimeMs: number | 'UNKNOWN';
  readonly currentStatus: ModelStatus;
  readonly qualityLevel: 'UNKNOWN' | 'DRAFT' | 'STANDARD' | 'HIGH';
  readonly speedLevel: 'UNKNOWN' | 'FAST' | 'NORMAL' | 'SLOW';
  readonly costLevel: 'LOCAL' | 'UNKNOWN';
  readonly licenseStatus: string;
  readonly compatibleGpu: string;
  readonly maxConcurrency: number;
  readonly fallbackModelId: string | null;
  readonly evidenceRef?: string;
}

/** Catalog entry backed by the isolated CUDA probe. The Worker still owns the
 * actual invocation and Gateway remains the admission boundary. */
export function localVerifiedModelCatalog(): readonly RegisteredModel[] {
  return [{
    modelId: 'vlm-qwen2.5-vl-3b-q4km',
    name: 'Qwen2.5-VL-3B-Instruct',
    category: 'vlm',
    runtime: 'llama-mtmd-cli / LOCAL_MODEL_STACK Worker',
    localPath: './LOCAL_MODEL_STACK/models/vlm/Qwen2.5-VL-3B-Instruct-Q4_K_M.gguf',
    supportedTasks: ['image_understanding', 'qa'],
    requiredVramGb: 3,
    requiredRamGb: 4,
    estimatedLoadTimeMs: 1000,
    currentStatus: 'UNKNOWN',
    qualityLevel: 'STANDARD',
    speedLevel: 'NORMAL',
    costLevel: 'LOCAL',
    licenseStatus: 'LOCAL_RUNTIME_ONLY',
    compatibleGpu: 'CUDA compute capability >= 8.6',
    maxConcurrency: 1,
    fallbackModelId: null,
    evidenceRef: 'unverified',
  }];
}

export type TaskKind =
  | 'product_understanding' | 'copywriting' | 'planning'
  | 'image_understanding' | 'transcription' | 'embedding' | 'reranking'
  | 'tts' | 'cutout' | 'image_generation' | 'video_generation' | 'qa';

export interface RouteDecision {
  readonly taskKind: TaskKind;
  readonly selectedModelId: string | null;
  readonly executor: string;
  readonly reason: string;
  readonly rejected: readonly { modelId: string; reason: string }[];
}

export interface QueueItem {
  readonly id: string;
  readonly taskKind: TaskKind;
  readonly priority: 0 | 1 | 2 | 3;
  readonly modelId: string;
  readonly enqueuedAt: string;
  state: 'QUEUED' | 'RUNNING' | 'SUCCEEDED' | 'FAILED' | 'CANCELLED' | 'REJECTED';
  reason: string | undefined;
}

export interface RouteCheckpoint {
  readonly taskId: string;
  readonly taskKind: TaskKind;
  readonly modelId: string | null;
  readonly state: QueueItem['state'];
  readonly attempts: number;
  readonly updatedAt: string;
  readonly error: string | null;
}

export interface RouteCheckpointStore {
  load(taskId: string): RouteCheckpoint | null;
  save(checkpoint: RouteCheckpoint): void;
}

/** Small JSON store for restart recovery. It stores routing state only; no
 * prompts, credentials, customer data, or provider responses are persisted. */
export class JsonRouteCheckpointStore implements RouteCheckpointStore {
  readonly #filePath: string;
  constructor(filePath: string) { this.#filePath = filePath; }

  #read(): Record<string, RouteCheckpoint> {
    try {
      const raw = JSON.parse(fs.readFileSync(this.#filePath, 'utf8')) as unknown;
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
      return raw as Record<string, RouteCheckpoint>;
    } catch { return {}; }
  }

  load(taskId: string): RouteCheckpoint | null {
    const value = this.#read()[taskId];
    if (!value || value.taskId !== taskId || typeof value.updatedAt !== 'string') return null;
    return value;
  }

  save(checkpoint: RouteCheckpoint): void {
    if (!checkpoint.taskId || !checkpoint.updatedAt || checkpoint.attempts < 0) throw new Error('INVALID_ROUTE_CHECKPOINT');
    fs.mkdirSync(path.dirname(this.#filePath), { recursive: true });
    const data = this.#read();
    data[checkpoint.taskId] = checkpoint;
    const temp = `${this.#filePath}.${process.pid}.tmp`;
    fs.writeFileSync(temp, JSON.stringify(data, null, 2) + String.fromCharCode(10), { encoding: 'utf8', flag: 'w' });
    fs.renameSync(temp, this.#filePath);
  }
}

export interface LocalTaskClassification {
  readonly taskKind: TaskKind;
  readonly difficulty: 'LOW' | 'MEDIUM' | 'HIGH';
  readonly privacy: 'PUBLIC' | 'CUSTOMER' | 'SENSITIVE';
  readonly source: 'LOCAL_RULES' | 'LOCAL_MODEL';
}

/** Deterministic fallback used when the optional local model is unavailable or
 * emits malformed JSON. It never authorizes spending or external actions. */
export function classifyTaskDeterministically(input: string): LocalTaskClassification {
  const text = input.toLowerCase();
  const taskKind: TaskKind = /transcrib|字幕|语音|音频/.test(text) ? 'transcription'
    : /图片|image|视觉|sku|商品识别/.test(text) ? 'image_understanding'
      : /视频|video|镜头|剪辑/.test(text) ? 'planning'
        : /文案|caption|copy|标题|描述/.test(text) ? 'copywriting'
          : /计划|规划|research|研究|分析/.test(text) ? 'planning' : 'planning';
  const difficulty: LocalTaskClassification['difficulty'] = /发布|广告|付款|删除|外部|publish|payment|delete/.test(text)
    ? 'HIGH' : /跨境|商品|客户|customer|commerce/.test(text) ? 'MEDIUM' : 'LOW';
  const privacy: LocalTaskClassification['privacy'] = /key|token|密码|凭据|credential|secret/.test(text)
    ? 'SENSITIVE' : /客户|customer|订单|sku|商品/.test(text) ? 'CUSTOMER' : 'PUBLIC';
  return { taskKind, difficulty, privacy, source: 'LOCAL_RULES' };
}

export function parseLocalClassification(value: unknown): LocalTaskClassification | null {
  if (!value || typeof value !== 'object') return null;
  const candidate = value as Record<string, unknown>;
  const kinds: readonly TaskKind[] = ['product_understanding','copywriting','planning','image_understanding','transcription','embedding','reranking','tts','cutout','image_generation','video_generation','qa'];
  const levels = ['LOW','MEDIUM','HIGH'] as const;
  const privacy = ['PUBLIC','CUSTOMER','SENSITIVE'] as const;
  if (!kinds.includes(candidate.taskKind as TaskKind) || !levels.includes(candidate.difficulty as typeof levels[number]) || !privacy.includes(candidate.privacy as typeof privacy[number])) return null;
  return { taskKind: candidate.taskKind as TaskKind, difficulty: candidate.difficulty as typeof levels[number], privacy: candidate.privacy as typeof privacy[number], source: 'LOCAL_MODEL' };
}

/** 任务类型 → 允许的执行器与模型类别；不把所有任务都交给一个模型。 */
const ROUTE_TABLE: Readonly<Record<TaskKind, { categories: readonly string[]; executor: string; tasks: readonly string[] }>> = {
  product_understanding: { categories: ['vlm'], executor: 'LOCAL_MODEL_STACK Worker', tasks: ['image_understanding'] },
  copywriting: { categories: ['llm'], executor: 'LOCAL_MODEL_STACK Worker', tasks: ['copywriting'] },
  planning: { categories: ['llm'], executor: 'LION Agent', tasks: ['planning'] },
  image_understanding: { categories: ['vlm'], executor: 'LOCAL_MODEL_STACK Worker', tasks: ['image_understanding'] },
  transcription: { categories: ['asr'], executor: 'LOCAL_MODEL_STACK Worker', tasks: ['transcription'] },
  embedding: { categories: ['embedding'], executor: 'LOCAL_MODEL_STACK Worker', tasks: ['embedding'] },
  reranking: { categories: ['reranker'], executor: 'LOCAL_MODEL_STACK Worker', tasks: ['reranking'] },
  tts: { categories: ['audio'], executor: 'LOCAL_MODEL_STACK Worker', tasks: ['tts'] },
  cutout: { categories: ['image'], executor: 'ComfyUI', tasks: ['cutout', 'segmentation'] },
  image_generation: { categories: ['image'], executor: 'ComfyUI', tasks: ['txt2img', 'img2img'] },
  video_generation: { categories: ['video'], executor: 'FreeVideo + MiniMax H3', tasks: ['video_generation'] },
  qa: { categories: ['vlm', 'llm'], executor: 'LION QA + 人工审核', tasks: ['qa'] },
};

function statusWeight(s: ModelStatus): number {
  const order: readonly ModelStatus[] = ['EXECUTABLE', 'BENCHMARKED', 'LOADABLE', 'VERIFIED', 'DISCOVERED', 'UNKNOWN', 'BLOCKED'];
  const i = order.indexOf(s);
  return i < 0 ? 99 : i;
}

/** 选择模型：能力匹配 → 状态优先（实测优先）→ 许可证 → 备用模型。 */
export function routeTask(models: readonly RegisteredModel[], taskKind: TaskKind, snapshot?: SystemSnapshot | null): RouteDecision {
  const spec = ROUTE_TABLE[taskKind];
  const rejected: { modelId: string; reason: string }[] = [];
  if (!spec) {
    return { taskKind, selectedModelId: null, executor: 'UNKNOWN', reason: 'UNKNOWN_TASK_KIND', rejected };
  }
  const candidates = models.filter((m) =>
    spec.categories.includes(m.category) && m.supportedTasks.some((t) => spec.tasks.includes(t)));
  if (candidates.length === 0) {
    return { taskKind, selectedModelId: null, executor: spec.executor, reason: 'NO_CAPABLE_MODEL', rejected };
  }
  const sorted = [...candidates].sort((a, b) => statusWeight(a.currentStatus) - statusWeight(b.currentStatus));
  const picked = sorted.find((m) => {
    if (m.currentStatus === 'BLOCKED') {
      rejected.push({ modelId: m.modelId, reason: 'BLOCKED' });
      return false;
    }
    if (m.licenseStatus.startsWith('VERIFY') || m.licenseStatus.startsWith('UNVERIFIED')) {
      rejected.push({ modelId: m.modelId, reason: 'LICENSE_UNVERIFIED' });
      return false;
    }
    if (snapshot && typeof m.requiredVramGb === 'number' && snapshot.freeVramGb < m.requiredVramGb) {
      rejected.push({ modelId: m.modelId, reason: `INSUFFICIENT_VRAM need=${m.requiredVramGb} free=${snapshot.freeVramGb}` });
      return false;
    }
    return true;
  });
  if (!picked) {
    return { taskKind, selectedModelId: null, executor: spec.executor, reason: 'ALL_CANDIDATES_REJECTED', rejected };
  }
  return {
    taskKind,
    selectedModelId: picked.modelId,
    executor: spec.executor,
    reason: `selected=${picked.currentStatus} category=${picked.category}${picked.fallbackModelId ? ` fallback=${picked.fallbackModelId}` : ''}`,
    rejected,
  };
}

// Development-only planning route. USD per million tokens, short-context rate from Lazu /models.
export const astraReviewRoute = {
  provider:'lazu', model:'gpt-6.3-astra', effort:'high', url:'https://api.lazu.ai/v1/responses',
  input:8, cached:0.4, output:40,
} as const;

export interface AstraUsage {
  id:string; model:string; input:number; cached:number; output:number; estimatedUsd:number;
}

export function parseAstraUsage(value:unknown):AstraUsage {
  const r=value as {id:string;model:string;status:string;usage?:{
    input_tokens:number;output_tokens:number;total_tokens:number;input_tokens_details?:{cached_tokens:number}
  }};
  const u=r?.usage;
  const cached=u?.input_tokens_details?.cached_tokens ?? 0;
  if (!u || r.status!=='completed' || typeof r.id!=='string' || !/^[a-zA-Z0-9_-]{5,180}$/.test(r.id) ||
      r.model!==astraReviewRoute.model || ![u.input_tokens,u.output_tokens,cached].every(Number.isSafeInteger) ||
      cached<0 || cached>u.input_tokens || u.input_tokens<=0 || u.input_tokens>4096 || u.output_tokens<=0 ||
      u.output_tokens>512 || u.total_tokens!==u.input_tokens+u.output_tokens) throw Error('RECEIPT');
  const {input,output,cached:read}=astraReviewRoute;
  return {id:r.id,model:r.model,input:u.input_tokens,cached,output:u.output_tokens,
    estimatedUsd:((u.input_tokens-cached)*input+cached*read+u.output_tokens*output)/1e6};
}

/** Route only models returned by the connected customer's video account. */
export function routeAuthorizedVideo(modelId: string, accountModels: readonly string[], provider = 'longxiabot'): RouteDecision {
  const models: RegisteredModel[] = accountModels.map(id => ({
    modelId:id, name:id, category:'video', runtime:provider, localPath:'',
    supportedTasks:['video_generation'], requiredVramGb:'UNKNOWN', requiredRamGb:'UNKNOWN',
    estimatedLoadTimeMs:'UNKNOWN', currentStatus:'DISCOVERED', qualityLevel:'UNKNOWN',
    speedLevel:'UNKNOWN', costLevel:'UNKNOWN', licenseStatus:'PROVIDER_TERMS',
    compatibleGpu:'', maxConcurrency:1, fallbackModelId:null,
  }));
  return routeTask(models.filter(model => model.modelId === modelId), 'video_generation');
}

/** 有界串行 GPU 调度：P0 优先；同优先级 FIFO；大型生成任务串行；显式取消。 */
export class GpuScheduler {
  private readonly queue: QueueItem[] = [];
  private running: QueueItem | null = null;
  private seq = 0;
  private readonly snapshot: () => SystemSnapshot;

  constructor(snapshot: () => SystemSnapshot) {
    this.snapshot = snapshot;
  }

  getSnapshot(): SystemSnapshot { return this.snapshot(); }

  enqueue(taskKind: TaskKind, modelId: string, priority: 0 | 1 | 2 | 3 = 3): QueueItem {
    const item: QueueItem = {
      id: `q${++this.seq}`, taskKind, priority, modelId,
      enqueuedAt: new Date().toISOString(), state: 'QUEUED', reason: undefined,
    };
    this.queue.push(item);
    return item;
  }

  cancel(id: string): boolean {
    const item = this.queue.find((q) => q.id === id);
    if (!item || item.state !== 'QUEUED') return false;
    item.state = 'CANCELLED';
    return true;
  }

  /** 取出下一条可执行任务；大型模型串行，资源不足显式 REJECTED。 */
  next(): QueueItem | null {
    if (this.running && this.running.state === 'RUNNING') return null;
    const available = this.queue
      .filter((q) => q.state === 'QUEUED')
      .sort((a, b) => a.priority - b.priority || a.id.localeCompare(b.id));
    if (available.length === 0) return null;
    const snap = this.snapshot();
    if (snap.freeVramGb < snap.minimumVramGbForHeavyTask) {
      const item = available[0]!;
      item.state = 'REJECTED';
      item.reason = `INSUFFICIENT_VRAM free=${snap.freeVramGb} need=${snap.minimumVramGbForHeavyTask}`;
      return item;
    }
    const item = available[0]!;
    item.state = 'RUNNING';
    this.running = item;
    return item;
  }

  finish(id: string, ok: boolean, reason = ''): void {
    const item = this.queue.find((q) => q.id === id);
    if (!item) return;
    item.state = ok ? 'SUCCEEDED' : 'FAILED';
    item.reason = reason || undefined;
    if (this.running?.id === id) this.running = null;
  }

  list(): readonly QueueItem[] { return this.queue.map((q) => ({ ...q })); }
}

/**
 * Optional runtime health state for the existing router.
 * This is deliberately policy-only: Gateway still owns admission and the
 * scheduler above still owns execution order.  A disabled local model can
 * therefore fall back to rules/cloud routing without making Ollama mandatory.
 */
export type ModelHealthStatus = 'HEALTHY' | 'DEGRADED' | 'OPEN';

export interface ModelHealthState {
  readonly modelId: string;
  readonly status: ModelHealthStatus;
  readonly consecutiveFailures: number;
  readonly lastFailureCode: string | null;
  readonly lastFailureAt: string | null;
  readonly cooldownUntil: string | null;
  readonly lastLatencyMs: number | null;
}

export interface ModelHealthOptions {
  readonly failureThreshold?: number;
  readonly cooldownMs?: number;
  readonly now?: () => number;
}

/** Bounded, deterministic health state; no network calls and no hidden retries. */

// Only host-owned, pre-authorized candidates. Never accept a renderer's fallback list.
export interface SubmissionRoute<T> {
  tenant:string; project:string; scope:string; quality:string; mode:string; provider:string;
  model:string; credentialRevision:string; authorized:boolean; maxFen:number|null;
  send():Promise<T>;
}
export class DeclinedSubmission extends Error {
  readonly code:number;
  readonly waitMs:number;
  constructor(code:number,waitMs=0){super('未受理 '+code);this.code=code;this.waitMs=waitMs}
}
let submissionHealth:ModelHealthMonitor|undefined;
const probes=new WeakMap<ModelHealthMonitor,Set<string>>();
export async function dispatchSubmission<T>(primary:SubmissionRoute<T>,others:readonly SubmissionRoute<T>[],options:{
  ceilingFen:number|null; actualCostOnly?:boolean; health?:ModelHealthMonitor;
  bind:(r:SubmissionRoute<T>)=>void; wait?:(ms:number)=>Promise<void>;
}):Promise<T>{
  const health=options.health??(submissionHealth??=new ModelHealthMonitor({failureThreshold:2}));
  let busy=probes.get(health);
  if(!busy){busy=new Set<string>();probes.set(health,busy)}
  const routes=[primary,...others].filter(r=>r.authorized&&!!r.credentialRevision&&!!r.tenant&&!!r.project&&
    ['tenant','project','scope','quality','mode'].every(k=>r[k as keyof typeof r]===primary[k as keyof typeof r])&&
    (options.ceilingFen===null?options.actualCostOnly===true&&r===primary:
      r.maxFen!==null&&Number.isSafeInteger(r.maxFen)&&r.maxFen>0&&r.maxFen<=options.ceilingFen));
  if(!routes.includes(primary))throw Error('缺少授权或可验证的费用上限。');
  let attempts=0;
  const wait=options.wait??((ms:number)=>new Promise<void>(resolve=>setTimeout(resolve,ms)));
  for(const r of routes){
    const id=JSON.stringify([r.tenant,r.provider,r.model,r.credentialRevision]);
    const info=health.snapshot(id);
    if(attempts>=3||info.status==='OPEN'||busy.has(id))break;
    // isAvailable resets counters after cooldown. The failure code survives
    // until recordSuccess, keeping the half-open probe exclusive.
    if(info.lastFailureCode!==null)busy.add(id);
    try {
      while(attempts<3){
        options.bind(r);attempts++;
        try{
          const result=await r.send();
          health.recordSuccess(id);
          return result;
        }catch(err){
          // Missing acknowledgement is never a refusal. Reconcile the original intent.
          if(!(err instanceof DeclinedSubmission))throw err;
          health.recordFailure(id,String(err.code));
          if(err.code===401&&attempts<3&&routes[routes.indexOf(r)+1]?.provider===r.provider)break;
          if(err.code!==429&&err.code!==503)throw err;
          if(attempts>=3||!Number.isFinite(err.waitMs)||err.waitMs>30000)throw err;
          const backoff=250*2**(attempts-1)+Math.floor(Math.random()*120);
          await wait(Math.max(err.waitMs,backoff));
          // A rate-limited request stays on that credential. No rotation for quota.
          if(err.code===503&&routes[routes.indexOf(r)+1]&&routes[routes.indexOf(r)+1]?.provider!==r.provider)break;
        }
      }
    }finally{busy.delete(id)}
  }
  throw Error('原通道暂不可用，未找到已授权的等效备用。');
}

export class ModelHealthMonitor {
  readonly #failureThreshold: number;
  readonly #cooldownMs: number;
  readonly #now: () => number;
  readonly #states = new Map<string, {
    failures: number;
    lastFailureCode: string | null;
    lastFailureAt: number | null;
    cooldownUntil: number | null;
    lastLatencyMs: number | null;
  }>();

  constructor(options: ModelHealthOptions = {}) {
    this.#failureThreshold = Math.max(1, Math.floor(options.failureThreshold ?? 3));
    this.#cooldownMs = Math.max(0, Math.floor(options.cooldownMs ?? 30_000));
    this.#now = options.now ?? Date.now;
  }

  #state(modelId: string) {
    let state = this.#states.get(modelId);
    if (!state) {
      state = { failures: 0, lastFailureCode: null, lastFailureAt: null, cooldownUntil: null, lastLatencyMs: null };
      this.#states.set(modelId, state);
    }
    return state;
  }

  recordSuccess(modelId: string, latencyMs?: number): void {
    const state = this.#state(modelId);
    state.failures = 0;
    state.lastFailureCode = null;
    state.cooldownUntil = null;
    state.lastLatencyMs = latencyMs === undefined ? state.lastLatencyMs : Math.max(0, Math.floor(latencyMs));
  }

  recordFailure(modelId: string, code = 'UNKNOWN', latencyMs?: number): void {
    const state = this.#state(modelId);
    state.failures += 1;
    state.lastFailureCode = code;
    state.lastFailureAt = this.#now();
    state.lastLatencyMs = latencyMs === undefined ? state.lastLatencyMs : Math.max(0, Math.floor(latencyMs));
    if (state.failures >= this.#failureThreshold) state.cooldownUntil = this.#now() + this.#cooldownMs;
  }

  isAvailable(modelId: string): boolean {
    const state = this.#state(modelId);
    if (state.cooldownUntil === null) return true;
    if (this.#now() >= state.cooldownUntil) {
      state.cooldownUntil = null;
      state.failures = 0;
      return true;
    }
    return false;
  }

  snapshot(modelId: string): ModelHealthState {
    const state = this.#state(modelId);
    const available = this.isAvailable(modelId);
    const status: ModelHealthStatus = !available ? 'OPEN' : state.failures > 0 ? 'DEGRADED' : 'HEALTHY';
    return {
      modelId,
      status,
      consecutiveFailures: state.failures,
      lastFailureCode: state.lastFailureCode,
      lastFailureAt: state.lastFailureAt === null ? null : new Date(state.lastFailureAt).toISOString(),
      cooldownUntil: state.cooldownUntil === null ? null : new Date(state.cooldownUntil).toISOString(),
      lastLatencyMs: state.lastLatencyMs,
    };
  }
}

/** Apply health state to the existing deterministic route; healthy candidates
 * remain ordered by the existing capability/status rules, so this does not
 * create a second router or silently switch providers. */
export function routeTaskWithHealth(
  models: readonly RegisteredModel[],
  taskKind: TaskKind,
  health: ModelHealthMonitor,
  snapshot?: SystemSnapshot | null,
): RouteDecision {
  const unavailable = models.filter((model) => !health.isAvailable(model.modelId));
  const decision = routeTask(models.filter((model) => health.isAvailable(model.modelId)), taskKind, snapshot);
  if (unavailable.length === 0) return decision;
  const rejected = [
    ...unavailable.map((model) => ({ modelId: model.modelId, reason: 'HEALTH_OPEN' })),
    ...decision.rejected,
  ];
  return { ...decision, rejected, reason: decision.selectedModelId ? `${decision.reason} health_filtered` : decision.reason };
}

export interface BoundedRetryOptions {
  readonly maxAttempts?: number;
  readonly baseDelayMs?: number;
  readonly sleep?: (ms: number) => Promise<void>;
  readonly shouldRetry?: (error: unknown, attempt: number) => boolean;
}

export interface BoundedRetryResult<T> {
  readonly value: T;
  readonly attempts: number;
}

const defaultRetryable = (error: unknown): boolean => {
  const e = error as { status?: number; code?: string; name?: string } | null;
  return e?.status === 429 || e?.status === 503 || e?.status === 504 ||
    e?.code === 'ETIMEDOUT' || e?.code === 'ECONNRESET' || e?.name === 'AbortError';
};

/** Retry only explicitly transient failures, with a hard attempt ceiling. */
export async function withBoundedRetry<T>(operation: (attempt: number) => Promise<T>, options: BoundedRetryOptions = {}): Promise<BoundedRetryResult<T>> {
  const maxAttempts = Math.max(1, Math.min(3, Math.floor(options.maxAttempts ?? 2)));
  const baseDelayMs = Math.max(0, Math.min(5_000, Math.floor(options.baseDelayMs ?? 100)));
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const shouldRetry = options.shouldRetry ?? ((error: unknown) => defaultRetryable(error));
  let attempt = 0;
  while (attempt < maxAttempts) {
    attempt += 1;
    try {
      return { value: await operation(attempt), attempts: attempt };
    } catch (error) {
      if (attempt >= maxAttempts || !shouldRetry(error, attempt)) throw error;
      await sleep(baseDelayMs * 2 ** (attempt - 1));
    }
  }
  throw new Error('BOUNDED_RETRY_EXHAUSTED');
}

// Selection never grants permission to spend. Each remote provider needs its own quote and binding.
export type DirectorOffer={origin:string;model:string;catalog:string[];credentialOrigin:string;customer:boolean;allowed:boolean;upperFen:number|null};
export function directorRoute(job:'media'|'draft'|'copy'|'final-review',local:string,
  policy:{offline:boolean;settled:boolean;limitFen:number;flash?:DirectorOffer;advanced?:DirectorOffer}){
 const advanced=job==='final-review',remote=advanced||job==='copy';
 const offer=advanced?policy.advanced:policy.flash;
 const requested=remote?(offer?.model||(advanced?astraReviewRoute.model:'DeepSeek-V4.1-flash')):local;
 const preferred=remote?(offer?.origin||(advanced?new URL(astraReviewRoute.url).origin:null)):'local';
 const eligible=remote&&!!offer&&!policy.offline&&policy.settled&&offer.customer&&offer.allowed&&
   /^https:\/\/[a-z0-9.-]+(:[0-9]+)?$/i.test(offer.origin)&&offer.credentialOrigin===offer.origin&&
   offer.catalog.includes(requested)&&Number.isSafeInteger(offer.upperFen)&&offer.upperFen!==null&&
   offer.upperFen>=0&&Number.isSafeInteger(policy.limitFen)&&policy.limitFen>=offer.upperFen;
 return {job,requested,preferred,selected:eligible?requested:advanced?null:local,
   gatewayQuoteRequired:!!eligible,deferred:remote&&!eligible};
}

// Paid work never enters the local generation queue on a missing or expired offer.
export type ProductionMode='commercial'|'flagship'|'preview'|'assisted';
export type CreativeOp='generate'|'edit'|'boarding';
export interface ProductionEvidence {
  mode:ProductionMode; operation:CreativeOp; offline:boolean; credential:boolean;
  models:readonly string[]; model?:string|undefined; operationConfirmed:boolean;
  release:boolean; reviewed:boolean; historyBounded:boolean;
  maxFen:number|null; availableFen:number|null; balanceFen:number|null;
}
export function productionDecision(e:ProductionEvidence){
  const issues:string[]=[];
  const money=(v:number|null):v is number=>v!==null&&Number.isSafeInteger(v)&&v>=0;
  if(e.mode==='assisted')return {path:'ASSISTED',issues:['仅整理已授权素材，不提交生成。']} as const;
  if(e.mode==='preview')return {path:'LOCAL_PREVIEW',issues} as const;
  if(e.mode!=='commercial'&&e.mode!=='flagship')throw Error('POLICY');
  if(e.offline)issues.push('当前为离线会话');
  if(!e.credential)issues.push('当前工作区未加载商业服务授权');
  if(!e.model||!e.models.includes(e.model))issues.push('未匹配账户模型和有效报价');
  if(!e.operationConfirmed)issues.push('需核实本次操作权限');
  if(!e.release)issues.push('缺少本次素材外发授权');
  if(!e.historyBounded)issues.push('历史费用上界待核实');
  if(!money(e.maxFen)||!e.maxFen)issues.push('缺少单次费用上界');
  if(!money(e.balanceFen)||e.balanceFen<(e.maxFen??0))issues.push('钱包余额未确认或不足');
  if(!money(e.availableFen)||e.availableFen<(e.maxFen??0))issues.push('累计预算可用额待核对或不足');
  if(e.operation==='boarding'&&!e.reviewed)issues.push('需先通过母图与登车首尾帧审核');
  return {path:issues.length?'BLOCKED':'PAID',issues} as const;
}

// Selection only. Worker ownership and persistence remain with the existing product task.
export function planBusinessTask(input:{goal:string;items:number;cpu:number;freeMiB:number;online:boolean;success:number|null;policy?:'quality'|'speed'|'balanced'|'local'}){
 const catalog=/批量|分类|整理.*(?:图|商品)|商品.*(?:归档|去重)/.test(input.goal)
 const premium=!catalog&&/广告|商用|高端|宣传片/.test(input.goal)
 const policy=input.policy??(premium?'quality':'balanced')
 const concurrency=Math.min(6,Math.max(1,Math.floor(input.cpu/2)),Math.max(1,Math.floor(input.freeMiB/580)),input.success!==null&&input.success<.85?2:6)
 return {
  type:catalog?'CATALOG':premium?'COMMERCIAL_FILM':'GENERAL',policy,items:input.items,availableMiB:input.freeMiB,
  online:input.online,cpu:input.cpu,previousSuccess:input.success,accuracy:catalog?'hash + readback':'visual + human',
  complexity:premium?'high':input.items>=100?'batch':'small',deadline:input.goal.match(/\d+\s*(?:分钟|小时|天)内/)?.[0]??'unspecified',
  failureCost:premium?'paid generation':'local retry',sensitivity:'customer_private',networkAllowed:false,
  workers:catalog?Math.min(concurrency,input.items>0?Math.ceil(input.items/100):6):1,
  pi:catalog&&(input.items>=100||/核对|复核|检查|并行/.test(input.goal)),
  hermes:catalog&&/复核|多员工|深度检查/.test(input.goal),vendor:premium?'require verified commercial offer':'none',
  execution:catalog?'LOCAL_WORKER':'EXISTING_ROUTER',computerUse:false,needsHuman:premium?'product fidelity and release':'uncertain SKU and publication',
  fallback:premium?'stop on unverified offer':'preserve checkpoint',reason:catalog?'文件、摘要和图片检查交给本机批次处理。缺少分类依据时保留待核对项。':'保留商品约束，生成前核对授权与单次上限。'
 }
}

