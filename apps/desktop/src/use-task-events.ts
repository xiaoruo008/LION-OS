/**
 * 真实任务事件订阅 hook（PHASE 3）。
 *
 * 唯一数据来源：主进程 worker:event（webContents.send），由真实后端任务发出：
 *   stderr / exit / boot_failed           Worker 生命周期
 *   analysis_progress / strategy_progress 分析/策略任务的真实步骤回调
 *   generated / exported / waiting_approval 等由各 handler 补发的事件
 *
 * 本模块不产生进度、不用 setInterval 伪造、不随机。没有真实事件时状态恒为 IDLE。
 * 纯映射逻辑在 task-event-map.ts（可 Node 单测，无 DOM 依赖）。
 */
import { useEffect, useRef, useState } from 'react';
import { bridge } from './api.ts';
import { isBusinessTaskEvent, type BusinessTaskEvent } from '../../../packages/core/src/ipc/task-event.ts';
import {
  mapWorkerEvent,
  IDLE_ACTIVITY,
  type TaskActivity,
  type RawWorkerEvent,
} from './task-event-map.ts';

export type { TaskActivity, TaskActivityStatus } from './task-event-map.ts';
export { IDLE_ACTIVITY, mapWorkerEvent } from './task-event-map.ts';

/** 订阅真实 worker:event；返回当前可见活动。事件停止即回落 IDLE（不保留假进度）。 */
export function useTaskActivity(): TaskActivity {
  const [activity, setActivity] = useState<TaskActivity>(IDLE_ACTIVITY);
  const countRef = useRef(0);

  useEffect(() => {
    let alive = true;
    const off = bridge().onWorkerEvent((payload) => {
      if (!alive || isBusinessTaskEvent(payload)) return;
      const ev = (payload && typeof payload === 'object' ? payload : {}) as RawWorkerEvent;
      const mapped = mapWorkerEvent(ev);
      countRef.current += 1;
      setActivity({
        status: mapped.status,
        message: mapped.message,
        at: new Date().toISOString(),
        eventCount: countRef.current,
      });
    });
    return () => { alive = false; off(); };
  }, []);

  return activity;
}

const terminal = (event: BusinessTaskEvent) =>
  event.phase === 'COMPLETED' || event.phase === 'FAILED' || event.phase === 'WAITING_CONFIRMATION';

export function useBusinessTaskEvent(projectId: string | null): BusinessTaskEvent | null {
  const [events, setEvents] = useState<BusinessTaskEvent[]>([]);
  useEffect(() => bridge().onWorkerEvent(payload => {
    if (!isBusinessTaskEvent(payload) || payload.projectId !== projectId) return;
    setEvents(previous => [...previous.filter(event => event.projectId === projectId && event.operationId !== payload.operationId), payload].slice(-32));
  }), [projectId]);
  const scoped = events.filter(event => event.projectId === projectId);
  return scoped.findLast(event => !terminal(event)) ?? scoped.at(-1) ?? null;
}
