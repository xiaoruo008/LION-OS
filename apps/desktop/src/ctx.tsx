import { createContext, useContext } from 'react';
import type { ProjectRow, WorkspaceRow } from './api.ts';
import type { Lang } from './i18n.ts';
import type { TaskActivity } from './use-task-events.ts';

export interface AppCtx {
  workspaces: WorkspaceRow[];
  projects: ProjectRow[];
  workspaceId: string | null;
  projectId: string | null;
  /** 当前客户（tenant）ID，用于反馈等写入的租户隔离；无真实客户时为 null。 */
  customerId: string | null;
  setCustomerId: (id: string | null) => void;
  setWorkspaceId: (id: string | null) => void;
  setProjectId: (id: string | null) => void;
  refreshWorkspaces: () => void;
  refreshProjects: () => void;
  /** LOOP28: 可选 params 支持 assistant 导航携带 assetId/reviewId 到 review-item。 */
  goto: (screen: string, params?: { assetId?: string; reviewId?: string; projectId?: string; sourceUrl?: string; provider?: 'seedance' }) => void;
  navParams?: { assetId?: string; reviewId?: string; projectId?: string; sourceUrl?: string; provider?: 'seedance' } | null;
  lang: Lang;
  setLang: (l: Lang) => void;
  studioMode: boolean;
  advanced: boolean;
  prepareWork: (goal: string) => void;
  startNewWork: () => void;
  /** PHASE3: 来自真实 worker:event 的活动状态；无事件恒为 IDLE，绝不伪造进度。 */
  activity: TaskActivity;
  /** 真实任务活动到达时刷新员工能力状态（重新调用 employee:capabilities）。 */
  refreshCapabilities: () => void;
}

export const Ctx = createContext<AppCtx | null>(null);

export function useApp(): AppCtx {
  const c = useContext(Ctx);
  if (!c) throw new Error('AppCtx 未提供');
  return c;
}

export function useProject(): string {
  const c = useApp();
  if (!c.projectId) throw new Error('NO_PROJECT');
  return c.projectId;
}
