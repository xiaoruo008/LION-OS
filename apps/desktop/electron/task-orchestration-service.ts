/**
 * 确定性任务执行编排（LOOP-IMPERFECTION-02）。
 *
 * 边界（ADR-002 / LOOP-02 §三）：
 * - 这不是第二套 Agent Authority。它不签发任务、不做重试决策、不改业务主键。
 * - Hermes 缺失时，只能编排「确定性执行器」（Worker: LLM/VLM/OCR/ASR/TTS/FFmpeg）。
 * - 编排状态由 LION Works 记录；Agent 权威状态永远来自 Authority（当前 BLOCKED）。
 * - 任何一步失败如实记 FAILED，禁止把 PLANNED 直接标成 SUCCEEDED。
 */

import type { RouteCheckpointStore, TaskKind } from './model-router-service.ts';

export type OrchestrationState =
  | 'PLANNED' | 'RUNNING' | 'SUCCEEDED' | 'FAILED' | 'BLOCKED';

export interface ExecutionStep {
  readonly name: string;
  readonly capability: string;
  readonly payload: Readonly<Record<string, unknown>>;
}

export interface StepResult {
  readonly name: string;
  readonly capability: string;
  readonly ok: boolean;
  readonly durationMs: number;
  readonly error: string | null;
  readonly summary: string;
}

export interface OrchestrationResult {
  readonly taskId: string;
  readonly state: OrchestrationState;
  readonly authority: 'HERMES' | 'DETERMINISTIC_WORKER';
  readonly steps: readonly StepResult[];
  readonly reason: string;
  readonly startedAt: string;
  readonly finishedAt: string;
}

export interface OrchestrationDeps {
  readonly now: () => string;
  readonly invoke: (
    capability: string,
    payload: Readonly<Record<string, unknown>>,
  ) => Promise<{ ok: boolean; output: unknown; error: string | null; durationMs: number }>;
  /** Optional persistence hook; routing state only, never prompts or payloads. */
  readonly routeCheckpoint?: { store: RouteCheckpointStore; taskKind: TaskKind; modelId: string | null };
}

/**
 * 根据任务类型编排真实执行步骤。
 * IMAGE：VLM 理解商品参考 → LLM 生成内容方案（纯文本，不伪造像素）
 * VIDEO：探测媒体 → OCR/ASR 分析（真实能力）；渲染仍走现有 timeline 通道
 */
export function planSteps(input: {
  readonly workflowType: 'IMAGE' | 'VIDEO';
  readonly objective?: string;
  readonly mediaPath?: string | null;
  readonly productTruth?: string | null;
}): readonly ExecutionStep[] {
  const objective = input.objective?.trim() || '生成符合真实商品的 Amazon 内容方案';
  if (input.workflowType === 'IMAGE') {
    const steps: ExecutionStep[] = [];
    if (input.mediaPath) {
      steps.push({
        name: '理解商品参考',
        capability: 'vlm',
        payload: { image: input.mediaPath, prompt: '描述商品外观、结构、颜色、材质；只说可见事实，不推断。' },
      });
    }
    steps.push({
      name: '生成内容方案',
      capability: 'llm',
      payload: {
        prompt: [
          '你是跨境电商内容策划。基于以下真实商品资料，输出 Amazon 图片内容方案。',
          '要求：只使用已确认事实；缺失信息明确列为待补拍；不要编造参数。',
          `商品资料：${input.productTruth?.slice(0, 1200) ?? '（无商品档案）'}`,
          `任务目标：${objective}`,
          '输出 JSON：{slots:[{position,purpose,visual,copy,evidenceNeeded,qaChecks}]}',
        ].join('\n'),
      },
    });
    return steps;
  }
  const steps: ExecutionStep[] = [];
  if (input.mediaPath) {
    // 只用 worker 已注册且真实可用的能力；probe_media 属独立通道，不在此编排器范围。
    steps.push({
      name: '识别画面文字', capability: 'ocr', payload: { path: input.mediaPath },
    });
    steps.push({
      name: '转录语音', capability: 'asr', payload: { path: input.mediaPath },
    });
  }
  return steps;
}

/** 执行编排。逐步骤真实调用，任何失败即 FAILED，不跳过、不伪造。 */
export async function executeTask(
  taskId: string,
  steps: readonly ExecutionStep[],
  authority: 'HERMES' | 'DETERMINISTIC_WORKER',
  deps: OrchestrationDeps,
): Promise<OrchestrationResult> {
  const startedAt = deps.now();
  const results: StepResult[] = [];
  const checkpoint = (state: 'RUNNING' | 'SUCCEEDED' | 'FAILED' | 'REJECTED', attempts: number, error: string | null = null) => {
    if (!deps.routeCheckpoint) return;
    try {
      deps.routeCheckpoint.store.save({
        taskId, taskKind: deps.routeCheckpoint.taskKind, modelId: deps.routeCheckpoint.modelId,
        state, attempts, updatedAt: deps.now(), error,
      });
    } catch {
      // Checkpoint persistence must never turn a truthful worker result into a false success.
    }
  };
  if (steps.length === 0) {
    checkpoint('REJECTED', 0, 'NO_EXECUTABLE_STEPS');
    return {
      taskId, state: 'BLOCKED', authority, steps: results,
      reason: '没有可执行的真实步骤（缺少商品资料或媒体路径）；不创建空成功任务。',
      startedAt, finishedAt: deps.now(),
    };
  }
  checkpoint('RUNNING', 0);
  for (const step of steps) {
    const t0 = Date.now();
    try {
      const res = await deps.invoke(step.capability, step.payload);
      const durationMs = res.durationMs || Date.now() - t0;
      if (!res.ok) {
        results.push({
          name: step.name, capability: step.capability, ok: false, durationMs,
          error: res.error ?? '执行器返回失败', summary: '',
        });
        checkpoint('FAILED', results.length, res.error ?? 'EXECUTION_FAILED');
        return {
          taskId, state: 'FAILED', authority, steps: results,
          reason: `${step.name} 失败：${res.error ?? '执行器返回失败'}`,
          startedAt, finishedAt: deps.now(),
        };
      }
      results.push({
        name: step.name, capability: step.capability, ok: true, durationMs,
        error: null,
        summary: typeof res.output === 'string'
          ? res.output.slice(0, 240)
          : JSON.stringify(res.output ?? {}).slice(0, 240),
      });
    } catch (err) {
      results.push({
        name: step.name, capability: step.capability, ok: false,
        durationMs: Date.now() - t0, error: err instanceof Error ? err.message.slice(0, 240) : String(err),
        summary: '',
      });
      checkpoint('FAILED', results.length, err instanceof Error ? err.message.slice(0, 240) : String(err));
      return {
        taskId, state: 'FAILED', authority, steps: results,
        reason: `${step.name} 异常：${err instanceof Error ? err.message.slice(0, 200) : String(err)}`,
        startedAt, finishedAt: deps.now(),
      };
    }
  }
  checkpoint('SUCCEEDED', results.length);
  return {
    taskId, state: 'SUCCEEDED', authority, steps: results,
    reason: authority === 'HERMES'
      ? 'Hermes Authority 真实执行完成'
      : '本地确定性执行器完成（非 Agent Authority）；产物需人工复核，未自动验收',
    startedAt, finishedAt: deps.now(),
  };
}
