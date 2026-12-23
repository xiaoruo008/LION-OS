/** LOOP33 · CEO / Agency 统一工作台。所有数值来自 business:overview 实时查询。 */
import { useCallback, useEffect, useState } from 'react';
import { call } from '../api.ts';
import { useApp } from '../ctx.tsx';

interface Overview {
  generatedAt: string; principalRole: string; customerCount: number; projectCount: number;
  productCount: number; assetCount: number; runningTasks: number; pendingHumanReview: number;
  qaRejected: number; recentDeliveries: number; outcomeRows: number; correctionRows: number;
  knowledgeAuditRows: number; unboundProjects: number; note: string;
}
interface Customer { customerId: string; name: string }
interface RoleTask { task_id: string; role_id: string; state: string; created_at: string }
interface WorkflowStep { roleId: string; taskId: string; state: string }
interface Workflow { workflowId: string; steps: WorkflowStep[]; verdict: string; note: string }

// 普通业务页只显示中文岗位/状态名；内部英文标识仅在高级模式展示。
const ROLE_LABEL: Record<string, string> = {
  real_world_researcher: '真实世界研究员', emotion_creative_director: '情绪与创意总监',
  authentic_video_producer: '真实视频制作', reality_delta_auditor: '现实差异审核',
  founder_knowledge_curator: '创始人知识整理', content_quality_auditor: '内容质量审核',
};
const STATE_LABEL: Record<string, string> = {
  SUCCEEDED: '已完成', COMPLETED: '已完成', RUNNING: '进行中', PENDING: '待执行',
  FAILED: '失败', BLOCKED: '受阻', QUEUED: '排队中',
};

