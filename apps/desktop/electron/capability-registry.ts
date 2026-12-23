/**
 * LOOP28 Agent D —— AI 岗位真实能力注册表。
 *
 * 设计原则（与 reports/LOOP28/CONTRACTS_AND_BOUNDARIES.md 一致）：
 * - 岗位定义 ≠ 员工实例：数据库没有 employee Authority，employeeId 恒为 null、
 *   isRealInstance 恒为 false。禁止虚构 emp_xxx。
 * - 三个维度严格分离：
 *   1) capabilityStatus / canExecute 来自【真实后端健康探测】，不来自历史记录；
 *   2) activeTaskId / latestTaskId / lastResultId / runtimeState 来自【真实任务记录】；
 *   3) supportedActions / backendRef 来自【代码中真实存在的 handler】。
 * - 本文件零 I/O、零第二个 Authority：db 与所有探测/查询回调均由主控 A 注入。
 * - 商品保真链路 comfyui:fidelity、视频链路 moyu/timeline/render 一律复用，不重写。
 */

// 直接只读引用权威契约文件（不经过 core barrel，避免把无关模块拉入类型检查）。
// @ts-ignore -- 裸 tsc 命令未带 allowImportingTsExtensions；项目 tsconfig.base.json 已开启
import type {
  CapabilityStatus,
  EmployeeCapability,
  EmployeeRuntimeState,
} from '../../../packages/core/src/loop28/contracts.ts';

// ---------------------------------------------------------------- 注入契约

/** 只读数据库句柄（主进程 WorksDb.raw）。本模块不自行 open 数据库。 */
export interface CapabilityReadDb {
  prepare(sql: string): {
    get(...params: readonly unknown[]): Record<string, unknown> | undefined;
    all(...params: readonly unknown[]): Record<string, unknown>[];
  };
}

/** 一条真实任务记录，来源于 generation_request / production_task。 */
export interface CapabilityTaskRecord {
  /** 真实 request_id / task_id，缺数据不得传空串或假 ID */
  readonly taskId: string;
  /** 数据库原始 state（如 SUCCEEDED / BLOCKED / RETRY_CONCURRENCY / EXPORTED） */
  readonly state: string;
  readonly error: string | null;
  /** 真实产出 ID（params_json.outputAssetId 等），缺为 null */
  readonly resultId: string | null;
  readonly updatedAt: string;
}

export interface WorkerHealthSnapshot {
  /** 本地 worker 进程是否真实存活并可响应 */
  readonly alive: boolean;
  readonly lastError: string | null;
}

export interface ComfyHealthSnapshot {
  /** comfyui:health 真实健康探测结果 */
  readonly ok: boolean;
  readonly error?: string | null;
}

/**
 * 主控 A 注入的全部依赖。所有取数都通过回调完成，保证本模块纯函数、可单测。
 */
export interface CapabilityDeps {
  /** 只读 DB Authority 句柄（由 A 注入；本模块仅通过下方回调取数） */
  readonly db: CapabilityReadDb;
  /** 本地 Worker 存活探测：analysis/strategy/qa/moyu/timeline 的真实执行前提 */
  readonly workerHealth: () => WorkerHealthSnapshot;
  /** ComfyUI 保真链路健康探测（comfyui:health 同源） */
  readonly comfyHealth: () => Promise<ComfyHealthSnapshot>;
  /** 按 generation_request.kind 查最近一条历史任务；无记录返回 null */
  readonly generationKinds: (kinds: readonly string[]) => CapabilityTaskRecord | null;
  /** 按 roleId 查当前正在执行的任务（实时）；无则返回 null */
  readonly activeTaskQuery: (roleId: string) => CapabilityTaskRecord | null;
}

// ---------------------------------------------------------------- 岗位定义

type HealthSource = 'worker' | 'comfyui' | 'none';

interface RoleSpec {
  readonly roleId: string;
  readonly displayName: string;
  readonly responsibility: string;
  readonly healthSource: HealthSource;
  /** 必须都是 main.ts 中真实存在的 handler 字符串 */
  readonly supportedActions: readonly string[];
  /** generation_request.kind 过滤条件；空数组表示无对应任务种类 */
  readonly generationKinds: readonly string[];
  /** 真实后端标识；无真实后端为 null */
  readonly backendRef: string | null;
}

