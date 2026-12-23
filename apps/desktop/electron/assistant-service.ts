/**
 * LOOP28 Agent B —— LION Assistant 后端（规则路由优先）
 *
 * 设计约束（见 reports/LOOP28/CONTRACTS_AND_BOUNDARIES.md）：
 * - 纯函数 + 依赖注入：不 import 任何 WorksDb / Worker 实例，不 new 第二个数据源。
 * - 规则工具确定性、零费用、不依赖模型质量门；assistantChat 默认不调用模型。
 * - 只返回真实数据；缺数据返回 null / 0 / 空数组，禁止假 ID、禁止把"没有进行中任务"说成"系统没有工作"。
 * - 审批类工具不在本注册表内（人类决策）；任务创建类工具标注为 model + requiresApproval，本轮不执行。
 *
 * 与 packages/core/src/loop28/contracts.ts 使用 type-only import（.js 扩展名是 NodeNext 标准写法；
 * type-only 在 node --experimental-strip-types 下被完全擦除，无运行时依赖）。
 */

import type {
  AssistantChatRequest,
  AssistantChatResponse,
  AssistantMessage,
  AssistantNavigation,
  AssistantToolDescriptor,
  AssistantToolName,
  AssistantToolResult,
  ReviewItem,
  ReviewQueue,
} from '../../../packages/core/src/loop28/contracts.js';

/* -------------------------------------------------------------------------- */
/* 依赖注入契约（由主控 Agent A 在 main.ts 中注入现成实例）                        */
/* -------------------------------------------------------------------------- */

export type SqlRow = Record<string, unknown>;

/** 仅接受 WorksDb.raw 的只读查询能力子集，不持有、不新建数据库连接。 */
export interface AssistantDbLike {
  readonly raw: {
    prepare(sql: string): {
      get(...params: unknown[]): SqlRow | undefined;
      all(...params: unknown[]): SqlRow[];
    };
  };
}

export interface WorkspaceSummaryData {
  readonly projectCount: number;
  readonly activeTasks: readonly { taskId: string; label: string; state: string; updatedAt: string }[];
  readonly pendingReview: readonly { assetId: string; label: string; createdAt: string }[];
  readonly recentResults: readonly { exportId: string; label: string; channel: string; createdAt: string }[];
  readonly nextAction: string;
}

export interface EmployeeStatusData {
  readonly employeeId: string | null;
  readonly roleId: string;
  readonly taskId: string | null;
  readonly status: 'IDLE' | 'RUNNING' | 'WAITING_APPROVAL' | 'DONE' | 'ERROR' | 'NOT_CONNECTED';
  readonly failureReason: string | null;
  readonly lastActivityAt: string | null;
}

export interface WorkerHealthData {
  readonly alive: boolean;
  readonly pid?: number | null;
  readonly lastError?: string | null;
  readonly model?: string | null;
  readonly device?: string | null;
}

export interface ModelCallResult {
  readonly ok: boolean;
  readonly output: unknown;
  readonly error: string | null;
  readonly model?: string | null;
  readonly device?: string | null;
}

export interface NavigationResult {
  readonly ok: boolean;
  readonly screen: string;
  readonly detail?: unknown;
}

/**
 * deps 全部可选：缺失时工具诚实返回"无可用数据"，绝不伪造。
 * 模型通道（workerHealth/modelCall）只供独立质量门测试注入，assistantChat 不会调用。
 */
export interface AssistantDeps {
  readonly repo?: {
    dashboardWorkspace(projectId?: string | undefined): WorkspaceSummaryData;
    dashboardEmployees(): EmployeeStatusData[];
  };
  readonly db?: AssistantDbLike | undefined;
  /** 接 C 的 listReviews；未接线时降级用 dashboardWorkspace().pendingReview。 */
  readonly listPendingReviews?: (input?: { projectId?: string | undefined; status?: string | undefined }) => ReviewQueue;
  /** 接 C 的 getReviewDetail；未接线时返回 null（不编造审核项）。 */
  readonly getReviewDetail?: (reviewId: string) => ReviewItem | null | undefined;
  readonly workerHealth?: (() => WorkerHealthData) | undefined;
  readonly modelCall?: ((payload: Record<string, unknown>) => Promise<ModelCallResult>) | undefined;
  /** 接 App Shell 的真实导航；未接线时 handleAssistantNav 返回确定性 screen 映射。 */
  readonly navigation?: ((nav: AssistantNavigation) => NavigationResult) | undefined;
  readonly audit?: ((event: string, payload: Record<string, unknown>) => void) | undefined;
}

