/**
 * 路径与工具解析。
 *
 * 原则：
 * - 所有应用数据写入 %LOCALAPPDATA%\LIONOS，不污染程序目录。
 * - FFmpeg / 模型工作区从 LOCAL_MODEL_STACK 只读复用，不复制、不修改。
 */

import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

/**
 * LOOP05 客户部署：所有路径可由安装器写入的环境变量覆盖。
 * 默认值保留开发机行为，避免破坏已有工程；客户机不再硬编码 the build host。
 */
const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const packagedStack = path.join(repositoryRoot, 'runtime', 'local-stack');
export const LOCAL_STACK = process.env.LION_LOCAL_STACK?.trim() ||
  (fs.existsSync(packagedStack) ? packagedStack : path.resolve(repositoryRoot, '..', 'LOCAL_MODEL_STACK'));

export function assetsRoot(): string {
  const override = process.env.LION_ASSETS_ROOT?.trim();
  return override ? path.resolve(override) : LOCAL_STACK;
}

export function appDataRoot(): string {
  const override = process.env.LION_APP_DATA?.trim();
  if (override) return path.resolve(override);
  const base =
    process.env.LOCALAPPDATA ?? path.join(os.homedir(), 'AppData', 'Local');
  return path.join(base, 'LIONOS');
}

export function dataDir(): string {
  const override = process.env.LION_DATA_ROOT?.trim();
  const dir = override ? path.resolve(override) : path.join(appDataRoot(), 'data');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

export function logsDir(): string {
  const override = process.env.LION_LOGS_ROOT?.trim();
  const dir = override ? path.resolve(override) : path.join(appDataRoot(), 'logs');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

export function worksDbPath(): string {
  return path.join(dataDir(), 'works.db');
}

function workspaceRoot(): string {
  const override = process.env.LION_WORKSPACE_ROOT?.trim();
  return override ? path.resolve(override) : appDataRoot();
}

export function workspaceAssetDir(projectId: string): string {
  const dir = path.join(workspaceRoot(), 'assets', projectId);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

export function renderTempDir(projectId: string): string {
  const dir = path.join(workspaceRoot(), 'render', projectId);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

/** worker 脚本路径：开发态取仓库内 services/worker，打包态取 asar 解包目录。 */
export function workerScriptPath(repoRoot: string): string {
  return path.join(repoRoot, 'services', 'worker', 'worker.py');
}

export function ffmpegBin(): string {
  return path.join(
    LOCAL_STACK,
    'runtimes',
    'ffmpeg',
    'ffmpeg-9.1-essentials_build',
    'bin',
    'ffmpeg.exe',
  );
}

export function ffprobeBin(): string {
  return path.join(
    LOCAL_STACK,
    'runtimes',
    'ffmpeg',
    'ffmpeg-9.1-essentials_build',
    'bin',
    'ffprobe.exe',
  );
}

export function adapterScript(): string {
  return path.join(LOCAL_STACK, 'adapters', 'local_adapters.py');
}

export function pythonExe(): string {
  // 客户安装器使用官方 embeddable Python；开发机保留原 venv 路径。
  const candidates = [
    path.join(LOCAL_STACK, 'venv', 'Scripts', 'python.exe'),
    path.join(LOCAL_STACK, 'python', 'python.exe'),
    path.join(LOCAL_STACK, 'python', 'Scripts', 'python.exe'),
  ];
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) return candidate;
  }
  return 'python';
}

export function exists(p: string): boolean {
  try {
    return fs.existsSync(p);
  } catch {
    return false;
  }
}

/**
 * 审计日志。只记动作与结果，绝不记凭证。
 *
 * LOOP31 结构化增强（PHASE 12）：统一加 level/severity/requestId/schema 字段，
 * 保持向后兼容（原有 at/event/...payload 不变），并按大小轮转：超限的 app.jsonl
 * 归档为 app-YYYYMMDD-HHmmss.jsonl，历史证据不删除。日志失败不得拖垮业务。
 */
const LOG_MAX_BYTES = 5 * 1024 * 1024; // 5 MiB 轮转阈值

/** 从 payload 提取可选关联 ID；不存在则不写，避免无意义字段。 */
function correlate(payload: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const key of ['requestId', 'taskId', 'projectId', 'generationRequestId', 'assetId', 'tenantId']) {
    const v = payload[key];
    if (typeof v === 'string' && v) out[key] = v;
  }
  return out;
}

function inferSeverity(event: string, payload: Record<string, unknown>): { level: string; severity: string } {
  if (event.includes('error') || event.includes('denied') || payload['ok'] === false || payload['status'] === 'ERROR') {
    return { level: 'error', severity: 'ERROR' };
  }
  if (event.includes('warn') || payload['blocked'] === true || payload['status'] === 'BLOCKED') {
    return { level: 'warn', severity: 'WARN' };
  }
  return { level: 'info', severity: 'INFO' };
}

function rotateIfNeeded(logPath: string): void {
  try {
    if (!fs.existsSync(logPath)) return;
    const st = fs.statSync(logPath);
    if (st.size < LOG_MAX_BYTES) return;
    const d = new Date();
    const stamp = d.toISOString().replace(/[-:]/g, '').slice(0, 15).replace('T', '-');
    fs.renameSync(logPath, `${logPath.replace(/\.jsonl$/, '')}-${stamp}.jsonl`);
  } catch {
    /* 轮转失败不得拖垮业务 */
  }
}

export function audit(event: string, payload: Record<string, unknown>): void {
  try {
    const logPath = path.join(logsDir(), 'app.jsonl');
    rotateIfNeeded(logPath);
    const { level, severity } = inferSeverity(event, payload);
    const line = JSON.stringify({
      at: new Date().toISOString(),
      schema: 'lion.event.v1',
      level,
      severity,
      event,
      ...correlate(payload),
      ...payload,
    }) + '\n';
    fs.appendFileSync(logPath, line, 'utf-8');
  } catch {
    /* 日志失败不得拖垮业务 */
  }
}