/**
 * 真实后端盘点（来自 main.ts 实测，见 reports/LOOP28/capabilities/BACKEND_AUDIT.md）：
 * - analysis:run(685) / strategy:generate(736) / creative:brief(1474) 走 worker → workerHealth
 * - qa:run(849) 走 worker + qa_result
 * - moyu:submit(981) / moyu:shot:submit(1098) / timeline:render(777) 走视频生产 Worker
 * - comfyui:fidelity(1784) / comfyui:generate(1673) / comfyui:health(1668) 走 comfyuiHealth
 * - creator_bd / store_operator 无任何真实 handler → NOT_CONNECTED
 */
const ROLE_SPECS: readonly RoleSpec[] = [
  {
    roleId: 'product_researcher',
    displayName: '商品研究员',
    responsibility: '商品事实与竞品研究',
    healthSource: 'worker',
    supportedActions: ['analysis:run', 'strategy:generate', 'creative:productDna', 'creative:brandDna', 'competitor:search'],
    generationKinds: [],
    backendRef: 'model:call(worker:llm/vlm)',
  },
  {
    roleId: 'image_designer',
    displayName: '图片设计师',
    responsibility: '商品场景图与保真合成',
    healthSource: 'comfyui',
    supportedActions: ['comfyui:fidelity', 'comfyui:generate'],
    generationKinds: ['IMAGE_GENERATION'],
    backendRef: 'comfyui:fidelity',
  },
  {
    roleId: 'video_director',
    displayName: '视频导演',
    responsibility: '参考视频分析与镜头方案',
    healthSource: 'worker',
    supportedActions: ['analysis:run', 'strategy:generate', 'creative:brief'],
    generationKinds: ['VIDEO_ANALYSIS', 'CREATIVE_PLANNING', 'VIDEO_REFERENCE_GENERATION'],
    backendRef: 'analysis:run',
  },
  {
    roleId: 'video_producer',
    displayName: '视频制作员',
    responsibility: '生成动态镜头与导出成片',
    healthSource: 'worker',
    supportedActions: ['moyu:submit', 'moyu:shot:submit', 'timeline:render'],
    generationKinds: ['VIDEO_SHOT_GENERATION'],
    backendRef: 'moyu:submit',
  },
  {
    roleId: 'qa_inspector',
    displayName: '内容质检员',
    responsibility: '商品一致性与成片质检',
    healthSource: 'worker',
    supportedActions: ['qa:run'],
    generationKinds: ['QUALITY_CHECK'],
    backendRef: 'qa:run',
  },
  {
    roleId: 'creator_bd',
    displayName: '达人 BD',
    responsibility: '达人研究与建联',
    healthSource: 'none',
    supportedActions: [],
    generationKinds: [],
    backendRef: null,
  },
  {
    roleId: 'store_operator',
    displayName: '店铺运营',
    responsibility: 'TikTok Shop / 独立站运营',
    healthSource: 'none',
    supportedActions: [],
    generationKinds: [],
    backendRef: null,
  },
];

// ---------------------------------------------------------------- 内部工具

