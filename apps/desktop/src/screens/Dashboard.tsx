/**
 * 工作台（LOOP27）—— 普通运营打开 LION 的第一眼。
 *
 * 首屏只回答业务问题：今天有什么任务、AI 在做什么、哪些等待审核、
 * 最近有什么成果、下一步做什么。技术状态收进「系统状态」折叠区。
 * V7 3D 智能宇宙保留为可切换视图，并与真实业务数据联动。
 */
import { useCallback, useEffect, useState } from 'react';
import { call } from '../api.ts';
import { Badge, Btn, Card, Empty, ErrLine, StatusDot, useAsync } from '../ui.tsx';
import { useApp } from '../ctx.tsx';
import { KnowledgeUniverse } from '../three/KnowledgeUniverse.tsx';
import { WORKSPACE_TEXT } from '../i18n.ts';
import type {
  CapabilityStatus,
  EmployeeCapability,
  EmployeeRuntimeState,
} from '../../../../packages/core/src/loop28/contracts.ts';

interface WorkspaceData {
  projectCount: number;
  activeTasks: { taskId: string; label: string; state: string; updatedAt: string }[];
  pendingReview: { assetId: string; label: string; createdAt: string }[];
  recentResults: { exportId: string; label: string; channel: string; createdAt: string }[];
  nextAction: string;
}
interface Employee {
  employeeId: string | null; roleId: string; displayName: string; responsibility: string;
  status: 'IDLE' | 'RUNNING' | 'WAITING_APPROVAL' | 'DONE' | 'ERROR' | 'NOT_CONNECTED';
  isRealInstance: boolean;
  taskId: string | null; projectId: string | null; lastActivityAt: string | null;
  lastOutput: string | null; failureReason: string | null;
}
const EMP_STATUS: Record<Employee['status'], string> = {
  IDLE: '当前空闲', RUNNING: '正在工作', WAITING_APPROVAL: '等待审核',
  DONE: '已完成', ERROR: '处理失败', NOT_CONNECTED: '暂未接入',
};
const STATE_LABEL: Record<string, string> = {
  SUBMITTED: '处理中', RUNNING: '处理中', IN_PROGRESS: '处理中',
  GENERATED: '已完成待审', EXPORTED: '已交付', SUCCEEDED: '已完成',
  QUEUED: '等待处理', FAILED: '处理失败', BLOCKED: '暂时无法继续',
};
const dt = (s: string) => { try { return new Date(s).toLocaleString('zh-CN'); } catch { return s; } };

// LOOP28：岗位能力状态（来自 employee:capabilities，与旧 dashboard:employees 视图分开）
const CAP_LABEL: Record<CapabilityStatus, string> = {
  CONNECTED: '已接入', PARTIAL: '部分接入', NOT_CONNECTED: '未接入',
};
const CAP_KIND: Record<CapabilityStatus, 'ok' | 'warn' | 'fail'> = {
  CONNECTED: 'ok', PARTIAL: 'warn', NOT_CONNECTED: 'fail',
};
const RUN_LABEL: Record<EmployeeRuntimeState, string> = {
  IDLE: '空闲', RUNNING: '运行中', WAITING_APPROVAL: '等待审核',
  DONE: '已完成', ERROR: '失败', NOT_CONNECTED: '未接入运行态',
};
const RUN_KIND: Record<EmployeeRuntimeState, 'ok' | 'warn' | 'fail' | 'info' | 'plain'> = {
  IDLE: 'plain', RUNNING: 'info', WAITING_APPROVAL: 'warn',
  DONE: 'ok', ERROR: 'fail', NOT_CONNECTED: 'plain',
};

