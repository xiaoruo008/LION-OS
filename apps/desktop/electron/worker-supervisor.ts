/**
 * Python worker 监管进程。
 *
 * 职责：spawn、JSONL 收发、请求-响应配对、超时、崩溃检测与重启。
 * 不含任何任务调度 —— worker 是确定性执行器，不是 Agent（ADR-002 D2）。
 */

import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import crypto from 'node:crypto';
import path from 'node:path';
import { EventEmitter } from 'node:events';

export interface WorkerResponse {
  request_id: string;
  status: 'OK' | 'ERROR';
  result: unknown;
  error: { code: string; message: string } | null;
  duration_ms: number;
}

interface Pending {
  resolve: (v: WorkerResponse) => void;
  reject: (e: Error) => void;
  timer: NodeJS.Timeout;
}

export interface WorkerOptions {
  readonly scriptPath: string;
  readonly pythonPath?: string;
  readonly cwd?: string;
  readonly defaultTimeoutMs?: number;
}

export class WorkerSupervisor extends EventEmitter {
  #proc: ChildProcessWithoutNullStreams | null = null;
  readonly #pending = new Map<string, Pending>();
  readonly #options: Required<Omit<WorkerOptions, 'pythonPath'>> & { pythonPath: string };
  #restarts = 0;
  #lastError: string | null = null;
  #protocolVersion: string | null = null;
  #buffer = '';
  #stopping = false;

  constructor(options: WorkerOptions) {
    super();
    this.#options = {
      scriptPath: options.scriptPath,
      pythonPath: options.pythonPath ?? 'python',
      cwd: options.cwd ?? path.dirname(options.scriptPath),
      defaultTimeoutMs: options.defaultTimeoutMs ?? 120_000,
    };
  }

  get pid(): number | null {
    return this.#proc?.pid ?? null;
  }

  get restarts(): number {
    return this.#restarts;
  }

  get lastError(): string | null {
    return this.#lastError;
  }

  get protocolVersion(): string | null {
    return this.#protocolVersion;
  }

  get alive(): boolean {
    return this.#proc !== null && this.#proc.exitCode === null && !this.#proc.killed;
  }

  async start(): Promise<void> {
    if (this.alive) return;
    this.#stopping = false;

    const proc = spawn(this.#options.pythonPath, ['-u', this.#options.scriptPath], {
      cwd: this.#options.cwd,
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
      env: { ...process.env, PYTHONIOENCODING: 'utf-8' },
    }) as ChildProcessWithoutNullStreams;

    this.#proc = proc;

    proc.stdout.setEncoding('utf-8');
    proc.stdout.on('data', (chunk: string) => this.#onData(chunk));

    proc.stderr.setEncoding('utf-8');
    proc.stderr.on('data', (chunk: string) => {
      const text = chunk.trim();
      if (text) {
        this.#lastError = text.slice(-500);
        this.emit('stderr', text);
      }
    });

    proc.on('exit', (code, signal) => {
      this.#proc = null;
      const detail = `worker 退出 code=${code} signal=${signal}`;
      this.#lastError = detail;
      for (const [, p] of this.#pending) {
        clearTimeout(p.timer);
        p.reject(new Error(detail));
      }
      this.#pending.clear();
      this.emit('exit', { code, signal });

      if (!this.#stopping) {
        this.#restarts += 1;
        const delay = Math.min(5_000, 300 * this.#restarts);
        setTimeout(() => {
          if (!this.#stopping) void this.start().catch(() => undefined);
        }, delay);
      }
    });

    const pong = await this.request('ping', {}, 15_000);
    const result = pong.result as { protocol?: number } | null;
    this.#protocolVersion = result?.protocol ? String(result.protocol) : null;
  }

  #onData(chunk: string): void {
    this.#buffer += chunk;
    let idx = this.#buffer.indexOf('\n');
    while (idx >= 0) {
      const line = this.#buffer.slice(0, idx).trim();
      this.#buffer = this.#buffer.slice(idx + 1);
      if (line) {
        try {
          const msg = JSON.parse(line) as WorkerResponse;
          const pending = this.#pending.get(msg.request_id);
          if (pending) {
            clearTimeout(pending.timer);
            this.#pending.delete(msg.request_id);
            pending.resolve(msg);
          } else {
            this.emit('orphan', msg);
          }
        } catch {
          this.emit('stderr', `无法解析 worker 输出：${line.slice(0, 200)}`);
        }
      }
      idx = this.#buffer.indexOf('\n');
    }
  }

  async request(
    action: string,
    payload: Record<string, unknown>,
    timeoutMs?: number,
  ): Promise<WorkerResponse> {
    if (!this.#proc) throw new Error('worker 未启动');

    const requestId = crypto.randomUUID();
    const timeout = timeoutMs ?? this.#options.defaultTimeoutMs;

    return new Promise<WorkerResponse>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.#pending.delete(requestId);
        void this.cancel(requestId);
        reject(new Error(`worker 请求超时：${action} (${timeout}ms)`));
      }, timeout);

      this.#pending.set(requestId, { resolve, reject, timer });

      const line =
        JSON.stringify({
          request_id: requestId,
          action,
          payload,
          version: 2,
        }) + '\n';

      this.#proc!.stdin.write(line, 'utf-8');
    });
  }

  async cancel(requestId: string): Promise<void> {
    if (!this.#proc) return;
    const line =
      JSON.stringify({
        request_id: crypto.randomUUID(),
        action: 'cancel',
        payload: { request_id: requestId },
        version: 2,
      }) + '\n';
    this.#proc.stdin.write(line, 'utf-8');
  }

  async stop(): Promise<void> {
    this.#stopping = true;
    const proc = this.#proc;
    if (!proc) return;
    try {
      proc.stdin.write(JSON.stringify({ action: '__shutdown__' }) + '\n');
    } catch {
      /* ignore */
    }
    await new Promise<void>((resolve) => {
      const t = setTimeout(() => {
        if (this.#proc) this.#proc.kill();
        resolve();
      }, 3_000);
      proc.once('exit', () => {
        clearTimeout(t);
        resolve();
      });
    });
    this.#proc = null;
  }
}
