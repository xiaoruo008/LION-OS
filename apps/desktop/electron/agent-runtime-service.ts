/**
 * LOOP-IMPERFECTION-03 · 本地 Agent 运行时（委托执行，不是 Authority）
 *
 * 边界（ADR-002 铁律）：
 * - Agent Authority 只有一个：Hermes。本机没有 Hermes 端点/凭证，因此本运行时
 *   永远不会自称 Hermes，也不会签发任务、改业务主键或自动验收。
 * - 它做的是真实的「目标 → 计划 → 调工具 → 观察 → 反思 → 再执行」闭环，
 *   每一步都有可审计记录；工具失败就失败，不用缓存或占位结果冒充成功。
 * - 产物一律要求人工复核；有未证实断言时升级为 NEEDS_HUMAN_REVIEW。
 */

export type AgentRunState =
  | 'RUNNING' | 'SUCCEEDED' | 'FAILED' | 'BLOCKED' | 'NEEDS_HUMAN_REVIEW';

export type AgentTool = 'vlm' | 'llm' | 'ocr' | 'asr';

export interface AgentGoal {
  readonly goal: string;
  readonly projectId: string;
  readonly mediaPath?: string | null;
  readonly productTruth?: string | null;
  readonly workflowType?: 'IMAGE' | 'VIDEO' | 'GENERAL';
}

export interface AgentStepRecord {
  readonly index: number;
  readonly phase: 'plan' | 'observe' | 'plan-content' | 'reflect' | 'review' | 'repair';
  readonly thought: string;
  readonly tool: AgentTool;
  readonly summary: string;
  readonly ok: boolean;
  readonly durationMs: number;
  readonly error: string | null;
}

export interface AgentRunResult {
  readonly runId: string;
  readonly goal: string;
  readonly projectId: string;
  readonly state: AgentRunState;
  /** 永远是 DELEGATED_LOCAL_AGENT：本机执行委托，不是 Agent Authority。 */
  readonly authority: 'DELEGATED_LOCAL_AGENT';
  readonly hermesDelegation: 'NOT_DELEGATED' | 'DELEGATED_BY_HERMES';
  readonly secondAuthorityCreated: false;
  readonly steps: readonly AgentStepRecord[];
  readonly finalAnswer: string;
  readonly reason: string;
  readonly humanReviewRequired: true;
  readonly startedAt: string;
  readonly finishedAt: string;
}

export interface AgentRuntimeDeps {
  readonly now: () => string;
  readonly invoke: (
    tool: AgentTool,
    payload: Readonly<Record<string, unknown>>,
  ) => Promise<{ ok: boolean; output: unknown; error: string | null; durationMs?: number }>;
  readonly maxRepairs?: number;
}

interface ToolOutcome {
  ok: boolean;
  text: string;
  durationMs: number;
  error: string | null;
}

async function callTool(
  deps: AgentRuntimeDeps, tool: AgentTool,
  payload: Record<string, unknown>, t0: number,
): Promise<ToolOutcome> {
  try {
    const res = await deps.invoke(tool, payload);
    const text = typeof res.output === 'string'
      ? res.output
      : JSON.stringify(res.output ?? {});
    return {
      ok: res.ok,
      text: text.slice(0, 2000),
      durationMs: res.durationMs ?? Date.now() - t0,
      error: res.error,
    };
  } catch (err) {
    return {
      ok: false, text: '', durationMs: Date.now() - t0,
      error: err instanceof Error ? err.message.slice(0, 240) : String(err),
    };
  }
}

/** 可见事实优先：只从工具输出里截取，不允许 Agent 自己补写规格。 */
function observedFacts(text: string): string {
  if (!text.trim()) return '（工具未返回可用文字，不能确认任何事实）';
  return text.replace(/\s+/g, ' ').slice(0, 600);
}

/** 瑕疵纪律：没有证据的数字/功效断言必须拦下来交人工，不能自动成真。 */
const UNSUPPORTED_CLAIMS = [
  /防水|防锈|质保|终身|包退|官方正品|销量第一/i,
  /\b\d+\s*(mm|cm|kg|lb|w|mah|小时|天)\b/i,
];

function findUnsupportedClaim(text: string): string | null {
  for (const re of UNSUPPORTED_CLAIMS) {
    const hit = re.exec(text);
    if (hit) return hit[0];
  }
  return null;
}

function failResult(
  input: AgentGoal, runId: string, state: AgentRunState, reason: string,
  steps: readonly AgentStepRecord[], deps: AgentRuntimeDeps,
): AgentRunResult {
  return {
    runId, goal: input.goal, projectId: input.projectId, state,
    authority: 'DELEGATED_LOCAL_AGENT',
    hermesDelegation: 'NOT_DELEGATED', secondAuthorityCreated: false,
    steps, finalAnswer: '', reason, humanReviewRequired: true,
    startedAt: deps.now(), finishedAt: deps.now(),
  };
}

/**
 * 执行目标闭环。真实调用工具，最多做 maxRepairs 次有界修正；
 * 修正依据来自上一次的观察结果，不是预设的假成功。
 */