/* -------------------------------------------------------------------------- */
/* 工具注册表                                                                  */
/* -------------------------------------------------------------------------- */

type ModelGatedToolName = 'create_image_task' | 'create_video_task' | 'create_content_qa_task';
export type AssistantToolNameExtended = AssistantToolName | ModelGatedToolName;

export interface AssistantToolDescriptorExtended
  extends Omit<AssistantToolDescriptor, 'name'> {
  readonly name: AssistantToolNameExtended;
}

/** 本轮实际启用的 7 个规则工具（与 contracts.ts 的 AssistantToolName 完全一致）。 */
const RULE_TOOLS: readonly AssistantToolDescriptor[] = [
  { name: 'get_workspace_summary', description: '读取真实工作台聚合：项目数、执行中任务、待审结果、最近导出与下一步建议。', kind: 'rule', requiresApproval: false },
  { name: 'list_pending_reviews', description: '列出真实待审核内容及其数量（来自审核队列或工作台资产）。', kind: 'rule', requiresApproval: false },
  { name: 'get_review_detail', description: '按真实 reviewId 读取单条审核详情；无记录返回空，不编造审核项。', kind: 'rule', requiresApproval: false },
  { name: 'get_task_status', description: '读取真实任务状态，区分执行中 / 等待审核 / 执行失败 / 最近完成。', kind: 'rule', requiresApproval: false },
  { name: 'get_task_failure_reason', description: '从 generation_request.error 与 production_task.rejected_json 读取真实失败原因。', kind: 'rule', requiresApproval: false },
  { name: 'open_review_center', description: '返回审核中心导航动作，最终审核决策仍由人类做出。', kind: 'rule', requiresApproval: false },
  { name: 'open_review_item', description: '携带真实 assetId / reviewId 返回单条审核导航；无真实条目时不导航。', kind: 'rule', requiresApproval: false },
];

/** 后续能力：仅标注，不执行；需模型质量门通过 + 人类审批后才可开放。 */
const MODEL_GATED_TOOLS: readonly AssistantToolDescriptorExtended[] = [
  { name: 'create_image_task', description: '【未开放·需模型质量门通过后开放】创建商品图片生成任务；当前为规则工具模式，不执行。', kind: 'model', requiresApproval: true },
  { name: 'create_video_task', description: '【未开放·需模型质量门通过后开放】创建视频生成任务；当前为规则工具模式，不执行。', kind: 'model', requiresApproval: true },
  { name: 'create_content_qa_task', description: '【未开放·需模型质量门通过后开放】创建内容质检任务；当前为规则工具模式，不执行。', kind: 'model', requiresApproval: true },
];

export function assistantTools(): AssistantToolDescriptor[] {
  return RULE_TOOLS.map((t) => ({ ...t }));
}

/** 供 UI 展示完整路线图：7 个启用工具 + 3 个未开放模型工具。 */
export function assistantToolsWithRoadmap(): AssistantToolDescriptorExtended[] {
  return [...RULE_TOOLS, ...MODEL_GATED_TOOLS].map((t) => ({ ...t }));
}

/* -------------------------------------------------------------------------- */
/* 会话存储（模块内内存 Map，非业务数据库）                                       */
/* -------------------------------------------------------------------------- */

type AssistantIntent =
  | 'GREETING'
  | 'TASK_STATUS'
  | 'REVIEW_HOWTO'
  | 'OPEN_PENDING_REVIEW'
  | 'TASK_FAILURE'
  | 'CREATE_TASK'
  | 'APPROVAL_REQUEST'
  | 'UNKNOWN';

interface ConversationState {
  messages: AssistantMessage[];
  lastIntent: AssistantIntent | null;
  lastTaskId: string | null;
  lastAssetId: string | null;
  lastReviewId: string | null;
}

