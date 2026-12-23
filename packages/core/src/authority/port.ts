/**
 * TaskAuthorityPort — LION OS 与任何任务 Authority 之间的唯一契约。
 *
 * 依 ADR-002 D1/D3/D4：任务状态与任务 ID 的唯一来源是 Authority。
 * LION OS 侧只做只读镜像，不做状态推导，不做重试决策。
 *
 * 设计约束（见 ADR-002 §3）：
 *  - capabilities() 必须诚实；缺能力返回 false，禁止 Adapter 内部用轮询"补齐"并不存在的能力。
 *  - Adapter 不实现重试策略（重试属 Authority 职责），只做传输层幂等重试。
 *  - Adapter 不写任务状态，只读 + 转发。
 */

/** Authority 可用性。这是 LION OS 内部唯一的状态机。 */
export type AuthorityAvailability = 'UNKNOWN' | 'REACHABLE' | 'UNAVAILABLE';

/**
 * 能力声明。缺省即 false —— 禁止假定。
 * 注意命名与后端无关：这里描述的是"有没有"，不是"怎么做"。
 */
export interface CapabilitySet {
  readonly submit: boolean;
  readonly cancel: boolean;
  readonly status: boolean;
  readonly eventStream: boolean;
  readonly result: boolean;
  readonly approvalGate: boolean;
  readonly retryPolicy: boolean;
  readonly multiProject: boolean;
}

export const NO_CAPABILITIES: CapabilitySet = Object.freeze({
  submit: false,
  cancel: false,
  status: false,
  eventStream: false,
  result: false,
  approvalGate: false,
  retryPolicy: false,
  multiProject: false,
});

/**
 * Authority 侧任务状态。LION OS 只读取，不产生。
 * ORPHANED 由 LION OS 标记（Authority 侧记录丢失），用于冻结执行面板等待人工裁定。
 */
export type TaskState =
  | 'QUEUED'
  | 'RUNNING'
  | 'VERIFYING'
  | 'BLOCKED_ON_GATE'
  | 'SUCCEEDED'
  | 'FAILED'
  | 'CANCELLED'
  | 'ORPHANED'
  | 'UNKNOWN';

/** 提交给 Authority 的目标描述。不含 task_id —— ID 只能由 Authority 签发。 */
export interface GoalSpec {
  /** LION OS 业务对象标识，仅用于溯源对账 */
  readonly workId: string;
  /** 意图草稿标识，非任务 ID */
  readonly intentId: string;
  readonly projectId: string;
  readonly goal: string;
  readonly constraints: readonly string[];
  readonly acceptanceCriteria: readonly string[];
}

/** Authority 受理回执。authorityTaskId 是全局唯一的任务身份。 */
export interface AuthorityTaskHandle {
  readonly authorityTaskId: string;
  readonly acceptedAt: string;
}

/** 只读快照。stale=true 时 UI 必须显式标注"缓存值"。 */
export interface TaskSnapshot {
  readonly state: TaskState;
  readonly progress: number;
  readonly updatedAt: string;
  readonly authorityVersion: string;
}

export type ArtifactKind = 'image' | 'video' | 'audio' | 'text' | 'project' | 'report';

/** 产物引用。不是文件路径猜测 —— 必须由 Authority 明确给出。 */
export interface ArtifactRef {
  readonly uri: string;
  readonly kind: ArtifactKind;
  readonly digest: string;
  readonly bytes?: number;
}

export interface TaskResult {
  readonly artifacts: readonly ArtifactRef[];
  readonly summary: string;
}

export type AuthorityEventType =
  | 'TASK_ACCEPTED'
  | 'TASK_STATE_CHANGED'
  | 'APPROVAL_REQUIRED'
  | 'APPROVAL_RESOLVED'
  | 'TASK_FINISHED';

export interface AuthorityEvent {
  readonly cursor: string;
  readonly type: AuthorityEventType;
  readonly authorityTaskId: string;
  readonly at: string;
  readonly payload: Readonly<Record<string, unknown>>;
}

export interface EventPage {
  readonly events: readonly AuthorityEvent[];
  readonly nextCursor: string;
}

export interface HealthReport {
  readonly available: boolean;
  readonly latencyMs: number;
  readonly version: string;
  readonly detail: string;
}

export type GateCategory = 'credential' | 'payment' | 'publication' | 'system';

export interface GateRequest {
  readonly gateId: string;
  readonly authorityTaskId: string;
  readonly category: GateCategory;
  readonly action: string;
  readonly reason: string;
  readonly risk: string;
  readonly recommendation: string;
}

export type GateDecision = 'APPROVE' | 'REJECT';

/** 错误码。UI 依码渲染文案，不依 message 做判断。 */
export type AuthorityErrorCode =
  | 'AUTHORITY_UNAVAILABLE'
  | 'CAPABILITY_MISSING'
  | 'NOT_FOUND'
  | 'CONFLICT'
  | 'TRANSPORT';

export class AuthorityError extends Error {
  readonly code: AuthorityErrorCode;
  readonly detail: string;

  constructor(code: AuthorityErrorCode, message: string, detail = '') {
    super(message);
    this.name = 'AuthorityError';
    this.code = code;
    this.detail = detail;
  }
}

export interface TaskAuthorityPort {
  capabilities(): CapabilitySet;
  health(): Promise<HealthReport>;
  submit(goal: GoalSpec): Promise<AuthorityTaskHandle>;
  status(authorityTaskId: string): Promise<TaskSnapshot>;
  cancel(authorityTaskId: string, reason: string): Promise<{ ok: boolean }>;
  result(authorityTaskId: string): Promise<TaskResult>;
  /** 可选能力。capabilities().eventStream 为 false 时调用方应降级为轮询。 */
  events(sinceCursor: string | null): Promise<EventPage>;
  approve(
    gateId: string,
    decision: GateDecision,
    actor: string,
    reason: string,
  ): Promise<{ ok: boolean; receipt: string }>;
}
