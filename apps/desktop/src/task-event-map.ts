/**
 * 真实 worker:event → 可见任务状态的纯映射（无 DOM / React / Electron 依赖）。
 * 供 renderer hook 与 Node 单测共用；不读取时钟、不产生随机、不伪造进度。
 */
export type TaskActivityStatus = 'IDLE' | 'WORKING' | 'DONE' | 'ERROR' | 'WAITING_APPROVAL';

export interface TaskActivity {
  readonly status: TaskActivityStatus;
  readonly message: string;
  readonly at: string;
  readonly eventCount: number;
}

export const IDLE_ACTIVITY: TaskActivity = {
  status: 'IDLE', message: '', at: '', eventCount: 0,
};

export interface RawWorkerEvent {
  readonly kind?: string;
  readonly step?: string;
  readonly detail?: string;
  readonly text?: string;
  readonly error?: string;
  readonly info?: unknown;
}

/** 真实事件 → 可见状态。只有明确成功/失败字样才离开 WORKING 到终态。 */
export function mapWorkerEvent(ev: RawWorkerEvent): { status: TaskActivityStatus; message: string } {
  const kind = typeof ev.kind === 'string' ? ev.kind : '';
  const detail = typeof ev.detail === 'string' ? ev.detail : '';
  const step = typeof ev.step === 'string' ? ev.step : '';
  const text = typeof ev.text === 'string' ? ev.text : '';

  if (kind === 'boot_failed') return { status: 'ERROR', message: `Worker 启动失败：${ev.error ?? (text || '未知原因')}` };
  if (kind === 'exit') return { status: 'IDLE', message: `Worker 退出：${text || '无附加信息'}` };
  if (kind === 'error' || kind.endsWith('_failed')) return { status: 'ERROR', message: text || detail || ev.error || kind };
  if (kind === 'done' || kind === 'succeeded' || kind === 'generated' || kind === 'exported') {
    return { status: 'DONE', message: detail || step || kind };
  }
  if (kind === 'waiting_approval' || kind === 'review_required') {
    return { status: 'WAITING_APPROVAL', message: detail || step || kind };
  }
  if (kind === 'stderr') {
    return { status: 'WORKING', message: text.slice(0, 200) || 'Worker 输出日志' };
  }
  if (kind.endsWith('_progress') || kind === 'started' || kind === 'running') {
    return { status: 'WORKING', message: step ? `${step}${detail ? ' · ' + detail : ''}` : detail || kind };
  }
  return { status: 'WORKING', message: detail || step || text || kind || '收到后端事件' };
}
