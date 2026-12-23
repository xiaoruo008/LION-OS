/**
 * NullAuthorityAdapter —— 当前唯一允许的 Authority 实现。
 *
 * 它不模拟调度、不保持队列、不伪造进度。
 * 它的唯一职责是诚实地回答"没有 Authority"，让 AUTHORITY_UNAVAILABLE
 * 成为一条可运行、可测试、可展示的代码路径，而不是一片空白页。
 *
 * ⚠️ 禁止在此类中添加：
 *   - 内存队列 / 待处理列表
 *   - setInterval 假心跳
 *   - 任何形如 "submit 后本地排队，稍后自己执行" 的逻辑
 * 一旦出现，即构成 ADR-002 D1 所禁止的第二个 Authority。
 */

import {
  AuthorityError,
  NO_CAPABILITIES,
  type CapabilitySet,
  type EventPage,
  type GateDecision,
  type GoalSpec,
  type HealthReport,
  type AuthorityTaskHandle,
  type TaskResult,
  type TaskSnapshot,
  type TaskAuthorityPort,
} from './port.ts';

export const NULL_AUTHORITY_REASON = '未选定任务 Authority，Agent 执行已禁用';

export class NullAuthorityAdapter implements TaskAuthorityPort {
  private readonly reason: string;

  constructor(reason: string = NULL_AUTHORITY_REASON) {
    this.reason = reason;
  }

  capabilities(): CapabilitySet {
    // 全部 false，不保留任何"看起来能用"的开关。
    return NO_CAPABILITIES;
  }

  async health(): Promise<HealthReport> {
    return {
      available: false,
      latencyMs: 0,
      version: 'none',
      detail: this.reason,
    };
  }

  async submit(_goal: GoalSpec): Promise<AuthorityTaskHandle> {
    throw new AuthorityError('AUTHORITY_UNAVAILABLE', this.reason, 'submit rejected: no authority');
  }

  async status(_authorityTaskId: string): Promise<TaskSnapshot> {
    throw new AuthorityError('AUTHORITY_UNAVAILABLE', this.reason, 'status unavailable');
  }

  async cancel(_authorityTaskId: string, _reason: string): Promise<{ ok: boolean }> {
    throw new AuthorityError('AUTHORITY_UNAVAILABLE', this.reason, 'cancel unavailable');
  }

  async result(_authorityTaskId: string): Promise<TaskResult> {
    throw new AuthorityError('AUTHORITY_UNAVAILABLE', this.reason, 'result unavailable');
  }

  async events(_sinceCursor: string | null): Promise<EventPage> {
    throw new AuthorityError(
      'CAPABILITY_MISSING',
      '没有可订阅的事件源',
      'eventStream capability is false',
    );
  }

  async approve(
    _gateId: string,
    _decision: GateDecision,
    _actor: string,
    _reason: string,
  ): Promise<{ ok: boolean; receipt: string }> {
    throw new AuthorityError(
      'AUTHORITY_UNAVAILABLE',
      this.reason,
      'approval has no effect point without authority',
    );
  }
}
