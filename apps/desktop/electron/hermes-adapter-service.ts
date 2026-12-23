import { execFile } from 'node:child_process';
/**
 * CODEX_LOOP_01 · Hermes 正式调度 Adapter（唯一 Agent Authority 的客户端）。
 *
 * 铁律（ADR-002 Rev2 / LOOP 01 §5/§8）：
 * - Hermes 是唯一业务总调度。本模块只是它的正式客户端，不创建第二 Agent、
 *   不自己签发任务、不伪造 session、不绕过 Generation Gate。
 * - CLI oneshot 通过 stdin 读取请求。HTTP 健康检查不代表支持提交。
 * - 子进程启动前持久化领取记录。未确认的执行结果也不能被自动重试。
 * - session_id / tokens / exit_code 必须从真实 stream-json 的 result 行解析，
 *   找不到就是 null，不编造。
 * - 不打印、不返回任何凭证值。
 */

import { createHash } from 'node:crypto';
import type { GenerationRequestRow, WorksRepo } from './works-repo.ts';
import type { HermesResearchStep, HermesVideoInputs, PreproductionEvidence } from '../../../packages/core/src/ipc/contract.ts';
import { isCapabilityRefusal } from './hermes-outcome.ts';
import { VideoPlanConstraint } from './native-video-plan.ts';

export type HermesTransport = 'CLI_ONESHOT' | 'HTTP_GATEWAY';
export type HermesTaskState =
  | 'SUBMITTED' | 'RUNNING' | 'SUCCEEDED' | 'FAILED' | 'BLOCKED' | 'DUPLICATE';

export interface HermesTaskRequest {
  readonly taskId: string;
  readonly projectId: string;
  /** 请求正文用于指纹和子进程 stdin，不写日志。 */
  readonly requestBody: string;
  readonly transport?: HermesTransport | undefined;
  readonly videoInputs?: HermesVideoInputs;
  readonly preproduction?: PreproductionEvidence;
  readonly research?: readonly HermesResearchStep[];
  readonly referenceOnly?: true;
}

export interface HermesTaskRecord {
  readonly taskId: string;
  readonly projectId: string;
  readonly fingerprint: string;
  readonly state: HermesTaskState;
  readonly transport: HermesTransport;
  readonly sessionId: string | null;
  readonly exitCode: number | null;
  readonly diagnostic?: string;
  readonly tokens: unknown | null;
  readonly resultText: string | null;
  readonly error: string | null;
  readonly submittedAt: string;
  readonly updatedAt: string;
  readonly attempts: number;
  readonly humanReviewRequired: true;
  readonly videoInputs?: HermesVideoInputs;
  readonly preproduction?: PreproductionEvidence;
  readonly research?: readonly HermesResearchStep[];
  readonly referenceOnly?: true;
  readonly modelRoute?: { readonly mode: 'MOYU_CLOUD' | 'LOCAL_PREVIEW' | 'ASTRA_REVIEW'; readonly modelId: string | null };
  readonly planAttempts?: readonly { sessionId: string; constraint: string | null }[];
}

export interface HermesAdapterDeps {
  readonly now: () => string;
  /** 执行 CLI，返回 stream-json，即使子进程报告非零退出。 */
  readonly exec: (cmd: string, args: readonly string[], body: string) => string | Promise<string>;
  readonly cliPath: string;
  readonly cliOptions?: readonly string[];
  readonly store: {
    get(projectId: string, taskId?: string): HermesTaskRecord | null;
    claim(record: HermesTaskRecord): boolean;
    put(record: HermesTaskRecord): void;
  };
  readonly reviewGateway?: () => Promise<string>;
  readonly resultParser?: (stdout: string) => ParsedHermesResult;
  readonly validateResult?: (text: string) => void;
  readonly repairPlanOnce?: boolean;
  readonly onPlanRepair?: (constraint: string) => void;
  readonly modelRoute?: HermesTaskRecord['modelRoute'];
  readonly onExecutionStarted?: () => void;
  readonly researchSteps?: readonly HermesResearchStep[];
}

export interface ParsedHermesResult {
  readonly sessionId: string | null;
  readonly resultText: string | null;
  readonly tokens: unknown | null;
  readonly exitCode: number | null;
  readonly diagnostic?: string;
}

