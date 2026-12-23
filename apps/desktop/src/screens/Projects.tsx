import { useEffect, useState } from 'react';
import { call, type ProjectRow } from '../api.ts';
import { Badge, Btn, Card, Empty, Field, useToast } from '../ui.tsx';
import { useApp } from '../ctx.tsx';

export function Projects() {
  const app = useApp();
  const toast = useToast();
  const [name, setName] = useState('');
  const [objective, setObjective] = useState('');
  const [busy, setBusy] = useState(false);
  const [customerName, setCustomerName] = useState('');

  useEffect(() => { app.refreshProjects(); }, [app.workspaceId]); // eslint-disable-line react-hooks/exhaustive-deps

  const create = async (): Promise<void> => {
    if (!app.workspaceId) { toast('err', '先选择工作区'); return; }
    if (!name.trim()) { toast('err', '项目名不能为空'); return; }
    if (!app.customerId) { toast('err', '请先新建或选择客户'); return; }
    setBusy(true);
    try {
      const p = await call<ProjectRow>('works:createProject', {
        workspaceId: app.workspaceId,
        customerId: app.customerId,
        name: name.trim(),
        objective: objective.trim() || undefined,
      });
      toast('ok', `项目已创建：${p.name}`);
      setName(''); setObjective('');
      app.refreshProjects();
      app.setProjectId(p.projectId);
    } catch (e) {
      toast('err', e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const createCustomer = async (): Promise<void> => {
    if (!customerName.trim()) return;
    setBusy(true);
    try {
      const customer = await call<{ customerId: string }>('customer:create', { name: customerName.trim(), market: null });
      app.setCustomerId(customer.customerId);
      app.refreshProjects();
      setCustomerName('');
    } catch { toast('err', '无法新建客户，请核对名称和当前权限。'); }
    finally { setBusy(false); }
  };

  /** 软删除：只改状态，资产与溯源全部保留（硬删会毁掉取证链）。 */
  const archive = async (projectId: string, archived: boolean): Promise<void> => {
    try {
      await call<ProjectRow>('works:archiveProject', { projectId, archived });
      toast('ok', archived ? '已归档（资产保留）' : '已恢复');
      app.refreshProjects();
    } catch (e) {
      toast('err', e instanceof Error ? e.message : String(e));
    }
  };

  return (
    <div className="split">
      <div className="col" style={{ gap: 12 }}>
        <Card title={`项目（工作区：${app.workspaces.find((w) => w.workspaceId === app.workspaceId)?.name ?? '未选择'}）`}>
          {app.projects.length === 0 ? (
            <Empty>该工作区还没有项目。右侧创建第一个。</Empty>
          ) : (
            <table>
              <thead><tr><th>项目</th><th>目标</th><th>状态</th><th>创建时间</th><th></th></tr></thead>
              <tbody>
                {app.projects.map((p) => (
                  <tr key={p.projectId} style={p.projectId === app.projectId ? { background: 'rgba(76,154,255,0.08)' } : undefined}>
                    <td>
                      <strong>{p.name}</strong>
                    </td>
                    <td className="note">{p.objective ?? '—'}</td>
                    <td>{p.status === 'ARCHIVED'
                      ? <Badge kind="warn">已归档</Badge>
                      : <Badge kind="ok">使用中</Badge>}</td>
                    <td className="mono note">{new Date(p.createdAt).toLocaleString()}</td>
                    <td>
                      <div className="row" style={{ gap: 6 }}>
                        {p.projectId === app.projectId
                          ? <Badge kind="ok">当前</Badge>
                          : <Btn sm onClick={() => { app.setProjectId(p.projectId); toast('ok', `已打开：${p.name}`); }}>打开</Btn>}
                        <Btn sm onClick={() => archive(p.projectId, p.status !== 'ARCHIVED')}>
                          {p.status === 'ARCHIVED' ? '恢复' : '归档'}
                        </Btn>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </Card>

        {app.advanced && <Card title="工作区">
          <table>
            <thead><tr><th>名称</th><th>创建时间</th><th></th></tr></thead>
            <tbody>
              {app.workspaces.map((w) => (
                <tr key={w.workspaceId}>
                  <td>{w.name}<div className="mono note">{w.workspaceId}</div></td>
                  <td className="mono note">{new Date(w.createdAt).toLocaleString()}</td>
                  <td>{w.workspaceId === app.workspaceId
                    ? <Badge kind="ok">当前</Badge>
                    : <Btn sm onClick={() => app.setWorkspaceId(w.workspaceId)}>切换</Btn>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>}
      </div>

      <div className="col" style={{ gap: 12 }}>
        <Card title="新建客户">
          <Field label="客户名称"><input value={customerName} onChange={e => setCustomerName(e.target.value)} placeholder="客户名称" /></Field>
          <Btn onClick={createCustomer} disabled={busy || !customerName.trim()}>创建客户</Btn>
        </Card>
        <Card title="新建项目">
          <div className="col">
            <Field label="项目名称">
              <input type="text" value={name} onChange={(e) => setName(e.target.value)} placeholder="项目名称" />
            </Field>
            <Field label="项目目标">
              <textarea value={objective} onChange={(e) => setObjective(e.target.value)} placeholder="写下这个项目要交付的内容" />
            </Field>
            <Btn kind="primary" onClick={create} disabled={busy || !app.customerId}>创建项目</Btn>
          </div>
        </Card>
      </div>
    </div>
  );
}