const conversations = new Map<string, ConversationState>();

/** 测试用：清空内存会话，避免用例互相污染。 */
export function __resetAssistantStore(): void {
  conversations.clear();
}

function newId(prefix: string): string {
  const c = (globalThis as { crypto?: { randomUUID?: () => string } }).crypto;
  const rand = c?.randomUUID
    ? c.randomUUID()
    : `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
  return `${prefix}_${rand}`;
}

function makeMessage(
  conversationId: string,
  role: AssistantMessage['role'],
  content: string,
  toolCalls: readonly string[],
  resultReferences: readonly string[],
): AssistantMessage {
  return {
    conversationId,
    messageId: newId('msg'),
    role,
    content,
    createdAt: new Date().toISOString(),
    toolCalls: [...toolCalls],
    resultReferences: [...resultReferences],
  };
}

/* -------------------------------------------------------------------------- */
/* 确定性意图识别（关键词 + 正则，不调用模型）                                    */
/* -------------------------------------------------------------------------- */

const CONTEXT_REF = /^(它|这个|那个|详情|具体|为什么|为啥|原因|那么|那|继续|还有呢|然后呢|打开它|第一个|其中)[？?。!！，,\s]*$/;

function detectIntent(text: string, ctx: ConversationState | undefined): AssistantIntent {
  const q = text.trim().toLowerCase();

  // 上下文：简短指代沿用上一轮意图（如「详情」「它为什么失败」）。
  if (ctx?.lastIntent && CONTEXT_REF.test(q)) return ctx.lastIntent;

  // 权限类优先：审批决策一律不代办。
  if (/(批准|通过审核|审核通过|同意发布|驳回|拒绝通过|替我审核|帮我审核掉|直接通过|帮我通过)/.test(q)) {
    return 'APPROVAL_REQUEST';
  }
  // 任务创建类：明确标注为未开放的模型能力。
  if (/(创建|新建|生成|发起|添加|做一个|来一个).{0,8}(任务|图片|视频|质检|ugc)|(图片|视频|内容质检|ugc).{0,6}任务/.test(q)) {
    return 'CREATE_TASK';
  }
  // 失败原因优先于泛化的"任务"匹配。
  if (/(为什么|为啥|为何|怎么|哪里|什么原因|原因|咋).{0,12}(失败|报错|错误|没成功|不对)|(失败|报错|错误|没成功).{0,12}(为什么|为啥|原因|哪里|怎么回事)/.test(q)) {
    return 'TASK_FAILURE';
  }
  if (/(打开|查看|显示|给我看|进去|进).{0,8}(待审|审核|待审核|审核内容)|待审核内容|打开审核/.test(q)) {
    return 'OPEN_PENDING_REVIEW';
  }
  if (/(怎么|如何|怎样|咋).{0,6}(审核|审|复核)|审核流程|审核步骤|怎么审/.test(q)) {
    return 'REVIEW_HOWTO';
  }
  if (/(现在|当前|目前|眼下).{0,10}(什么|哪些|多少).{0,6}(任务|工作|进度)|有什么任务|有哪些任务|任务进度|任务状态|工作情况|工作进度|进行中|正在执行|最近完成|执行情况|都做了什么|进度如何/.test(q)) {
    return 'TASK_STATUS';
  }
  if (/^(你好|您好|嗨|哈喽|hi|hello|hey|在吗|你是谁|早上好|下午好)/i.test(q) || /(你好|您好)$/.test(q)) {
    return 'GREETING';
  }
  return 'UNKNOWN';
}

/* -------------------------------------------------------------------------- */
/* 真实数据聚合                                                                */
/* -------------------------------------------------------------------------- */

interface PendingEntry {
  readonly assetId: string;
  readonly reviewId: string | null;
  readonly label: string;
  readonly projectId: string | null;
}

interface FailedEntry {
  readonly taskId: string;
  readonly label: string;
  readonly reason: string;
}

interface TaskOverview {
  readonly active: readonly { taskId: string; label: string; state: string }[];
  readonly pending: readonly PendingEntry[];
  readonly failed: readonly FailedEntry[];
  readonly recentCount: number;
  readonly nextAction: string | null;
}

function text(v: unknown): string {
  return v === null || v === undefined ? '' : String(v);
}

function num(v: unknown): number {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
}

function parseJson(v: unknown): unknown {
  if (v === null || v === undefined || v === '') return null;
  if (typeof v !== 'string') return v;
  try {
    return JSON.parse(v) as unknown;
  } catch {
    return null;
  }
}

function reasonFromRow(row: SqlRow): string {
  const err = text(row['error']).trim();
  if (err) return err;
  const rejected = parseJson(row['rejected_json']);
  if (Array.isArray(rejected) && rejected.length > 0) {
    const parts = rejected.map((x) => {
      if (typeof x === 'string') return x.trim();
      if (x && typeof x === 'object') {
        const o = x as Record<string, unknown>;
        return text(o['reason'] ?? o['message'] ?? o['detail'] ?? o['error']).trim();
      }
      return '';
    }).filter(Boolean);
    if (parts.length > 0) return parts.join('；');
    return `有 ${rejected.length} 条被拒绝记录（真实数据未附文字原因）`;
  }
  return '';
}

function safeAll(deps: AssistantDeps, sql: string, params: readonly unknown[] = []): SqlRow[] {
  if (!deps.db) return [];
  try {
    return deps.db.raw.prepare(sql).all(...params);
  } catch {
    return [];
  }
}

function safeGetCount(deps: AssistantDeps, sql: string, params: readonly unknown[] = []): number {
  if (!deps.db) return 0;
  try {
    const row = deps.db.raw.prepare(sql).get(...params);
    return row ? num(row['c']) : 0;
  } catch {
    return 0;
  }
}

function collectOverview(projectId: string | null, deps: AssistantDeps): TaskOverview {
  const ws = deps.repo?.dashboardWorkspace(projectId ?? undefined);
  const active = (ws?.activeTasks ?? []).map((t) => ({
    taskId: t.taskId,
    label: t.label,
    state: t.state,
  }));

  // 待审：优先真实审核队列（C 通过 deps 注入）；未接线时降级读工作台资产。
  let pending: PendingEntry[] = [];
  if (deps.listPendingReviews) {
    try {
      const queue = deps.listPendingReviews({ status: 'PENDING', ...(projectId ? { projectId } : {}) });
      pending = (queue?.items ?? []).map((it) => ({
        assetId: it.assetId,
        reviewId: it.reviewId || null,
        label: it.label || it.assetType || '待审核内容',
        projectId: it.projectId || null,
      }));
    } catch {
      pending = [];
    }
  }
  if (pending.length === 0) {
    pending = (ws?.pendingReview ?? []).map((a) => ({
      assetId: a.assetId,
      reviewId: null,
      label: a.label,
      projectId: projectId,
    }));
  }

  // 失败：真实 generation_request.error / production_task.rejected_json；无 db 时降级员工视图。
  const filter = projectId ? ' AND project_id = ?' : '';
  const params = projectId ? [projectId] : [];
  const genRows = safeAll(deps,
    `SELECT request_id AS taskId, kind AS label, state, error, NULL AS rejected_json
     FROM generation_request WHERE state IN ('FAILED','BLOCKED')${filter}
     ORDER BY updated_at DESC LIMIT 5`, params);
  const prodRows = safeAll(deps,
    `SELECT task_id AS taskId, workflow_type AS label, state, rejected_json
     FROM production_task WHERE state IN ('FAILED','BLOCKED')${filter}
     ORDER BY updated_at DESC LIMIT 5`, params);
  let failed: FailedEntry[] = [
    ...genRows.map((r) => ({ taskId: text(r['taskId']), label: text(r['label']) || '生成任务', reason: reasonFromRow(r) })),
    ...prodRows.map((r) => ({ taskId: text(r['taskId']), label: text(r['label']) || '创作任务', reason: reasonFromRow(r) })),
  ].filter((f) => f.taskId.length > 0);
  if (failed.length === 0 && deps.repo) {
    failed = deps.repo.dashboardEmployees()
      .filter((e) => e.status === 'ERROR')
      .map((e) => ({
        taskId: e.taskId ?? '',
        label: e.roleId,
        reason: e.failureReason ?? '真实数据未记录失败原因',
      }))
      .filter((f) => f.taskId.length > 0);
  }

  const recentCount = (ws?.recentResults?.length ?? 0)
    + safeGetCount(deps, `SELECT COUNT(*) AS c FROM generation_request WHERE state = 'SUCCEEDED'${filter}`, params);

  return { active, pending, failed, recentCount, nextAction: ws?.nextAction ?? null };
}

/* -------------------------------------------------------------------------- */
/* 工具执行（纯函数：相同输入 + 相同 deps 数据 => 相同结论）                        */
/* -------------------------------------------------------------------------- */

function toolResult(
  toolName: AssistantToolName,
  success: boolean,
  structuredData: unknown,
  userMessage: string,
  extra: { taskId?: string | null; assetId?: string | null; errorCode?: string | null } = {},
): AssistantToolResult {
  return {
    toolName,
    success,
    structuredData,
    userMessage,
    relatedTaskId: extra.taskId ?? null,
    relatedAssetId: extra.assetId ?? null,
    errorCode: extra.errorCode ?? null,
  };
}

function joinLabels(items: readonly { label: string }[], max = 3): string {
  const labels = items.slice(0, max).map((i) => i.label);
  if (labels.length === 0) return '';
  return labels.join('、') + (items.length > max ? ' 等' : '');
}

function executeTool(
  name: AssistantToolName,
  args: { reviewId?: string; taskId?: string; overview: TaskOverview; projectId: string | null },
  deps: AssistantDeps,
): AssistantToolResult {
  const ov = args.overview;
  switch (name) {
    case 'get_workspace_summary': {
      const data = {
        activeCount: ov.active.length,
        pendingCount: ov.pending.length,
        failedCount: ov.failed.length,
        recentCount: ov.recentCount,
        nextAction: ov.nextAction,
      };
      const msg = ov.active.length || ov.pending.length || ov.failed.length || ov.recentCount
        ? `工作台概览：执行中 ${ov.active.length} 项、待审 ${ov.pending.length} 项、异常 ${ov.failed.length} 项、最近完成 ${ov.recentCount} 项。`
        : '工作台目前没有项目或任务记录。系统运行正常，只是暂时没有数据。';
      return toolResult(name, true, data, msg);
    }
    case 'list_pending_reviews': {
      return toolResult(name, true,
        { total: ov.pending.length, items: ov.pending },
        ov.pending.length > 0
          ? `当前有 ${ov.pending.length} 项待你审核：${joinLabels(ov.pending)}。`
          : '当前没有待审核内容。');
    }
    case 'get_review_detail': {
      const reviewId = args.reviewId ?? ov.pending.find((p) => p.reviewId)?.reviewId ?? null;
      if (!reviewId) {
        return toolResult(name, false, null, '没有找到可核对的真实审核编号，我不会编造审核项。', { errorCode: 'REVIEW_NOT_FOUND' });
      }
      let item: ReviewItem | null = null;
      if (deps.getReviewDetail) {
        try { item = deps.getReviewDetail(reviewId) ?? null; } catch { item = null; }
      }
      if (!item) {
        return toolResult(name, false, null, `审核项 ${reviewId} 当前没有可读取的详情。`, { errorCode: 'REVIEW_NOT_FOUND' });
      }
      return toolResult(name, true, item,
        `审核项 ${item.label || item.assetType}：${item.reviewStatus}，质量摘要 ${item.qualitySummary ?? '暂无'}。最终决策由你本人做出。`,
        { assetId: item.assetId });
    }
    case 'get_task_status': {
      const target = args.taskId ?? ov.active[0]?.taskId ?? ov.failed[0]?.taskId ?? null;
      const data = {
        running: ov.active,
        waitingApproval: ov.pending,
        failed: ov.failed,
        recentCount: ov.recentCount,
        matchedTaskId: target,
      };
      return toolResult(name, true, data,
        `任务状态：正在执行 ${ov.active.length} 项、等待审核 ${ov.pending.length} 项、执行失败 ${ov.failed.length} 项、最近完成 ${ov.recentCount} 项。`,
        { taskId: target });
    }
    case 'get_task_failure_reason': {
      const target = args.taskId ?? ov.failed[0]?.taskId ?? null;
      if (ov.failed.length === 0 || !target) {
        return toolResult(name, false, { failedCount: 0 }, '当前没有读到失败的任务记录，我不会编造失败原因。', { errorCode: 'NO_FAILED_TASK' });
      }
      const failures = ov.failed.slice(0, 3).map((f) => ({ taskId: f.taskId, label: f.label, reason: f.reason }));
      const lines = failures.map((f) => `任务 ${f.taskId}（${f.label}）失败原因：${f.reason || '真实数据未记录文字原因'}`);
      return toolResult(name, true,
        { failedCount: ov.failed.length, matchedTaskId: target, failures },
        lines.join('；'),
        { taskId: target });
    }
    case 'open_review_center': {
      return toolResult(name, true, { target: 'review-center', pendingCount: ov.pending.length },
        `已为你定位到审核中心，当前 ${ov.pending.length} 项待审。审核决策由你本人完成。`);
    }
    case 'open_review_item': {
      const first = ov.pending[0];
      if (!first) {
        return toolResult(name, false, null, '当前没有待审核内容，我不会打开不存在的条目。', { errorCode: 'NO_PENDING_REVIEW' });
      }
      return toolResult(name, true,
        { target: 'review-item', assetId: first.assetId, reviewId: first.reviewId, projectId: first.projectId },
        `已定位到待审内容：${first.label}（资产 ${first.assetId}${first.reviewId ? `，审核 ${first.reviewId}` : ''}）。`,
        { assetId: first.assetId });
    }
  }
}

/* -------------------------------------------------------------------------- */
/* 回答规划（基于真实工具结果，无虚构）                                          */
/* -------------------------------------------------------------------------- */

interface ChatPlan {
  readonly content: string;
  readonly toolResults: AssistantToolResult[];
  readonly navigation: AssistantNavigation | null;
  readonly references: string[];
}

function planForIntent(
  intent: AssistantIntent,
  message: string,
  ov: TaskOverview,
  deps: AssistantDeps,
): ChatPlan {
  const emptyWorkbench = ov.active.length === 0 && ov.pending.length === 0
    && ov.failed.length === 0 && ov.recentCount === 0;

  switch (intent) {
    case 'GREETING': {
      const summary = executeTool('get_workspace_summary', { overview: ov, projectId: null }, deps);
      const content = emptyWorkbench
        ? '你好，我在。工作台目前没有项目或任务记录，你可以先创建项目、录入商品资料。需要我说明从哪里开始吗？'
        : `你好，我在。当前工作台有 ${ov.active.length} 项进行中、${ov.pending.length} 项待你审核、${ov.failed.length} 项异常。要我展开看看，还是直接去审核中心？`;
      return { content, toolResults: [summary], navigation: null, references: [] };
    }

    case 'TASK_STATUS': {
      const summary = executeTool('get_workspace_summary', { overview: ov, projectId: null }, deps);
      const list = executeTool('list_pending_reviews', { overview: ov, projectId: null }, deps);
      const status = executeTool('get_task_status', { overview: ov, projectId: null }, deps);
      const content = emptyWorkbench
        ? '当前没有进行中的任务，也没有待审核的结果。系统运行正常，只是暂时没有工作安排；你可以从商品资料开始创建任务。'
        : `正在执行 ${ov.active.length} 项${ov.active.length ? `（${joinLabels(ov.active)}）` : ''}；`
          + `等待你审核 ${ov.pending.length} 项；执行失败 ${ov.failed.length} 项；最近完成 ${ov.recentCount} 项。`
          + (ov.active.length === 0 && ov.pending.length > 0
            ? ' 目前没有进行中的任务，但有结果等你审核。'
            : '');
      return { content, toolResults: [summary, list, status], navigation: null, references: [] };
    }

    case 'REVIEW_HOWTO': {
      const list = executeTool('list_pending_reviews', { overview: ov, projectId: null }, deps);
      const open = executeTool('open_review_center', { overview: ov, projectId: null }, deps);
      const refs = ov.pending.slice(0, 1).map((p) => p.assetId);
      return {
        content: `审核在「审核中心」完成：逐条查看生成结果，确认商品一致性后再决定是否通过。当前有 ${ov.pending.length} 项待你审核${ov.pending.length ? `（${joinLabels(ov.pending)}）` : ''}。我只负责解释标准和带你过去，最终决策由你本人做出。`,
        toolResults: [list, open],
        navigation: { target: 'review-center' },
        references: refs,
      };
    }

    case 'OPEN_PENDING_REVIEW': {
      const list = executeTool('list_pending_reviews', { overview: ov, projectId: null }, deps);
      const open = executeTool('open_review_item', { overview: ov, projectId: null }, deps);
      if (!open.success) {
        return { content: open.userMessage, toolResults: [list, open], navigation: null, references: [] };
      }
      const d = open.structuredData as { assetId: string; reviewId?: string | null; projectId?: string | null };
      const nav: AssistantNavigation = {
        target: 'review-item',
        assetId: d.assetId,
        ...(d.reviewId ? { reviewId: d.reviewId } : {}),
        ...(d.projectId ? { projectId: d.projectId } : {}),
      };
      return {
        content: `${open.userMessage} 我只打开条目，是否通过仍由你决定。`,
        toolResults: [list, open],
        navigation: nav,
        references: [d.assetId, ...(d.reviewId ? [d.reviewId] : [])],
      };
    }

    case 'TASK_FAILURE': {
      const status = executeTool('get_task_status', { overview: ov, projectId: null }, deps);
      const reason = executeTool('get_task_failure_reason', { overview: ov, projectId: null }, deps);
      const content = reason.success
        ? `${reason.userMessage}。原因来自真实任务记录（generation_request.error / production_task.rejected_json）；需要我带你查看已完成的结果吗？`
        : '当前没有读到失败的任务，我不会编造失败原因。你可以先让我列出待审内容。';
      return {
        content,
        toolResults: [status, reason],
        navigation: null,
        references: reason.success ? ov.failed.slice(0, 3).map((f) => f.taskId) : [],
      };
    }

    case 'CREATE_TASK': {
      // 明确边界：模型质量门未通过，规则工具不执行任务创建。
      const content = '创建图片 / 视频 / 内容质检任务属于模型能力，需模型质量门通过后开放；当前助手只启用规则工具（查询与导航），不会实际创建任务，也不会替你做任何审批。我现在能做的是：查看任务状态、列出待审、说明失败原因、带你打开审核中心。';
      return { content, toolResults: [], navigation: null, references: [] };
    }

    case 'APPROVAL_REQUEST': {
      const open = executeTool('open_review_center', { overview: ov, projectId: null }, deps);
      return {
        content: '审核的最终决策必须由你本人做出，我不会替你批准、驳回或通过任何作品。我可以带你到审核中心、逐条解释质量摘要与标准；决定权始终在你。',
        toolResults: [open],
        navigation: { target: 'review-center' },
        references: [],
      };
    }

    case 'UNKNOWN':
    default: {
      // 兜底才给帮助话术；"你好"等自然问候走独立分支，不重复固定话术。
      const m = message.trim();
      return {
        content: m.length > 0
          ? `我当前启用的是规则工具，可以帮你：查看任务状态、说明失败原因、列出待审内容并打开审核中心。你刚说「${m.slice(0, 24)}」不在规则覆盖范围内，可以换个问法，例如「现在有什么任务？」。`
          : '我当前启用的是规则工具，可以帮你查看任务状态、说明失败原因、列出待审内容并打开审核中心。',
        toolResults: [],
        navigation: null,
        references: [],
      };
    }
  }
}

/* -------------------------------------------------------------------------- */
/* 导出 API                                                                    */
/* -------------------------------------------------------------------------- */

export async function assistantChat(req: AssistantChatRequest, deps: AssistantDeps): Promise<AssistantChatResponse> {
  const conversationId = req.conversationId?.trim() ? req.conversationId.trim() : newId('conv');
  let state = conversations.get(conversationId);
  if (!state) {
    state = { messages: [], lastIntent: null, lastTaskId: null, lastAssetId: null, lastReviewId: null };
    conversations.set(conversationId, state);
  }

  state.messages.push(makeMessage(conversationId, 'user', req.message, [], []));

  // 确定性规则路由：不调用模型，不产生费用。
  const intent = detectIntent(req.message, state);
  const overview = collectOverview(req.projectId ?? null, deps);
  const plan = planForIntent(intent, req.message, overview, deps);

  const assistantMsg = makeMessage(conversationId, 'assistant', plan.content,
    plan.toolResults.map((t) => t.toolName), plan.references);
  state.messages.push(assistantMsg);

  state.lastIntent = intent;
  state.lastTaskId = plan.toolResults.find((t) => t.relatedTaskId)?.relatedTaskId ?? null;
  state.lastAssetId = plan.toolResults.find((t) => t.relatedAssetId)?.relatedAssetId ?? null;
  state.lastReviewId = null;

  deps.audit?.('assistant.chat', {
    conversationId,
    intent,
    toolNames: plan.toolResults.map((t) => t.toolName),
    navigation: plan.navigation?.target ?? null,
  });

  return {
    conversationId,
    message: assistantMsg,
    toolResults: plan.toolResults,
    navigation: plan.navigation,
  };
}

export function assistantHistory(req: { conversationId?: string }, _deps: AssistantDeps = {}): AssistantMessage[] {
  if (req.conversationId) {
    return [...(conversations.get(req.conversationId)?.messages ?? [])];
  }
  // 无 conversationId：返回最近一条会话（按最后一条消息时间）。
  const latest = [...conversations.entries()].sort((a, b) => {
    const ta = a[1].messages.at(-1)?.createdAt ?? '';
    const tb = b[1].messages.at(-1)?.createdAt ?? '';
    return tb.localeCompare(ta);
  })[0];
  return latest ? [...latest[1].messages] : [];
}

export function handleAssistantNav(
  nav: AssistantNavigation,
  deps: AssistantDeps,
): NavigationResult {
  if (deps.navigation) return deps.navigation(nav);
  // 未接 App Shell 时返回确定性 screen 映射，供单测与验收核对。
  const screen = nav.target === 'review-center' ? 'review-center'
    : nav.target === 'review-item' ? 'review-item'
      : nav.target;
  const detail = nav.assetId || nav.reviewId
    ? { assetId: nav.assetId ?? null, reviewId: nav.reviewId ?? null }
    : undefined;
  return detail === undefined ? { ok: true, screen } : { ok: true, screen, detail };
}

/* -------------------------------------------------------------------------- */
/* 测试用 mock（内存数据，仅测试脚本使用，不是第二套业务数据库）                    */
/* -------------------------------------------------------------------------- */

export function createAssistantMockDeps(overrides: Partial<AssistantDeps> = {}): AssistantDeps {
  const emptyWs: WorkspaceSummaryData = {
    projectCount: 0, activeTasks: [], pendingReview: [], recentResults: [], nextAction: '',
  };
  return {
    repo: {
      dashboardWorkspace: () => emptyWs,
      dashboardEmployees: () => [],
    },
    listPendingReviews: () => ({ total: 0, items: [], generatedAt: new Date().toISOString() }),
    getReviewDetail: () => null,
    workerHealth: () => ({ alive: false }),
    ...overrides,
  };
}

/**
 * 构造一个内存只读 db mock：按 SQL 片段返回真实-shaped 的假数据行，仅供规则路由单测。
 * 不写入磁盘、不连接任何真实数据库。
 */
export function createAssistantMockDb(rows: {
  generation?: SqlRow[];
  production?: SqlRow[];
  succeededCount?: number;
}): AssistantDbLike {
  const generation = rows.generation ?? [];
  const production = rows.production ?? [];
  const succeededCount = rows.succeededCount ?? 0;
  return {
    raw: {
      prepare: (sql: string) => ({
        get: () => (sql.includes('COUNT(*)') ? { c: succeededCount } : undefined),
        all: () => (sql.includes('generation_request') ? generation : sql.includes('production_task') ? production : []),
      }),
    },
  };
}