function errorMessage(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

/** 探测失败按"不可用"处理，不让异常冒泡成假 CONNECTED。 */
function readWorker(deps: CapabilityDeps): WorkerHealthSnapshot {
  try {
    const h = deps.workerHealth();
    return { alive: Boolean(h?.alive), lastError: h?.lastError ?? null };
  } catch (e) {
    return { alive: false, lastError: errorMessage(e) };
  }
}

async function readComfy(deps: CapabilityDeps): Promise<ComfyHealthSnapshot> {
  try {
    const h = await deps.comfyHealth();
    return { ok: Boolean(h?.ok), error: h?.error ?? null };
  } catch (e) {
    return { ok: false, error: errorMessage(e) };
  }
}

/** 查询失败按"缺数据"处理：返回 null，绝不编造任务 ID。 */
function safeQuery<T>(fn: () => T): T | null {
  try {
    return fn();
  } catch {
    return null;
  }
}

/**
 * 真实任务 state → runtimeState。语义与 dashboardEmployees 的 FINAL 修正一致：
 * SUCCEEDED（及 production_task 的 EXPORTED）= DONE，不是 WAITING_APPROVAL。
 */
function mapRuntimeState(task: CapabilityTaskRecord | null): {
  runtimeState: EmployeeRuntimeState;
  failureReason: string | null;
} {
  if (!task) return { runtimeState: 'IDLE', failureReason: null };
  const state = (task.state ?? '').toUpperCase();
  if (['SUBMITTED', 'RUNNING', 'IN_PROGRESS'].includes(state)) {
    return { runtimeState: 'RUNNING', failureReason: null };
  }
  if (['SUCCEEDED', 'EXPORTED', 'DONE'].includes(state)) {
    return { runtimeState: 'DONE', failureReason: null };
  }
  if (state === 'AWAITING_REVIEW') {
    return { runtimeState: 'WAITING_APPROVAL', failureReason: null };
  }
  if (['FAILED', 'BLOCKED', 'ERROR'].includes(state)) {
    return { runtimeState: 'ERROR', failureReason: task.error || '处理失败' };
  }
  // RETRY_CONCURRENCY 等未知真实状态保持 IDLE，不臆造 RUNNING。
  return { runtimeState: 'IDLE', failureReason: null };
}

function buildCapability(
  spec: RoleSpec,
  deps: CapabilityDeps,
  worker: WorkerHealthSnapshot,
  comfy: ComfyHealthSnapshot,
  now: string,
): EmployeeCapability {
  const base = {
    roleId: spec.roleId,
    employeeId: null as string | null,
    isRealInstance: false,
    supportedActions: spec.supportedActions,
    statusUpdatedAt: now,
    displayName: spec.displayName,
    responsibility: spec.responsibility,
  };

  // 无真实后端：honest NOT_CONNECTED，不造空能力、不查历史记录。
  if (spec.healthSource === 'none') {
    return {
      ...base,
      capabilityStatus: 'NOT_CONNECTED',
      canExecute: false,
      activeTaskId: null,
      latestTaskId: null,
      lastResultId: null,
      runtimeState: 'NOT_CONNECTED',
      failureReason: null,
      backendRef: null,
    };
  }

  const probeOk = spec.healthSource === 'comfyui' ? comfy.ok : worker.alive;
  const capabilityStatus: CapabilityStatus = probeOk ? 'CONNECTED' : 'PARTIAL';
  // 仅当 CONNECTED 且本次探测 alive 时才可执行；历史记录不参与该判断。
  const canExecute = capabilityStatus === 'CONNECTED' && probeOk;

  // 历史任务记录（只用于展示 lastResultId / runtimeState，不推断可执行性）。
  const historical = safeQuery(() =>
    spec.generationKinds.length > 0 ? deps.generationKinds(spec.generationKinds) : null,
  );
  // 实时任务（由主控按 roleId 从 production_task / generation_request 查）。
  const active = safeQuery(() => deps.activeTaskQuery(spec.roleId));
  const { runtimeState, failureReason } = mapRuntimeState(active ?? historical);

  return {
    ...base,
    capabilityStatus,
    canExecute,
    activeTaskId: active?.taskId ?? null,
    latestTaskId: historical?.taskId ?? null,
    lastResultId: historical?.resultId ?? null,
    runtimeState,
    failureReason,
    backendRef: spec.backendRef,
  };
}

// ---------------------------------------------------------------- 导出 API

/**
 * 返回 7 个岗位的真实能力状态。
 *
 * 由于 comfyHealth 是异步探测（与 comfyui:health 同源），本函数为 async；
 * 主控 A 在 `employee:capabilities` handler 中 `await` 即可（IPC handler 本身已是 async）。
 */
export async function getEmployeeCapabilities(
  deps: CapabilityDeps,
): Promise<EmployeeCapability[]> {
  const now = new Date().toISOString();
  const worker = readWorker(deps);
  const comfy = await readComfy(deps);
  return ROLE_SPECS.map((spec) => buildCapability(spec, deps, worker, comfy, now));
}
