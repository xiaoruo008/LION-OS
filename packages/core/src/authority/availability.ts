/**
 * Authority 可用性监视器。
 *
 * 这是 LION OS 内部唯一允许的"状态机"——它描述的是**连接状态**，不是任务状态。
 * 任务状态永远只来自 Authority（ADR-002 D4）。
 *
 * 设计上不依赖真实定时器：`probeOnce()` 由调用方驱动，便于测试与确定性重放。
 * `start()` 仅用于健康探测节拍 —— 它不推进任何任务，因此不构成"伪运行时"。
 */

import type { HealthReport, TaskAuthorityPort, AuthorityAvailability } from './port.ts';

export interface AvailabilityTransition {
  readonly from: AuthorityAvailability;
  readonly to: AuthorityAvailability;
  readonly at: string;
  readonly reason: string;
}

/** 定时器句柄。刻意用 unknown —— 浏览器返回 number，Node 返回 Timeout 对象。 */
export type TimerHandle = unknown;

/**
 * 定时器 API。注入式设计：
 *  - 保持本包零依赖（不引 @types/node，也不假设 DOM lib）
 *  - 让测试可以完全不用真实定时器
 */
export interface TimerApi {
  set(callback: () => void, ms: number): TimerHandle;
  clear(handle: TimerHandle): void;
}

function resolveTimerApi(): TimerApi {
  const g = globalThis as unknown as {
    setInterval?: (cb: () => void, ms: number) => TimerHandle;
    clearInterval?: (handle: TimerHandle) => void;
  };
  if (typeof g.setInterval !== 'function' || typeof g.clearInterval !== 'function') {
    throw new Error('当前运行时没有可用的定时器 API');
  }
  return {
    set: g.setInterval.bind(globalThis),
    clear: g.clearInterval.bind(globalThis),
  };
}

export interface MonitorOptions {
  /** 连续失败多少次才判定不可用。默认 3，避免单次抖动误报。 */
  readonly failureThreshold?: number;
  /** 注入时钟，便于测试。 */
  readonly now?: () => number;
  /** 注入 ISO 时间戳生成器。 */
  readonly stamp?: () => string;
  /** 注入定时器，便于测试；默认取 globalThis。 */
  readonly timers?: TimerApi;
}

export class AuthorityAvailabilityMonitor {
  private state: AuthorityAvailability = 'UNKNOWN';
  private consecutiveFailures = 0;
  private lastHealth: HealthReport | null = null;
  private readonly history: AvailabilityTransition[] = [];
  private readonly listeners = new Set<(t: AvailabilityTransition, h: HealthReport | null) => void>();
  private readonly port: TaskAuthorityPort;
  private readonly failureThreshold: number;
  private readonly now: () => number;
  private readonly stamp: () => string;
  private readonly timers: TimerApi;
  private timer: TimerHandle | null = null;

  constructor(port: TaskAuthorityPort, options: MonitorOptions = {}) {
    this.port = port;
    this.failureThreshold = options.failureThreshold ?? 3;
    this.now = options.now ?? (() => Date.now());
    this.stamp = options.stamp ?? (() => new Date(this.now()).toISOString());
    this.timers = options.timers ?? resolveTimerApi();
  }

  getState(): AuthorityAvailability {
    return this.state;
  }

  getLastHealth(): HealthReport | null {
    return this.lastHealth;
  }

  getHistory(): readonly AvailabilityTransition[] {
    return this.history.slice();
  }

  onTransition(fn: (t: AvailabilityTransition, h: HealthReport | null) => void): () => void {
    this.listeners.add(fn);
    return () => {
      this.listeners.delete(fn);
    };
  }

  /** 单次探测。返回探测后的可用性状态。不抛异常 —— 探测失败就是探测失败。 */
  async probeOnce(): Promise<AuthorityAvailability> {
    let health: HealthReport;
    try {
      health = await this.port.health();
    } catch (err) {
      health = {
        available: false,
        latencyMs: 0,
        version: 'unknown',
        detail: err instanceof Error ? err.message : 'health probe threw',
      };
    }
    this.lastHealth = health;

    if (health.available) {
      this.consecutiveFailures = 0;
      this.transition('REACHABLE', `health ok (v${health.version})`);
    } else {
      this.consecutiveFailures += 1;
      if (this.consecutiveFailures >= this.failureThreshold) {
        this.transition('UNAVAILABLE', health.detail || 'health reports unavailable');
      }
      // 未达阈值且已是 REACHABLE：容忍单次抖动，维持原状态，不误报
    }
    return this.state;
  }

  /**
   * 按节拍自动探测。仅健康检查，不触碰任何任务。
   * 返回停止函数；调用方必须在窗口销毁 / 进程退出时调用，避免残留定时器。
   */
  start(intervalMs = 5000): () => void {
    if (this.timer) return () => this.stop();
    this.timer = this.timers.set(() => {
      void this.probeOnce();
    }, intervalMs);
    if (typeof this.timer === 'object' && this.timer !== null && 'unref' in this.timer) {
      // Node 环境下不阻止进程退出
      (this.timer as { unref: () => void }).unref();
    }
    return () => this.stop();
  }

  stop(): void {
    if (this.timer) {
      this.timers.clear(this.timer);
      this.timer = null;
    }
  }

  /** UI 文案。必须明确写出"未选定 Authority"，不得含糊为"加载中"。 */
  describe(): string {
    switch (this.state) {
      case 'REACHABLE':
        return '任务 Authority 已连接';
      case 'UNKNOWN':
        return '正在确认任务 Authority 状态';
      case 'UNAVAILABLE':
      default:
        return '未选定任务 Authority，Agent 执行已禁用';
    }
  }

  private transition(to: AuthorityAvailability, reason: string): void {
    if (to === this.state) return;
    const t: AvailabilityTransition = {
      from: this.state,
      to,
      at: this.stamp(),
      reason,
    };
    this.state = to;
    this.history.push(t);
    for (const fn of this.listeners) fn(t, this.lastHealth);
  }
}