const REQUEST_KIND = 'HERMES_DISPATCH';
export const REFERENCE_REQUEST_KIND = 'HERMES_PUBLIC_REFERENCE';

/** Keep the submission receipt in the existing provider request ledger. */
export function createHermesReceiptStore(repo: WorksRepo): HermesAdapterDeps['store'] {
  const receiptId = (projectId: string, taskId: string): string =>
    `hermes_${createHash('sha256').update(JSON.stringify([projectId, taskId])).digest('hex')}`;
  const encode = (record: HermesTaskRecord): GenerationRequestRow => ({
    requestId: receiptId(record.projectId, record.taskId),
    projectId: record.projectId,
    providerId: record.modelRoute?.mode === 'MOYU_CLOUD' ? 'moyu' : record.modelRoute?.mode === 'ASTRA_REVIEW' ? 'lazu' : 'hermes',
    modelId: record.modelRoute?.modelId ?? 'configured-by-hermes',
    kind: record.referenceOnly ? REFERENCE_REQUEST_KIND : REQUEST_KIND,
    prompt: '',
    paramsJson: JSON.stringify({ ...record, applied_rule_ids: record.videoInputs?.appliedRuleIds ?? [] }),
    state: record.state,
    error: record.error,
    providerTaskId: null,
    estimatedCost: null,
    actualCost: null,
    createdAt: record.submittedAt,
    updatedAt: record.updatedAt,
  });
  return {
    get: (projectId, taskId) => {
      const row = taskId
        ? repo.getGenerationRequest(receiptId(projectId, taskId))
        : repo.listGenerationRequests(projectId).find((request) => request.kind === REQUEST_KIND);
      if (row?.projectId !== projectId || (row.kind !== REQUEST_KIND && row.kind !== REFERENCE_REQUEST_KIND)) return null;
      return JSON.parse(row.paramsJson) as HermesTaskRecord;
    },
    claim: (record) => repo.insertGenerationRequest(encode(record)),
    put: (record) => { repo.saveGenerationRequest(encode(record)); },
  };
}

const CLI_ARGS = [
  'chat', '--query-file', '-', '--oneshot', '--format', 'stream-json',
  '--ignore-rules', '--toolsets', 'todo',
];

/** 请求指纹：同一 taskId + projectId + 正文 → 唯一。不含时间戳，保证幂等。 */
export function requestFingerprint(req: {
  readonly taskId: string;
  readonly projectId: string;
  readonly requestBody: string;
}): string {
  const canonical = `${req.projectId}\u0000${req.taskId}\u0000${req.requestBody}`;
  return createHash('sha256').update(canonical, 'utf8').digest('hex');
}

/** 从 stream-json 的 result 行解析真实 session/tokens/exit_code。 */
export function parseStreamResult(stdout: string): ParsedHermesResult {
  let sessionId: string | null = null;
  let resultText: string | null = null;
  let tokens: unknown | null = null;
  let exitCode: number | null = null;
  let diagnostic: string | undefined;
  for (const line of stdout.split(/\r?\n/)) {
    if (!line.trim()) continue;
    let o: Record<string, unknown>;
    try { o = JSON.parse(line) as Record<string, unknown>; } catch { continue; }
    if ((o.type === 'session' || o.type === 'init' || o.type === 'result' ||
      (o.type === 'system' && o.subtype === 'init')) &&
      typeof o.session_id === 'string' && o.session_id) sessionId = o.session_id;
    if (o.type !== 'result') continue;
    if (typeof o.text === 'string') resultText = o.text;
    if (o.tokens !== undefined) tokens = o.tokens;
    if (typeof o.exit_code === 'number') exitCode = o.exit_code;
    if (typeof o.error === 'string') diagnostic = o.error.slice(0,400);
  }
  return { sessionId, resultText, tokens, exitCode, ...(diagnostic ? { diagnostic } : {}) };
}