export function BusinessWorkspace() {
  const { projectId, goto } = useApp();
  const [overview, setOverview] = useState<Overview | null>(null);
  const [customers, setCustomers] = useState<Customer[]>([]);
  const [roleTasks, setRoleTasks] = useState<RoleTask[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [objective, setObjective] = useState('我今天要给这个商品制作 20 条视频');
  const [workflow, setWorkflow] = useState<Workflow | null>(null);
  const [running, setRunning] = useState(false);
  const [workflowError, setWorkflowError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const [ov, cs, rt] = await Promise.all([
        call<Overview>('business:overview', { projectId: projectId ?? null }),
        call<Customer[]>('customer:list').catch(() => [] as Customer[]),
        call<RoleTask[]>('role:listTasks', { projectId: projectId ?? null }).catch(() => [] as RoleTask[]),
      ]);
      setOverview(ov); setCustomers(cs); setRoleTasks(rt); setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  }, [projectId]);

  useEffect(() => { void load(); }, [load]);

  const runWorkflow = useCallback(async () => {
    if (!objective.trim()) return;
    setRunning(true); setWorkflowError(null); setWorkflow(null);
    try {
      const wf = await call<Workflow>('role:runWorkflow', {
        objective: objective.trim(), projectId: projectId ?? null,
        customerId: customers[0]?.customerId ?? null, skuId: null,
      });
      setWorkflow(wf);
      await load();
    } catch (e) {
      setWorkflowError(e instanceof Error ? e.message : String(e));
    } finally {
      setRunning(false);
    }
  }, [objective, projectId, customers, load]);

  if (loading && !overview) return <div className="ds-loading">正在读取当前业务数据</div>;
  if (error) return <div className="ds-alert fail">工作台读取失败：{error} <button className="ds-btn ghost sm" onClick={() => void load()}>重试</button></div>;
  const o = overview;

  return (
    <div className="ds-page">
      <div className="ds-section">
        <h2 className="ds-section-title">今日工作</h2>
        <div className="ds-note">当前业务、客户项目、正在执行的任务、需要你决定的事项、待审核成果、最近交付与关键结果。</div>
      </div>

      <div className="ds-grid ds-grid-4 ds-section">
        <div className="ds-card"><div className="ds-kpi-label">当前客户</div><div className="ds-kpi-value">{o?.customerCount ?? '—'}</div><div className="ds-kpi-note">按客户授权实时统计</div></div>
        <div className="ds-card"><div className="ds-kpi-label">项目 / 商品标准</div><div className="ds-kpi-value">{o?.projectCount ?? '—'} / {o?.productCount ?? '—'}</div><div className="ds-kpi-note">未归属客户项目 {o?.unboundProjects ?? 0} 个，仅所有者可见</div></div>
        <div className="ds-card"><div className="ds-kpi-label">真实素材 / 血缘</div><div className="ds-kpi-value">{o?.assetCount ?? '—'} / {o?.knowledgeAuditRows ?? 0}</div><div className="ds-kpi-note">血缘记录需逐条追溯来源</div></div>
        <div className="ds-card"><div className="ds-kpi-label">业务结果</div><div className="ds-kpi-value">{o?.outcomeRows ?? '—'}</div><div className="ds-kpi-note">无真实数据不填推断值</div></div>
      </div>

      <div className="ds-grid ds-grid-2 ds-section">
        <div className="ds-card">
          <h3>正在执行与待复核</h3>
          <table className="ds-table"><tbody>
            <tr><td>进行中的任务</td><td className="num">{o?.runningTasks ?? 0}</td></tr>
            <tr><td>等待人工复核</td><td className="num">{o?.pendingHumanReview ?? 0}</td></tr>
            <tr><td>质量检查未通过</td><td className="num">{o?.qaRejected ?? 0}</td></tr>
            <tr><td>人类修正 / 知识审计</td><td className="num">{o?.correctionRows ?? 0} / {o?.knowledgeAuditRows ?? 0}</td></tr>
            <tr><td>最近交付</td><td className="num">{o?.recentDeliveries ?? 0}</td></tr>
          </tbody></table>
        </div>
        <div className="ds-card">
          <h3>需要你决定</h3>
          {(o?.unboundProjects ?? 0) > 0
            ? <div className="ds-alert warn">{o?.unboundProjects} 个历史项目尚未归属客户。归属后才能进入客户级隔离范围。</div>
            : <div className="ds-note">暂无待归属项目。</div>}
          <div style={{ marginTop: 12 }} className="ds-row">
            <button className="ds-btn ghost sm" onClick={() => goto('reality-ops')}>去归属客户</button>
            <button className="ds-btn ghost sm" onClick={() => goto('reality-review')}>查看待审核</button>
            <button className="ds-btn ghost sm" onClick={() => goto('product-reality')}>查看商品真实档案</button>
          </div>
        </div>
      </div>

      <div className="ds-card ds-section">
        <h3>用普通中文给狮子下任务</h3>
        <div className="ds-note">用普通中文说明目标即可，不需要写指令或填写复杂表单。狮子和六类岗位共用一个任务系统，按职责顺序执行，结果交给你审核。</div>
        <div className="ds-row" style={{ marginTop: 12 }}>
          <input className="ds-input" style={{ flex: 1, minWidth: 260 }} value={objective}
            onChange={(e) => setObjective(e.target.value)} placeholder="例如：这个商品细节不能变化，帮我策划并生产 20 条视频" />
          <button className="ds-btn" disabled={running || !objective.trim()} onClick={() => void runWorkflow()}>
            {running ? '正在协调岗位…' : '让狮子协调岗位'}
          </button>
        </div>
        {workflowError && <div className="ds-alert fail" style={{ marginTop: 10 }}>执行失败：{workflowError}</div>}
        {workflow && (
          <div style={{ marginTop: 12 }}>
            <div className="ds-badge ok">岗位链已完成 · 等待人工审核</div>
            <div className="ds-note" style={{ marginTop: 8 }}>{workflow.note}</div>
            <div className="ds-row" style={{ marginTop: 8 }}>
              {workflow.steps.map((s, i) => (
                <span key={s.taskId} className="ds-badge info">
                  {i + 1}. {ROLE_LABEL[s.roleId] ?? '岗位'} · {STATE_LABEL[s.state] ?? '待确认'}
                  <span className="ds-advanced ds-diag"> · {s.roleId} / {s.state}</span>
                </span>
              ))}
            </div>
          </div>
        )}
      </div>

      <div className="ds-card ds-section">
        <h3>岗位工作记录</h3>
        {roleTasks.length === 0
          ? <div className="ds-empty"><strong>暂无岗位工作</strong>用上面的自然语言入口下达第一个任务。</div>
          : <table className="ds-table"><thead><tr><th>岗位</th><th>状态</th><th>时间</th></tr></thead><tbody>
              {roleTasks.slice(0, 12).map((t) => (
                <tr key={t.task_id}>
                  <td>{ROLE_LABEL[t.role_id] ?? '岗位'}<span className="ds-advanced ds-diag"> · {t.role_id}</span></td>
                  <td>{STATE_LABEL[t.state] ?? '待确认'}<span className="ds-advanced ds-diag"> · {t.state}</span></td>
                  <td className="num">{t.created_at}</td>
                </tr>
              ))}
            </tbody></table>}
      </div>

      <div className="ds-note">数据来源：正式业务数据库实时查询 · 角色 {o?.principalRole ?? '—'} · {o?.generatedAt ?? '—'}</div>
    </div>
  );
}
