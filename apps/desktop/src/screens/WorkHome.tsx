import { useEffect, useState } from 'react';
import { call } from '../api.ts';
import { useApp } from '../ctx.tsx';
import { planParagraphs } from '../plan-view.ts';
import { Badge, Btn, Card, Empty } from '../ui.tsx';
import { taskLabels } from '../components/LivingCompanion.tsx';
import type { IpcMap } from '../../../../packages/core/src/ipc/contract.ts';
import type { BusinessTaskEvent } from '../../../../packages/core/src/ipc/task-event.ts';
import type { ReviewQueue } from '../../../../packages/core/src/loop28/contracts.ts';
import { Projects } from './Projects.tsx';

type Receipt = NonNullable<IpcMap['hermes:query']['res']>;

export function WorkHome({ taskEvent }: { taskEvent: BusinessTaskEvent | null }) {
  const app = useApp();
  const [receipts, setReceipts] = useState<Record<string, Receipt | null>>({});
  const [assetId, setAssetId] = useState<string | null>(null);
  const [materialCount, setMaterialCount] = useState<number | null>(null);
  const [notice, setNotice] = useState('');
  const current = app.projects.find(project => project.projectId === app.projectId);
  const receipt = current && receipts[current.projectId];
  const projectIds = app.projects.map(project => project.projectId).join('\n');
  useEffect(() => {
    let active = true;
    const refresh = async () => {
      const entries = await Promise.allSettled(projectIds.split('\n').filter(Boolean).map(async projectId =>
        [projectId, await call<Receipt | null>('hermes:query', { projectId })] as const));
      if (active) setReceipts(Object.fromEntries(entries.flatMap(row => row.status === 'fulfilled' ? [row.value] : [])));
    };
    void refresh();
    const timer = window.setInterval(refresh, 4000);
    return () => { active = false; window.clearInterval(timer); };
  }, [projectIds, taskEvent]);

  useEffect(() => {
    const projectId = app.projectId;
    setAssetId(null);
    setMaterialCount(null);
    if (!projectId) return;
    let active = true;
    void Promise.all([
      call<ReviewQueue>('review:list', { projectId, status: 'PENDING' }),
      call<IpcMap['works:listAssets']['res']>('works:listAssets', { projectId }),
    ]).then(([queue, assets]) => {
      if (!active) return;
      setAssetId(queue.items[0]?.assetId ?? null);
      setMaterialCount(assets.filter(asset => !asset.role?.startsWith('export') && asset.role !== 'review_draft').length);
    }).catch(() => undefined);
    return () => { active = false; };
  }, [app.projectId, taskEvent]);

  async function recover() {
    if (!receipt) return;
    try {
      const updated = await call<Receipt>('hermes:recover', { projectId: receipt.projectId, taskId: receipt.taskId });
      setReceipts(previous => ({ ...previous, [receipt.projectId]: updated }));
      setNotice(updated.state === 'BLOCKED' ? '已保留原记录。可以检查提示并重新提交。' : '已读取并保留现有工作状态。');
    } catch { setNotice('暂时无法读取恢复状态，请返回原工作后重试。'); }
  }
  function state(projectId: string, archived: boolean) {
    switch (receipts[projectId]?.state) {
      case 'SUBMITTED': case 'RUNNING': return '进行中';
      case 'BLOCKED': case 'FAILED': return '遇到问题';
      case 'SUCCEEDED': return projectId === app.projectId && assetId ? '等待确认' : '方案已完成';
      default: return archived ? '已归档' : '准备中';
    }
  }
  return <div className="page-stack loop05-work">
    <Card title="工作列表" right={<Btn onClick={app.startNewWork}>另开一项工作</Btn>}>
      {app.projects.length ? <ul className="loop05-work-list">{app.projects.map(project => <li key={project.projectId}>
        <button type="button" data-work={project.projectId} aria-current={project.projectId === app.projectId ? 'true' : undefined} onClick={() => { setNotice(''); app.setProjectId(project.projectId); }}>
          <strong>{workTitle(project.name,app.lang)}</strong><span>{state(project.projectId, project.status === 'ARCHIVED')}</span>
        </button>
      </li>)}</ul> : <Empty>还没有工作。可从「开始新工作」直接提交目标或资料。</Empty>}
    </Card>
    {current && <Card title={workTitle(current.name,app.lang)} right={<Badge kind="info">{state(current.projectId, current.status === 'ARCHIVED')}</Badge>}>
      <dl className="loop05-facts">
        <dt>原始需求</dt><dd><details><summary>查看原始需求</summary><p>{current.objective || '没有单独记录工作目标。'}</p></details></dd>
        <dt>已提供资料</dt><dd>{materialCount === null ? '正在读取' : `${materialCount} 份`} <button className="btn ghost sm" onClick={() => app.goto('asset-library')}>查看资料</button></dd>
        {taskEvent && <><dt>当前进度</dt><dd>{taskLabels[taskEvent.phase][app.lang === 'zh' ? 0 : 1]}</dd></>}
        <dt>需要你决定</dt><dd>{assetId ? '打开作品进行审核。' : receipt?.preproduction ? '核对方案、待确认资料和预算后，再决定是否继续。' : receipt?.state === 'SUCCEEDED' ? '在工作台查看方案并决定是否制作。' : '等待工作进展。'}</dd>
      </dl>
      {receipt?.resultText && <details><summary>当前制作方案</summary>{planParagraphs(receipt.resultText).map((line, index) => <p key={index}>{line}</p>)}</details>}
      <div className="row">
        <Btn kind="primary" onClick={() => app.goto('workspace')}>继续交代工作</Btn>
        {assetId && <Btn onClick={() => app.goto('works', { assetId })}>打开待审核作品</Btn>}
        {(receipt?.state === 'BLOCKED' || receipt?.state === 'FAILED') && <Btn onClick={() => void recover()}>查看恢复状态</Btn>}
      </div>
      {notice && <p role="status">{notice}</p>}
    </Card>}
    <details className="card"><summary>管理店铺及归档工作</summary><Projects /></details>
  </div>;
}
import { workTitle } from '../work-title.ts';
