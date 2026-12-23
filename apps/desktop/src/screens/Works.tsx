import { useCallback, useEffect, useState } from 'react';
import {
  call, fmtMs, type AssetRow, type CorrectionRow, type QaReport,
} from '../api.ts';
import { Badge, Btn, Card, Empty, Field, Kpi, useToast } from '../ui.tsx';
import { useApp } from '../ctx.tsx';

export function Works({ mediaOnly = false }: { mediaOnly?: boolean }) {
  const app = useApp();
  const toast = useToast();
  const [assets, setAssets] = useState<AssetRow[]>([]);
  const [corrections, setCorrections] = useState<CorrectionRow[]>([]);
  const [stats, setStats] = useState<Record<string, number>>({});
  const [qa, setQa] = useState<QaReport | null>(null);
  const [integrity, setIntegrity] = useState<{ ok: boolean; quickCheck: string; foreignKeyViolations: number; schemaVersion: number } | null>(null);
  const [backup, setBackup] = useState<{ path: string; bytes: number; digest: string } | null>(null);
  const [form, setForm] = useState({ targetKind: 'strategy', reason: '', before: '', after: '' });
  const [targetAssetId, setTargetAssetId] = useState('');

  const load = useCallback(async () => {
    try {
      setStats(await call<Record<string, number>>('works:stats'));
      if (app.projectId) {
        const [a, c, q] = await Promise.all([
          call<AssetRow[]>('works:listAssets', { projectId: app.projectId }),
          call<CorrectionRow[]>('works:listCorrections', { projectId: app.projectId }),
          call<QaReport | null>('qa:latest', { projectId: app.projectId }),
        ]);
        setAssets(a); setCorrections(c); setQa(q);
      }
    } catch (e) {
      toast('err', e instanceof Error ? e.message : String(e));
    }
  }, [app.projectId, toast]);

  useEffect(() => { void load(); }, [load]);

  const checkIntegrity = async (): Promise<void> => {
    try {
      const r = await call<typeof integrity>('works:integrity');
      setIntegrity(r ?? null);
      toast(r && r.ok ? 'ok' : 'err', r ? `schema v${r.schemaVersion} · ${r.quickCheck}` : '无结果');
    } catch (e) {
      toast('err', e instanceof Error ? e.message : String(e));
    }
  };

  const doBackup = async (): Promise<void> => {
    try {
      const r = await call<{ path: string; bytes: number; digest: string }>('works:backup');
      setBackup(r);
      toast('ok', `备份完成：${r.path}`);
    } catch (e) {
      toast('err', e instanceof Error ? e.message : String(e));
    }
  };

  const addCorrection = async (): Promise<void> => {
    if (!app.projectId) { toast('err', '先选择项目'); return; }
    if (!form.reason.trim()) { toast('err', '必须写修改原因'); return; }
    try {
      await call('works:addCorrection', {
        projectId: app.projectId,
        targetKind: form.targetKind,
        targetId: assets.some((asset) => asset.assetId === targetAssetId) ? targetAssetId : app.projectId,
        reason: form.reason.trim(),
        before: form.before.trim() || null,
        after: form.after.trim() || null,
      });
      toast('ok', '人工修正已记录');
      setForm({ targetKind: form.targetKind, reason: '', before: '', after: '' });
      await load();
    } catch (e) {
      toast('err', e instanceof Error ? e.message : String(e));
    }
  };

  return (
    <div className="col" style={{ gap: 12 }}>
      {!mediaOnly && <><div className="grid c4">
        <Kpi label="素材" value={stats.asset ?? 0} sub={`项目 ${stats.project ?? 0}`} />
        <Kpi label="参考视频" value={stats.reference ?? 0} />
        <Kpi label="时间线版本" value={stats.timeline ?? 0} />
        <Kpi label="导出" value={stats.export ?? 0} sub={`修正 ${stats.correction ?? 0}`} />
      </div>

      <div className="grid c2">
        <Card
          title="数据库健康"
          right={<Badge kind={integrity ? (integrity.ok ? 'ok' : 'fail') : 'plain'}>{integrity ? (integrity.ok ? 'OK' : 'FAIL') : '未检查'}</Badge>}
        >
          <div className="col">
            <div className="row">
              <Btn onClick={checkIntegrity}>完整性检查</Btn>
              <Btn onClick={doBackup}>备份</Btn>
            </div>
            {integrity && (
              <div className="note mono">
                quick_check={integrity.quickCheck} · fk_violations={integrity.foreignKeyViolations} · schema=v{integrity.schemaVersion}
              </div>
            )}
            {backup && (
              <div className="note mono" style={{ wordBreak: 'break-all' }}>
                备份：{backup.path}<br />{Math.round(backup.bytes / 1024)} KB · sha256 {backup.digest.slice(0, 16)}…
              </div>
            )}
          </div>
        </Card>

        <Card title="最近 QA">
          {qa ? (
            <div className="col">
              <div className="row">
                <Badge kind={qa.passed ? 'ok' : 'fail'}>{qa.passed ? 'PASS' : 'FAIL'}</Badge>
                <span className="note mono">{qa.qaId}</span>
              </div>
              <div className="mono note" style={{ wordBreak: 'break-all' }}>{qa.targetAbsPath}</div>
              <div className="note">{qa.findings.length} 项检查 · {new Date(qa.createdAt).toLocaleString()}</div>
            </div>
          ) : <div className="note">还没有 QA 记录。</div>}
        </Card>
      </div></>}

      <div className="grid c2">
        <Card title={`素材（${assets.length}）`}>
          {assets.length === 0 ? <Empty>当前项目还没有素材。</Empty> : (
            <table>
              <thead><tr><th>文件</th><th>类型</th><th className="num-col">大小</th><th className="num-col">时长</th><th></th></tr></thead>
              <tbody>
                {assets.map((a,index) => (
                  <tr key={a.assetId}>
                    <td>{mediaOnly ? `${({'image':'图片','video':'视频','audio':'音频','text':'文档'} as Record<string,string>)[a.kind] ?? '素材'} ${index+1}` : a.relPath}{!mediaOnly && <div className="note">{a.digest.slice(0, 12)}…</div>}</td>
                    <td><Badge kind="plain">{mediaOnly ? new Date(a.createdAt).toLocaleDateString() : a.kind}</Badge></td>
                    <td className="num-col mono">{Math.round(a.bytes / 1024)} KB</td>
                    <td className="num-col mono">{fmtMs(a.durationMs)}</td>
                    <td><Btn sm onClick={async () => {
                      const r = await call<{ absPath: string }>('asset:abs', { assetId: a.assetId });
                      await call('system:openPath', { target: r.absPath });
                    }}>打开</Btn></td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </Card>

        {!mediaOnly && <Card title="人工修正记录">
          <div className="col" style={{ marginBottom: 10 }}>
            <div className="grid c2" style={{ gap: 8 }}>
              <Field label="对象">
                <select value={form.targetKind} onChange={(e) => setForm({ ...form, targetKind: e.target.value })}>
                  <option value="strategy">创意方案</option>
                  <option value="timeline">时间线</option>
                  <option value="subtitle">字幕</option>
                  <option value="product_truth">商品事实</option>
                  <option value="export">导出</option>
                </select>
              </Field>
              <Field label="原因" hint="必填：系统要靠它学习偏好"><input type="text" value={form.reason} onChange={(e) => setForm({ ...form, reason: e.target.value })} /></Field>
            </div>
            <div className="grid c2" style={{ gap: 8 }}>
              <Field label="修改前"><textarea rows={2} value={form.before} onChange={(e) => setForm({ ...form, before: e.target.value })} /></Field>
              <Field label="修改后"><textarea rows={2} value={form.after} onChange={(e) => setForm({ ...form, after: e.target.value })} /></Field>
            </div>
            <Field label="关联作品">
              <select value={targetAssetId} onChange={(e) => setTargetAssetId(e.target.value)}>
                <option value="">仅关联当前项目</option>
                {assets.filter((asset) => asset.role === 'review_draft' || asset.role?.startsWith('export:')).map((asset) => (
                  <option key={asset.assetId} value={asset.assetId}>{asset.relPath}</option>
                ))}
              </select>
            </Field>
            <Btn onClick={addCorrection}>记录修正</Btn>
          </div>
          {corrections.length === 0 ? <Empty>还没有修正记录。</Empty> : (
            <table>
              <thead><tr><th>对象</th><th>原因</th><th>时间</th></tr></thead>
              <tbody>
                {corrections.map((c) => (
                  <tr key={c.correctionId}>
                    <td><Badge kind="plain">{c.targetKind}</Badge></td>
                    <td>{c.reason}</td>
                    <td className="mono note">{new Date(c.createdAt).toLocaleString()}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </Card>}
      </div>
    </div>
  );
}
