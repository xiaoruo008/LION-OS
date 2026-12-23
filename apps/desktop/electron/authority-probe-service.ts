/**
 * Hermes Authority 真实探测（LOOP-IMPERFECTION-02）。
 *
 * 铁律（ADR-002 / LOOP-02 §三）：
 * - 不创建第二套 Agent Authority；本模块只做「只读探测 + 契约声明」。
 * - 有凭证/端点 ≠ 可用：必须真实探测后才允许 REACHABLE。
 * - 绝不回显凭证值，只返回是否存在、来源、探测结果。
 * - 探测失败一律 UNAVAILABLE，并给出可执行的配置指引（人话）。
 */

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

export type ProbeAvailability = 'UNKNOWN' | 'REACHABLE' | 'UNAVAILABLE';

export interface HermesProbeResult {
  readonly availability: ProbeAvailability;
  readonly adapter: string;
  readonly capabilities: Readonly<Record<string, boolean>>;
  readonly selectedAuthority: string | null;
  readonly secondAuthorityCreated: false;
  readonly agentExecution: 'BLOCKED' | 'AVAILABLE';
  readonly detail: string;
  readonly evidence: readonly string[];
}

export interface ProbeDeps {
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly pathExists: (p: string) => boolean;
  readonly exec: (cmd: string, args: readonly string[]) => string;
  readonly httpReachable?: (url: string, timeoutMs: number) => Promise<boolean>;
}

const CLI_CANDIDATES = ['hermes', 'hermes-cli'] as const;
const ENV_CLI = 'LION_HERMES_CLI';
const ENV_ENDPOINT = 'LION_HERMES_ENDPOINT';
const ENV_TOKEN = 'LION_HERMES_TOKEN';
const ENV_CONFIG = 'LION_HERMES_CONFIG';

/** 默认探测端点。仅在用户显式配置环境变量时启用，绝不猜测生产地址。 */
function configuredEndpoint(env: ProbeDeps['env']): string | null {
  const raw = env[ENV_ENDPOINT]?.trim();
  return raw && /^https?:\/\//i.test(raw) ? raw : null;
}

function tokenConfigured(env: ProbeDeps['env']): boolean {
  return !!env[ENV_TOKEN]?.trim();
}

function configFileExists(env: ProbeDeps['env'], pathExists: ProbeDeps['pathExists']): string | null {
  const raw = env[ENV_CONFIG]?.trim();
  return raw && pathExists(raw) ? raw : null;
}

/**
 * 探测 Hermes CLI。使用 which 而非 command -v，避免 shell 差异。
 * 只探测存在性，不执行任何任务；找不到就是 UNAVAILABLE。
 */
function probeCli(deps: ProbeDeps): string | null {
  // Read-only discovery of an explicitly configured or supported per-user
  // installation. Discovery does not execute Hermes or grant authority.
  const explicit = deps.env[ENV_CLI]?.trim();
  const localAppData = deps.env.LOCALAPPDATA?.trim();
  const installed = localAppData ? path.join(localAppData, 'hermes', 'bin', 'hermes.exe') : null;
  for (const candidate of [explicit, installed]) {
    if (candidate && deps.pathExists(candidate)) return candidate;
  }
  for (const name of CLI_CANDIDATES) {
    try {
      const out = deps.exec('where', [name]);
      const first = out.split(/\r?\n/).map((s) => s.trim()).find(Boolean);
      if (first) return first;
    } catch {
      // where 找不到时抛错，视为未安装
    }
  }
  return null;
}

/**
 * 同步探测入口。用于 authority:status（IPC 必须快速返回）。
 * 端点可达性属于网络探测，交给异步 probeAsync；这里只判断「是否配置」。
 */
