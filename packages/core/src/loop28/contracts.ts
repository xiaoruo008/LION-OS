/**
 * LOOP28 统一数据契约 —— Assistant / 审核 / AI 岗位 / 智能宇宙 的唯一公共类型。
 *
 * 约束（主控 Agent A 定义，所有并行 Agent 只读引用，不得另立平行结构）：
 * - 只返回真实存在的数据；缺字段返回 null，禁止生成假 ID（尤其 emp_xxx）。
 * - employeeId=null 表示"无独立员工实例"，与 capabilityStatus 是两个独立维度。
 * - 所有结果必须可追溯到 LION 数据或真实工具执行。
 * - 本文件零运行时依赖、零 I/O。
 */

// ---------------------------------------------------------------- 能力状态

export type CapabilityStatus = 'CONNECTED' | 'PARTIAL' | 'NOT_CONNECTED';
export type EmployeeRuntimeState =
  | 'IDLE'
  | 'RUNNING'
  | 'WAITING_APPROVAL'
  | 'DONE'
  | 'ERROR'
  | 'NOT_CONNECTED';

/**
 * AI 岗位能力单元。岗位定义 ≠ 员工实例。
 * employeeId=null 且 isRealInstance=false 是合法的"岗位执行单元"。
 */
export interface EmployeeCapability {
  readonly roleId: string;
  readonly employeeId: string | null;
  readonly isRealInstance: boolean;
  readonly capabilityStatus: CapabilityStatus;
  readonly canExecute: boolean;
  readonly activeTaskId: string | null;
  readonly latestTaskId: string | null;
  readonly lastResultId: string | null;
  readonly supportedActions: readonly string[];
  readonly statusUpdatedAt: string;
  // 展示层所需（来自真实数据，不虚构）
  readonly displayName: string;
  readonly responsibility: string;
  readonly runtimeState: EmployeeRuntimeState;
  readonly failureReason: string | null;
  readonly backendRef: string | null;
}

// ---------------------------------------------------------------- 审核

export type ReviewStatus = 'PENDING' | 'APPROVED' | 'REJECTED' | 'REVISION_REQUESTED';
export type ReviewDecisionKind = 'APPROVE' | 'REJECT' | 'REQUEST_REVISION';

/** 待审项。只从真实 asset + qa_result + generation_request 读取。 */
export interface ReviewItem {
  readonly reviewVersion?: string;
  readonly reviewId: string;
  readonly assetId: string;
  readonly assetType: string;
  readonly projectId: string;
  readonly productId: string | null;
  readonly previewPath: string | null;
  readonly previewUrl: string | null;
  readonly generationId: string | null;
  readonly reviewStatus: ReviewStatus;
  readonly createdAt: string;
  readonly qualitySummary: string | null;
  readonly sourceType: string;
  readonly label: string;
  readonly identityBlocked?: boolean;
  /** Eligible only for a fully decoded, source-linked local draft. Never a publishing permit. */
  readonly localReviewDigest?: string;
  readonly qualityIssue?: string | null;
  readonly fidelity?: {
    readonly creativeProvenanceVerified: boolean;
    readonly creativeStatus?: string;
    readonly missingActions?: readonly string[];
    readonly technicalStatus?: string;
    readonly humanStatus?: string;
    readonly productStatus: 'IDENTITY_VERIFIED' | 'PRODUCT_IDENTITY_FAIL' | 'NEEDS_REVIEW' | null;
  };
  readonly costCny?: number | null;
  readonly version?: number | null;
}

/**
 * 人工决策。复用 human_decision 表：
 *  decision_id=主键, project_id, stage='asset_review',
 *  subject=assetId, decision=APPROVE/REJECT/REQUEST_REVISION,
 *  rationale=JSON{reason,correction,actorId,reviewId}
 */
export interface ReviewDecision {
  readonly requestId?: string;
  readonly reviewVersion?: string;
  readonly reviewId: string;
  readonly assetId: string;
  readonly decision: ReviewDecisionKind;
  readonly reason: string;
  readonly correction: string | null;
  readonly actorId: string;
  readonly createdAt: string;
  readonly reuseForSku?: boolean;
  readonly localReview?: { digest: string; productChecked: boolean; motionChecked: boolean };
  readonly atMs?: number;
}

// ---------------------------------------------------------------- Assistant

export type AssistantRole = 'user' | 'assistant' | 'tool';

export interface AssistantMessage {
  readonly conversationId: string;
  readonly messageId: string;
  readonly role: AssistantRole;
  readonly content: string;
  readonly createdAt: string;
  readonly toolCalls: readonly string[];
  readonly resultReferences: readonly string[];
}

export interface AssistantToolResult {
  readonly toolName: string;
  readonly success: boolean;
  readonly structuredData: unknown;
  readonly userMessage: string;
  readonly relatedTaskId: string | null;
  readonly relatedAssetId: string | null;
  /** 仅内部诊断使用，不展示给终端用户 */
  readonly errorCode: string | null;
}

export interface AssistantChatRequest {
  readonly conversationId?: string;
  readonly message: string;
  readonly projectId?: string | null;
}

export interface AssistantChatResponse {
  readonly conversationId: string;
  readonly message: AssistantMessage;
  readonly toolResults: readonly AssistantToolResult[];
  /** 前端据此执行真实导航；null 表示无需导航 */
  readonly navigation: AssistantNavigation | null;
}

export interface AssistantNavigation {
  /** App Shell 的稳定 screen key（如 'review-center'）或 'review-item' */
  readonly target: 'review-center' | 'review-item' | 'dashboard' | 'visual';
  readonly assetId?: string;
  readonly reviewId?: string;
  readonly projectId?: string;
}

// ---------------------------------------------------------------- 审核队列聚合

export interface ReviewQueue {
  readonly total: number;
  readonly items: readonly ReviewItem[];
  readonly generatedAt: string;
}

// ---------------------------------------------------------------- 稳定 IPC 通道
// 所有通道必须经过 preload 白名单（由主控 A 集成）。

export const LOOP28_CHANNELS = {
  assistantChat: 'assistant:chat',
  assistantHistory: 'assistant:history',
  assistantTools: 'assistant:tools',
  reviewList: 'review:list',
  reviewDetail: 'review:detail',
  reviewDecide: 'review:decide',
  employeeCapabilities: 'employee:capabilities',
} as const;

export type Loop28Channel = (typeof LOOP28_CHANNELS)[keyof typeof LOOP28_CHANNELS];

// ---------------------------------------------------------------- 工具注册表

export type AssistantToolName =
  | 'get_workspace_summary'
  | 'list_pending_reviews'
  | 'get_review_detail'
  | 'get_task_status'
  | 'get_task_failure_reason'
  | 'open_review_center'
  | 'open_review_item';

export interface AssistantToolDescriptor {
  readonly name: AssistantToolName;
  readonly description: string;
  readonly kind: 'rule' | 'model';
  readonly requiresApproval: boolean;
}