export async function runAgent(
  input: AgentGoal, deps: AgentRuntimeDeps,
): Promise<AgentRunResult> {
  const runId = `agent_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
  const goal = input.goal.trim();
  const steps: AgentStepRecord[] = [];
  if (!goal) {
    return failResult(input, runId, 'BLOCKED', '目标为空；不启动空跑任务。', steps, deps);
  }
  const workflow = String(input.workflowType ?? 'GENERAL').toUpperCase();
  if (workflow !== 'IMAGE' && workflow !== 'GENERAL' ||
      /\.(?:mp4|mov|mkv|webm|m4v|avi)(?:[?#]|$)/i.test(input.mediaPath ?? '')) {
    return failResult(input, runId, 'BLOCKED', '视频业务规划必须由 Hermes 正式提交。', steps, deps);
  }
  const media = input.mediaPath?.trim() || null;
  const truth = input.productTruth?.trim() || null;
  if (!media && !truth) {
    return failResult(
      input, runId, 'BLOCKED',
      '没有商品档案也没有可用素材；Agent 不会凭空编造内容。', steps, deps,
    );
  }

  let observations: string[] = [];
  if (media) {
    const t0 = Date.now();
    const seen = await callTool(deps, 'vlm', {
      image: media,
      prompt: '只描述画面里可见的商品事实：形状、颜色、材质、结构。不要推断品牌、规格或功效。',
    }, t0);
    steps.push({
      index: steps.length, phase: 'observe', tool: 'vlm',
      thought: '先看真实素材，避免凭文字想象商品。',
      summary: seen.ok ? observedFacts(seen.text) : (seen.error ?? '观察失败'),
      ok: seen.ok, durationMs: seen.durationMs, error: seen.error,
    });
    if (seen.ok) observations.push(`真实画面观察：${observedFacts(seen.text)}`);
  }
  const draftPrompt = [
    '你是跨境电商内容助理，只能使用下面已确认的真实观察，不得添加未出现的规格、功效或认证。',
    `任务目标：${goal}`,
    `已确认事实：${observations.join(' | ') || '（无可用观察）'}`,
    `商品档案：${truth ?? '（无）'}`,
    '缺信息就写「待补充」。输出简洁的内容方案，不用 Markdown 标题。',
  ].join('\n');

  let t0 = Date.now();
  let draft = await callTool(deps, 'llm', { prompt: draftPrompt }, t0);
  steps.push({
    index: steps.length, phase: 'plan-content', tool: 'llm',
    thought: '把已确认事实整理成内容方案，未知部分留白。',
    summary: draft.ok ? observedFacts(draft.text) : (draft.error ?? '方案生成失败'),
    ok: draft.ok, durationMs: draft.durationMs, error: draft.error,
  });
  if (!draft.ok || !draft.text.trim()) {
    return failResult(
      input, runId, 'FAILED',
      draft.ok
        ? '内容方案为空；不把空结果当成完成。'
        : `内容方案生成失败：${draft.error ?? '执行器未给出原因'}`,
      steps, deps,
    );
  }

  const repairs = Math.max(0, Math.min(3, deps.maxRepairs ?? 1));
  for (let n = 0; n < repairs; n++) {
    const claim = findUnsupportedClaim(draft.text);
    if (!claim) break;
    const repairPrompt = [
      `上一版方案出现无证据断言「${claim}」。`,
      `已确认事实：${observations.join(' | ') || '（无）'}`,
      '请重写方案：删掉该断言及所有未证实数字/功效；没有证据处写「待补充」。',
      `原方案：${draft.text.slice(0, 800)}`,
    ].join('\n');
    const rt = Date.now();
    const repaired = await callTool(deps, 'llm', { prompt: repairPrompt }, rt);
    steps.push({
      index: steps.length, phase: n === 0 ? 'reflect' : 'repair', tool: 'llm',
      thought: `发现无证据断言「${claim}」，依据真实观察重写。`,
      summary: repaired.ok ? observedFacts(repaired.text) : (repaired.error ?? '重写失败'),
      ok: repaired.ok, durationMs: repaired.durationMs, error: repaired.error,
    });
    if (repaired.ok) draft = repaired;
  }

  const remainingClaim = findUnsupportedClaim(draft.text);
  const state: AgentRunState = remainingClaim ? 'NEEDS_HUMAN_REVIEW' : 'SUCCEEDED';
  steps.push({
    index: steps.length, phase: 'review', tool: 'llm',
    thought: '按瑕疵规则复核：AI 推断不得升级为事实。',
    summary: remainingClaim
      ? `发现未被证实的断言「${remainingClaim}」，已拦截，需人工确认后才能使用。`
      : '未发现明显无证据断言；仍须人工复核后才能交付。',
    ok: !remainingClaim, durationMs: 0, error: null,
  });

  return {
    runId, goal, projectId: input.projectId, state,
    authority: 'DELEGATED_LOCAL_AGENT',
    hermesDelegation: 'NOT_DELEGATED', secondAuthorityCreated: false,
    steps, finalAnswer: draft.text.slice(0, 4000),
    reason: remainingClaim
      ? `已生成方案但含无证据断言「${remainingClaim}」；未自动放行。`
      : '本地委托执行完成；不是 Hermes Authority，产物必须人工复核。',
    humanReviewRequired: true,
    startedAt: deps.now(), finishedAt: deps.now(),
  };
}