export function probeHermesSync(deps: ProbeDeps): HermesProbeResult {
  const evidence: string[] = [];
  const endpoint = configuredEndpoint(deps.env);
  const hasToken = tokenConfigured(deps.env);
  const configFile = configFileExists(deps.env, deps.pathExists);
  const cli = probeCli(deps);

  if (cli) evidence.push(`CLI 命中：${cli}`);
  else evidence.push('CLI 未安装（where hermes / hermes-cli 均无命中）');
  evidence.push(endpoint ? `端点已配置：${endpoint}` : `端点未配置（${ENV_ENDPOINT}）`);
  evidence.push(hasToken ? `凭证存在（${ENV_TOKEN}，值未读取/未回显）` : `凭证未配置（${ENV_TOKEN}）`);
  evidence.push(configFile ? `配置文件存在（${ENV_CONFIG}）` : `配置文件未配置或不存在（${ENV_CONFIG}）`);

  // 只有同时具备「端点 + 凭证」才进入异步可达性探测；否则一律 UNAVAILABLE。
  const configured = !!endpoint && hasToken;
  const availability: ProbeAvailability = configured ? 'UNKNOWN' : 'UNAVAILABLE';

  return {
    availability,
    adapter: cli ? 'HERMES_CLI' : configured ? 'HERMES_HTTP_ADAPTER' : 'NONE',
    capabilities: {
      agentExecution: false,
      authority: false,
      submit: false,
      status: false,
      approvalGate: false,
      eventStream: false,
    },
    selectedAuthority: configured || cli ? 'HERMES' : null,
    secondAuthorityCreated: false,
    agentExecution: 'BLOCKED',
    detail: configured
      ? 'Hermes 端点与凭证已配置，等待真实可达性探测；未探测通过前 Agent 执行仍为 BLOCKED。'
      : '本机未发现可用的 Hermes Authority：未安装 CLI，或缺少端点/凭证。按 ADR-002 不创建第二套 Agent Authority，确定性任务走本地 Worker。配置 LION_HERMES_ENDPOINT + LION_HERMES_TOKEN 后可重新探测。',
    evidence,
  };
}

/** 真实 HTTP 探测：只有响应 2xx 才标 REACHABLE，任何异常都标 UNAVAILABLE。 */
export async function probeHermesAsync(
  sync: HermesProbeResult,
  deps: ProbeDeps,
): Promise<HermesProbeResult> {
  if (sync.availability !== 'UNKNOWN' || !deps.httpReachable) return sync;
  const endpoint = configuredEndpoint(deps.env);
  if (!endpoint) return sync;
  try {
    const ok = await deps.httpReachable(`${endpoint.replace(/\/$/, '')}/health`, 2500);
    if (!ok) {
      return {
        ...sync,
        availability: 'UNAVAILABLE',
        detail: 'Hermes 端点已配置但 /health 探测失败（超时或非 2xx）；未联通前不标 REACHABLE。',
        evidence: [...sync.evidence, 'HTTP /health 探测失败'],
      };
    }
    return {
      ...sync,
      availability: 'REACHABLE',
      detail: 'Hermes 端点 /health 真实探测通过；Agent 执行仍需在 ADR-002 边界内完成能力验证后才可启用。',
      evidence: [...sync.evidence, 'HTTP /health 探测通过（2xx）'],
    };
  } catch (err) {
    return {
      ...sync,
      availability: 'UNAVAILABLE',
      detail: `Hermes 探测异常：${err instanceof Error ? err.message.slice(0, 120) : String(err)}`,
      evidence: [...sync.evidence, 'HTTP 探测异常'],
    };
  }
}

/** 默认依赖：真实 env / fs / child_process。 */
export function defaultProbeDeps(): ProbeDeps {
  return {
    env: process.env,
    pathExists: (p) => fs.existsSync(p),
    exec: (cmd, args) => execFileSync(cmd, [...args], { encoding: 'utf8', timeout: 3000, stdio: ['ignore', 'pipe', 'ignore'] }),
    httpReachable: async (url, timeoutMs) => {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      try {
        // 不携带任何凭证做健康探测；仅判断端点是否存在。
        const res = await fetch(url, { signal: controller.signal, redirect: 'manual' });
        return res.ok;
      } finally {
        clearTimeout(timer);
      }
    },
  };
}

export const HERMES_CONFIG_KEYS = Object.freeze({
  endpoint: ENV_ENDPOINT,
  token: ENV_TOKEN,
  config: ENV_CONFIG,
});