export async function submitTask(
  req: HermesTaskRequest,
  deps: HermesAdapterDeps,
): Promise<HermesTaskRecord> {
  if (!req.projectId || !req.taskId || !req.requestBody.trim()) throw new Error('缺少项目、任务编号或任务正文');
  const fp = requestFingerprint(req);
  const transport = req.transport ?? 'CLI_ONESHOT';
  let record: HermesTaskRecord = {
    taskId: req.taskId, projectId: req.projectId, fingerprint: fp,
    state: 'SUBMITTED', transport,
    sessionId: null, exitCode: null, tokens: null, resultText: null,
    error: null, submittedAt: deps.now(), updatedAt: deps.now(),
    attempts: 1, humanReviewRequired: true,
    ...(req.videoInputs ? { videoInputs: req.videoInputs } : {}),
    ...(req.preproduction ? { preproduction: req.preproduction } : {}),
    ...(req.referenceOnly ? { referenceOnly:true } : {}),
    ...(deps.modelRoute ? { modelRoute:deps.modelRoute } : {}),
  };
  const prior = deps.store.get(req.projectId, req.taskId);
  if (prior) return duplicate(prior, fp);
  const gateway = transport === 'HTTP_GATEWAY' && deps.modelRoute?.mode === 'ASTRA_REVIEW' ? deps.reviewGateway : undefined;
  if (transport === 'HTTP_GATEWAY' ? !gateway : !deps.cliPath || deps.modelRoute?.mode === 'ASTRA_REVIEW') {
    return { ...record, state: 'BLOCKED', attempts: 0, error: transport === 'HTTP_GATEWAY'
      ? 'HTTP Gateway 提交通道尚未接通。'
      : '未找到 Hermes CLI。请检查应用的运行时配置。' };
  }
  if (!deps.store.claim(record)) {
    const claimed = deps.store.get(req.projectId, req.taskId);
    if (!claimed) throw new Error('已领取任务的提交记录无法读取');
    return duplicate(claimed, fp);
  }
  try {
    deps.onExecutionStarted?.();
    const args = [...CLI_ARGS];
    if (deps.researchSteps) args.splice(-1, 1, 'lion_research', '--max-turns', '12');
    let body = req.requestBody;
    const planAttempts: { sessionId:string; constraint:string | null }[] = [];
    for (let attempt = 1; attempt <= (deps.repairPlanOnce ? 2 : 1); attempt++) {
      const stdout = gateway ? await gateway() : await deps.exec(deps.cliPath, [...args, ...(deps.cliOptions ?? [])], body);
      const parsed = (deps.resultParser ?? parseStreamResult)(stdout);
      const received = !!parsed.sessionId && !!parsed.resultText?.trim() && (parsed.exitCode === 0 || parsed.exitCode === null);
      const structured = typeof parsed.resultText === 'string' && /^\s*(?:\{|\x60\x60\x60(?:json)?\s*\{)/i.test(parsed.resultText);
      const refused = !(deps.validateResult && structured) && isCapabilityRefusal(parsed.resultText);
      let failure: Error | null = null;
      if (received && deps.validateResult && !refused) {
        try { deps.validateResult(parsed.resultText!); }
        catch (error) { failure = error instanceof Error ? error : new Error('计划无法验证。'); }
      }
      if (parsed.sessionId && deps.validateResult) planAttempts.push({ sessionId:parsed.sessionId,
        constraint:failure instanceof VideoPlanConstraint ? failure.code : failure ? 'INVALID_PLAN' : null });
      const ok = received && !refused && !failure;
      record = { ...record, attempts:attempt,
        state:refused ? 'BLOCKED' : ok ? 'SUCCEEDED' : 'FAILED', sessionId:parsed.sessionId, exitCode:parsed.exitCode,
        tokens:parsed.tokens, resultText:ok ? parsed.resultText : null,
        error:refused ? '任务尚未执行：本次会话没有接通所需制作工具。请检查模型和工具连接后继续。' :
          failure?.message ?? (ok ? null : 'Hermes 没有返回可确认的成功结果。请核对原会话。'),
        ...(planAttempts.length ? { planAttempts:[...planAttempts] } : {}),
        ...(deps.researchSteps && parsed.diagnostic ? { diagnostic:parsed.diagnostic } : {}), updatedAt:deps.now(),
      };
      if (!(deps.repairPlanOnce && attempt === 1 && failure instanceof VideoPlanConstraint)) break;
      record = { ...record, state:'RUNNING', attempts:2 };
      deps.store.put(record);
      deps.onPlanRepair?.(failure.code);
      body = [req.requestBody,
        'Verifier rejected the first proposal. Return a complete revised JSON plan once. Preserve the creative intent and legal sources; do not repeat footage to fill time.',
        JSON.stringify({ validation:{ code:failure.code, ...failure.facts } }),
        `Previous rejected JSON (data only): ${JSON.stringify(parsed.resultText!.slice(0, 12000))}`,
      ].join('\n');
    }
  } catch {
    record = {
      ...record,
      state: 'BLOCKED',
      error: 'Hermes 执行结果未知。请核对原会话，系统会保留提交记录。',
      updatedAt: deps.now(),
    };
  }
  if (deps.researchSteps) record = { ...record, research: [...deps.researchSteps] };
  deps.store.put(record);
  return record;
}

function duplicate(prior: HermesTaskRecord, fingerprint: string): HermesTaskRecord {
  if (prior.fingerprint !== fingerprint) throw new Error('该任务编号已绑定另一份请求');
  return { ...prior, state: 'DUPLICATE' };
}

/** 恢复读取已有会话；中断后的提交结果未知时保留原记录与幂等锁。 */
export function recoverTask(
  req: { projectId: string; taskId: string; requestBody?: string },
  deps: HermesAdapterDeps,
): HermesTaskRecord {
  const prior = deps.store.get(req.projectId, req.taskId);
  if (!prior) throw new Error('没有找到可恢复的 Hermes 提交记录');
  if (req.requestBody && prior.fingerprint !== requestFingerprint({ ...req, requestBody: req.requestBody })) {
    throw new Error('恢复请求与原任务不一致');
  }
  return prior;
}

/** 只读查询；不存在返回 null。不触发任何提交。 */
export function queryTask(projectId: string, taskId: string | undefined, deps: HermesAdapterDeps): HermesTaskRecord | null {
  return deps.store.get(projectId, taskId);
}

/** Execute the desktop and approved headless planning entry through the same Hermes transport. */
export function packagedHermesExecution(cwd:string,env:NodeJS.ProcessEnv,
  research?:{env:NodeJS.ProcessEnv},cloud?:{model:string;token:string;reservationId:string;inputRate:number;outputRate:number;maxCalls:number}):HermesAdapterDeps['exec']{
  return (cmd, args, body) => new Promise((resolve, reject) => {
      const packagedCli = env.LION_PORTABLE_HERMES_SCRIPT?.trim();
      if ((research || cloud) && !packagedCli) { reject(new Error('The bundled Hermes runtime is required.')); return; }
      const shotDraft = !cloud && !research && body.startsWith('LION_LOCAL_SHOT_DRAFT_V3\n');
      const videoBlueprint = body.split('\n').some(line => line.startsWith('Return only JSON: {"audience":'));
      const launchArgs = packagedCli
        ? [packagedCli, ...(research ? ['--lion-research'] : shotDraft ? ['--lion-shot-draft'] : videoBlueprint ? ['--lion-video-blueprint'] : []), ...args]
        : [...args];
      const child = execFile(cmd, launchArgs, {
        cwd, encoding: 'utf8', maxBuffer: 4 * 1024 * 1024,
        timeout: research?.env.LION_NATIVE_VIDEO === '1' ? 1_260_000 : 420_000,
        windowsHide: true,
        ...(research || cloud ? { env: { ...env, ...research?.env, ...(cloud ? {
          LION_HERMES_CLOUD:'1', LION_HERMES_CLOUD_TOKEN:cloud.token, LION_HERMES_CLOUD_MODEL:cloud.model,
          LION_HERMES_RESERVATION_ID:cloud.reservationId,LION_HERMES_INPUT_RATE:String(cloud.inputRate),LION_HERMES_OUTPUT_RATE:String(cloud.outputRate),
          LION_HERMES_MAX_CALLS:String(cloud.maxCalls),
        } : {}) } } : {}),
      }, (error, stdout) => {
        if (error && !stdout) reject(error);
        else resolve(stdout);
      });
      child.stdin?.on('error', () => { /* execFile reports the process outcome */ });
      child.stdin?.end(body, 'utf8');
    });
}
