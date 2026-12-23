import { useEffect, useState } from 'react';
import { call } from '../api.ts';
import { useApp } from '../ctx.tsx';
import { Badge, Btn, Card, Empty } from '../ui.tsx';
import type { IpcMap } from '../../../../packages/core/src/ipc/contract.ts';

const object = (value: unknown): Record<string, unknown> => value && typeof value === 'object' ? value as Record<string,unknown> : {};

export function MemoryHome() {
  const app = useApp();
  const [records, setRecords] = useState<IpcMap['works:listCorrections']['res']>([]);
  const [tick, refresh] = useState(0);
  const [busy, setBusy] = useState('');
  const [notice, setNotice] = useState('');
  useEffect(() => {
    const projectId = app.projectId;
    if (!projectId) return;
    let current = true;
    void call<IpcMap['works:listCorrections']['res']>('works:listCorrections', { projectId }).then(rows => {
      if (current) setRecords(rows);
    }).catch(() => { if (current) setNotice('暂时无法读取工作记忆。'); });
    return () => { current = false; };
  }, [app.projectId, tick]);

  async function toggle(correctionId: string, active: boolean) {
    if (!app.projectId || busy) return;
    setBusy(correctionId);
    try {
      await call('works:setCorrectionActive', { projectId:app.projectId, correctionId, active });
      setNotice(active ? '商品规则已启用。' : '商品规则已停用，原始意见仍保留。');
      refresh(value => value + 1);
    } catch { setNotice('这条规则的状态无法更新。请刷新后重试。'); }
    finally { setBusy(''); }
  }

  const memories = records.flatMap(record => {
    const after = object(record.after);
    const metadata = object(after.__lionLearning);
    const confirmed = metadata.source === 'UI' && !!metadata.actorId && (metadata.status === 'ACTIVE' || metadata.status === 'REVOKED');
    const nativeVerified = after.status === 'VERIFIED' && typeof after.content === 'string';
    if (!confirmed && !nativeVerified) return [];
    const active = metadata.status === 'ACTIVE' || nativeVerified;
    const content = String(metadata.rule || after.content || record.reason || '');
    if (!content) return [];
    const scope = metadata.skuId || after.scope === 'PRODUCT' ? '当前商品' : after.scope === 'BRAND' ? '品牌' : '已确认经验';
    return [{ record, content, scope, active, confirmed, changedAt:String(metadata.lastChangedAt || record.createdAt) }];
  });
  return <div className="page-stack"><Card title="已确认的记忆" right={app.projectId ? <Btn onClick={() => refresh(value => value+1)}>刷新</Btn> : null}>
    {!memories.length ? <Empty>{app.projectId ? '当前工作还没有已确认的规则。可在作品中提出修改，并选择将适用的要求保存为商品规则。' : '先打开一项工作，再查看它保存的规则。'}</Empty> :
      <ul className="loop05-memory-list">{memories.map(({ record, content, scope, active, confirmed, changedAt }) => <li key={record.correctionId}>
        <p>{content}</p><div className="row"><Badge kind={active ? 'ok' : 'plain'}>{active ? '已启用' : '已停用'}</Badge><span>{scope} · 人工确认 · {new Date(changedAt).toLocaleString()}</span>
          {confirmed && <Btn sm disabled={!!busy} onClick={() => void toggle(record.correctionId,!active)}>{active ? '停用' : '启用'}</Btn>}
        </div>
      </li>)}</ul>}
    <Btn onClick={() => app.goto(app.projectId ? 'works' : 'projects')}>{app.projectId ? '查看作品' : '打开我的工作'}</Btn>
    {notice && <p role="status">{notice}</p>}
  </Card></div>;
}
