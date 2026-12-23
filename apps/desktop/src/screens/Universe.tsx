/**
 * 智能宇宙（LOOP28 Agent E）—— 岗位节点视图。
 *
 * 每个节点稳定映射到 EmployeeCapability.roleId；状态来自 employee:capabilities 的真实
 * capabilityStatus / canExecute / runtimeState，不使用随机数、不播放假动画。
 * 岗位是能力执行单元（无独立员工实例），employeeId=null 不等于「岗位未接入」。
 */
import { useEffect, useState, type ReactNode } from 'react';
import { call } from '../api.ts';
import { useApp } from '../ctx.tsx';
import { Badge, Card, Empty, ErrLine } from '../ui.tsx';
import type {
  CapabilityStatus,
  EmployeeCapability,
  EmployeeRuntimeState,
} from '../../../../packages/core/src/loop28/contracts.ts';

const CAP_LABEL: Record<CapabilityStatus, string> = {
  CONNECTED: '已接入',
  PARTIAL: '部分接入',
  NOT_CONNECTED: '未接入',
};
const CAP_KIND: Record<CapabilityStatus, 'ok' | 'warn' | 'fail'> = {
  CONNECTED: 'ok',
  PARTIAL: 'warn',
  NOT_CONNECTED: 'fail',
};
const RUN_LABEL: Record<EmployeeRuntimeState, string> = {
  IDLE: '空闲',
  RUNNING: '运行中',
  WAITING_APPROVAL: '等待审核',
  DONE: '已完成',
  ERROR: '失败',
  NOT_CONNECTED: '未接入运行态',
};
const RUN_KIND: Record<EmployeeRuntimeState, 'ok' | 'warn' | 'fail' | 'info' | 'plain'> = {
  IDLE: 'plain',
  RUNNING: 'info',
  WAITING_APPROVAL: 'warn',
  DONE: 'ok',
  ERROR: 'fail',
  NOT_CONNECTED: 'plain',
};

const dt = (s: string): string => {
  try { return new Date(s).toLocaleString('zh-CN'); } catch { return s; }
};

function DetailRow({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="universe-detail-row">
      <span className="universe-detail-label">{label}</span>
      <span className="universe-detail-value">{children}</span>
    </div>
  );
}

export function Universe() {
  const app = useApp();
  const [caps, setCaps] = useState<readonly EmployeeCapability[]>([]);
  const [focus, setFocus] = useState<EmployeeCapability | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let alive = true;
    void call<EmployeeCapability[]>('employee:capabilities', {})
      .then((list) => {
        if (!alive) return;
        setCaps(list);
        setFocus(list[0] ?? null);
      })
      .catch((e: unknown) => {
        if (alive) setError(e instanceof Error ? e.message : String(e));
      })
      .finally(() => { if (alive) setLoading(false); });
    return () => { alive = false; };
  }, [app.activity.eventCount]); // PHASE3: 真实任务事件到达时重新探测，不再挂载快照

  return (
    <div className="stack universe-page">
      <Card title="智能宇宙 · 岗位节点" right={<Badge kind="info">employee:capabilities</Badge>}>
        <p className="muted">
          每个节点对应一个稳定 roleId；能力状态与运行态均来自真实岗位能力注册表，不使用随机数据。
          岗位是执行单元（无独立员工实例），不因 employeeId 为空而判定为未接入。
        </p>
        {app.activity.eventCount > 0 && (
          <div className="note" style={{ marginTop: 6 }}>
            <Badge kind={app.activity.status === 'ERROR' ? 'fail' : app.activity.status === 'WORKING' ? 'info' : 'ok'}>{app.activity.status}</Badge>
            {' '}{app.activity.message} <span className="muted">（{app.activity.eventCount} 条真实事件）</span>
          </div>
        )}
        {error && <ErrLine error={error} />}
        {loading && <div className="muted">正在读取岗位能力…</div>}
        {!loading && caps.length === 0 && <Empty>能力注册表暂无岗位节点。</Empty>}
        <div className="universe-grid">
          {caps.map((cap) => (
            <button
              key={cap.roleId}
              className={`universe-node ${focus?.roleId === cap.roleId ? 'active' : ''}`}
              onClick={() => setFocus(cap)}
            >
              <div className="universe-node-role mono">{cap.roleId}</div>
              <strong>{cap.displayName}</strong>
              <div className="universe-node-badges">
                <Badge kind={CAP_KIND[cap.capabilityStatus]}>{CAP_LABEL[cap.capabilityStatus]}</Badge>
                <Badge kind={RUN_KIND[cap.runtimeState]}>{RUN_LABEL[cap.runtimeState]}</Badge>
              </div>
              <div className="muted">{cap.responsibility}</div>
              <div className="universe-node-foot">
                <span>{cap.canExecute ? '可执行' : '暂不可执行'}</span>
                <span>动作 {cap.supportedActions.length}</span>
              </div>
            </button>
          ))}
        </div>
      </Card>

      {focus && (
        <Card title={`岗位详情 · ${focus.displayName}`} right={<Badge kind={CAP_KIND[focus.capabilityStatus]}>{CAP_LABEL[focus.capabilityStatus]}</Badge>}>
          <div className="universe-detail">
            <DetailRow label="roleId"><code>{focus.roleId}</code></DetailRow>
            <DetailRow label="岗位名称">{focus.displayName}</DetailRow>
            <DetailRow label="职责">{focus.responsibility}</DetailRow>
            <DetailRow label="员工实例">
              {focus.employeeId ? <code>{focus.employeeId}</code> : '岗位执行单元（无独立员工实例）'}
            </DetailRow>
            <DetailRow label="真实实例">{focus.isRealInstance ? '是' : '否（能力接入与实例无关）'}</DetailRow>
            <DetailRow label="能力状态">{CAP_LABEL[focus.capabilityStatus]}</DetailRow>
            <DetailRow label="可否执行">{focus.canExecute ? '可执行' : '暂不可执行'}</DetailRow>
            <DetailRow label="运行态">{RUN_LABEL[focus.runtimeState]}</DetailRow>
            <DetailRow label="当前任务">{focus.activeTaskId ? <code>{focus.activeTaskId}</code> : '无'}</DetailRow>
            <DetailRow label="最近任务">{focus.latestTaskId ? <code>{focus.latestTaskId}</code> : '无'}</DetailRow>
            <DetailRow label="最近输出">{focus.lastResultId ? <code>{focus.lastResultId}</code> : '无'}</DetailRow>
            <DetailRow label="失败原因">{focus.failureReason ?? '无'}</DetailRow>
            <DetailRow label="可执行动作">
              {focus.supportedActions.length > 0 ? focus.supportedActions.join('、') : '无'}
            </DetailRow>
            <DetailRow label="后端引用">{focus.backendRef ? <code>{focus.backendRef}</code> : '—'}</DetailRow>
            <DetailRow label="状态更新于">{dt(focus.statusUpdatedAt)}</DetailRow>
          </div>
        </Card>
      )}
    </div>
  );
}