export function Dashboard() {
  const app = useApp();
  const wt = WORKSPACE_TEXT[app.lang];
  const [view, setView] = useState<'work' | 'universe'>('work');
  const [showTech, setShowTech] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [tech, setTech] = useState<Record<string, unknown>>({});

  const load = useCallback(async () => {
    try {
      const ws = await call<WorkspaceData>('dashboard:workspace', { projectId: app.projectId ?? undefined });
      setData(ws);
      setError(null);
    } catch (e) { setError(e instanceof Error ? e.message : String(e)); }
  }, [app.projectId]);
  const [data, setData] = useState<WorkspaceData | null>(null);
  const [employees, setEmployees] = useState<Employee[]>([]);
  const [focusEmp, setFocusEmp] = useState<Employee | null>(null);
  const [caps, setCaps] = useState<readonly EmployeeCapability[]>([]);
  const [focusCapId, setFocusCapId] = useState<string | null>(null);
  useEffect(() => { void load(); }, [load]);
  useEffect(() => {
    call<Employee[]>('dashboard:employees').then(setEmployees).catch(() => setEmployees([]));
  }, []);
  // LOOP28：岗位能力接入看 capabilityStatus / canExecute，employeeId=null 不是「岗位未接入」。
  useEffect(() => {
    let alive = true;
    void call<EmployeeCapability[]>('employee:capabilities', {})
      .then((list) => { if (alive) setCaps(list); })
      .catch(() => { if (alive) setCaps([]); });
    return () => { alive = false; };
  }, [app.activity.eventCount]); // PHASE3: 真实任务事件到达时重新探测能力，不再是挂载快照

  const loadTech = async () => {
    const [i, w, s] = await Promise.all([
      call('app:info'), call('worker:health'), call('works:stats'),
    ]);
    setTech({ app: i, worker: w, stats: s });
  };

  const go = (screen: string) => app.goto?.(screen);

  return (
    <div className="stack">
      <Card>
        <div className="row-between">
          <div>
            <h2>{wt.workbench}</h2>
            <p className="muted">{wt.subtitle}</p>
          </div>
          <div className="row-between" style={{ gap: 6 }}>
            <Btn onClick={() => setView('work')}>{wt.bizWork}</Btn>
            <Btn onClick={() => { setView('universe'); }}>{wt.universe}</Btn>
          </div>
        </div>
      </Card>

      {view === 'universe' ? (
        <>
          <Card>
            <p className="muted">智能宇宙呈现岗位视图与真实任务状态。当前是岗位映射，不是真实员工实例；没有任务显示空闲或暂未接入，不播放假动画。</p>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 300px', gap: 12 }}>
              <div style={{ height: 460, borderRadius: 10, overflow: 'hidden' }}>
                <KnowledgeUniverse
                  status={
                    app.activity.status === 'ERROR' || employees.some((e) => e.status === 'ERROR') ? 'ERROR'
                    : app.activity.status === 'WAITING_APPROVAL' || employees.some((e) => e.status === 'WAITING_APPROVAL') ? 'WAITING_APPROVAL'
                    : app.activity.status === 'DONE' ? 'DONE'
                    : app.activity.status === 'WORKING' || employees.some((e) => e.status === 'RUNNING') ? 'WORKING'
                    : 'IDLE'
                  }
                  onNodeFocus={(node) => {
                    const idx = Number(node) || 0;
                    setFocusEmp(employees[idx % Math.max(employees.length, 1)] ?? null);
                  }}
                  onActivity={(text) => { void text; }} // 活动文案由下方真实事件条展示，不重复模拟
                />
              </div>
              <div>
                <h3>AI 岗位（岗位视图）</h3>
                {employees.length === 0 && <Empty>暂无员工状态。</Empty>}
                {employees.map((e) => (
                  <button key={e.roleId} className="choice" style={{ width: '100%', marginBottom: 6, textAlign: 'left' }}
                    onClick={() => setFocusEmp(e)}>
                    <div className="row-between"><strong>{e.displayName}</strong>
                      <Badge kind={e.status === 'ERROR' || e.status === 'NOT_CONNECTED' ? 'warn' : e.status === 'IDLE' ? 'plain' : 'info'}>{EMP_STATUS[e.status]}</Badge>
                    </div>
                    <span className="muted">{e.responsibility}</span>
                  </button>
                ))}
                {focusEmp && (
                  <div className="note" style={{ marginTop: 8 }}>
                    <strong>{focusEmp.displayName}</strong><br />
                    岗位：{focusEmp.responsibility}<br />
                    当前任务：{focusEmp.taskId ? focusEmp.taskId.slice(0, 16) : '无'}<br />
                    项目：{focusEmp.projectId ? focusEmp.projectId.slice(0, 16) : '无'}<br />
                    最近活动：{focusEmp.lastActivityAt ? dt(focusEmp.lastActivityAt) : '无'}<br />
                    {focusEmp.failureReason ? `失败原因：${focusEmp.failureReason}` : ''}
                  </div>
                )}
              </div>
            </div>
          </Card>
        </>
      ) : (
        <>
          {error && <ErrLine error={error} />}
          {app.activity.eventCount > 0 && (
            <Card right={<Badge kind={app.activity.status === 'ERROR' ? 'fail' : app.activity.status === 'WORKING' ? 'info' : 'ok'}>真实事件 · {app.activity.status}</Badge>}>
              <div className="row-between" style={{ gap: 8 }}>
                <span>{app.activity.message}</span>
                <span className="muted mono">{app.activity.eventCount} 条 · {dt(app.activity.at)}</span>
              </div>
            </Card>
          )}
          <Card>
            <div className="row-between">
              <h3>{wt.next}</h3>
              <Badge kind="info">建议下一步</Badge>
            </div>
            <p style={{ fontSize: 16, margin: '8px 0' }}>{data?.nextAction ?? '正在读取工作台…'}</p>
            <div className="row-between" style={{ gap: 8, flexWrap: 'wrap' }}>
              <Btn kind="primary" onClick={() => go('products')}>录入商品资料</Btn>
              <Btn onClick={() => go('visual')}>生成商品图片</Btn>
              <Btn onClick={() => go('creator')}>创作 UGC 内容</Btn>
            </div>
          </Card>

          <div className="grid-3">
            <Card>
              <h3>{wt.active}</h3>
              {(data?.activeTasks.length ?? 0) === 0
                ? <Empty>{wt.emptyActive}</Empty>
                : data!.activeTasks.map((t) => (
                    <div className="row-between" key={t.taskId}>
                      <span>{t.label}</span>
                      <Badge kind="warn">{STATE_LABEL[t.state] ?? t.state}</Badge>
                    </div>
                  ))}
            </Card>
            <Card>
              <h3>{wt.review}</h3>
              {(data?.pendingReview.length ?? 0) === 0
                ? <Empty>{wt.emptyReview}</Empty>
                : data!.pendingReview.slice(0, 5).map((a) => (
                    <div className="row-between" key={a.assetId}>
                      <span>{a.label}</span><span className="muted">{dt(a.createdAt)}</span>
                    </div>
                  ))}
            </Card>
            <Card>
              <h3>{wt.results}</h3>
              {(data?.recentResults.length ?? 0) === 0
                ? <Empty>{wt.emptyResults}</Empty>
                : data!.recentResults.map((e) => (
                    <div className="row-between" key={e.exportId}>
                      <span>{e.label}</span><span className="muted">{e.channel}</span>
                    </div>
                  ))}
            </Card>
          </div>

          <Card>
            <h3>{wt.overview}</h3>
            <div className="row-between" style={{ gap: 16, flexWrap: 'wrap' }}>
              <span>{wt.projects} <strong>{data?.projectCount ?? '—'}</strong></span>
              <span>{wt.activeTasks} <strong>{data?.activeTasks.length ?? '—'}</strong></span>
              <span>{wt.pending} <strong>{data?.pendingReview.length ?? '—'}</strong></span>
              <span>{wt.delivered} <strong>{data?.recentResults.length ?? '—'}</strong></span>
            </div>
          </Card>

          <Card title="AI 岗位能力" right={<Badge kind="info">employee:capabilities</Badge>}>
            <p className="muted">
              岗位是能力执行单元（无独立员工实例）；employeeId 为空不代表未接入，接入以 capabilityStatus / canExecute 为准。点击岗位查看任务与输出详情。
            </p>
            {caps.length === 0 && <Empty>能力注册表暂无岗位。</Empty>}
            <div className="cap-grid">
              {caps.map((c) => (
                <button
                  key={c.roleId}
                  className={`cap-card ${focusCapId === c.roleId ? 'active' : ''}`}
                  onClick={() => setFocusCapId((prev) => (prev === c.roleId ? null : c.roleId))}
                >
                  <div className="row-between">
                    <strong>{c.displayName}</strong>
                    <Badge kind={CAP_KIND[c.capabilityStatus]}>{CAP_LABEL[c.capabilityStatus]}</Badge>
                  </div>
                  <div className="muted">{c.responsibility}</div>
                  <div className="cap-meta">
                    <Badge kind={RUN_KIND[c.runtimeState]}>{RUN_LABEL[c.runtimeState]}</Badge>
                    <span>{c.canExecute ? '可执行' : '暂不可执行'}</span>
                    <span>后端：{c.backendRef ? <code>{c.backendRef}</code> : '—'}</span>
                  </div>
                  <div className="muted">动作：{c.supportedActions.join('、') || '—'}</div>
                  {focusCapId === c.roleId && (
                    <div className="cap-detail">
                      <div>角色 ID：<code>{c.roleId}</code></div>
                      <div>员工实例：{c.employeeId ? <code>{c.employeeId}</code> : '岗位执行单元（无独立员工实例）'}</div>
                      <div>当前任务：{c.activeTaskId ? <code>{c.activeTaskId}</code> : '无'}</div>
                      <div>最近任务：{c.latestTaskId ? <code>{c.latestTaskId}</code> : '无'}</div>
                      <div>最近输出：{c.lastResultId ? <code>{c.lastResultId}</code> : '无'}</div>
                      <div>失败原因：{c.failureReason ?? '无'}</div>
                      <div>状态更新于：{dt(c.statusUpdatedAt)}</div>
                    </div>
                  )}
                </button>
              ))}
            </div>
          </Card>
        </>
      )}

      <Card>
        <button className="btn" onClick={() => { setShowTech((v) => !v); if (!showTech) void loadTech(); }}>
          {showTech ? wt.techHide : wt.tech}
        </button>
        {showTech && <pre>{JSON.stringify(tech, null, 2)}</pre>}
      </Card>
    </div>
  );
}
