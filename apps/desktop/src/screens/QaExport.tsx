import { useEffect, useState } from 'react';
import { call, type QaReport, type AssetRow } from '../api.ts';
import { Badge, Btn, Card, Empty, Field, useToast } from '../ui.tsx';
import { useApp } from '../ctx.tsx';

export function QaExport() {
  const app = useApp();
  const toast = useToast();
  const [target, setTarget] = useState('');
  const [assets, setAssets] = useState<AssetRow[]>([]);
  const [report, setReport] = useState<QaReport | null>(null);
  const [busy, setBusy] = useState(false);
  const [channel, setChannel] = useState('tiktok');
  const [assetLabel, setAssetLabel] = useState('');
  const [registered, setRegistered] = useState<{ exportId: string; digest: string; absPath: string } | null>(null);

  useEffect(() => {
    let current = true;
    if (app.projectId) void call<AssetRow[]>('works:listAssets', { projectId: app.projectId })
      .then(rows => { if (current) setAssets(rows.filter(row => row.kind === 'video')); }).catch(() => undefined);
    return () => { current = false; };
  }, [app.projectId]);
  useEffect(() => {
    const assetId = app.navParams?.assetId;
    if (!assetId || !assets.some(asset => asset.assetId === assetId)) return;
    let current = true;
    void call<{ absPath: string }>('asset:abs', { assetId }).then(({absPath}) => {
      if (current) { select(absPath); setAssetLabel('已选作品'); }
    }).catch(() => undefined);
    return () => { current = false; };
  }, [app.navParams?.assetId, assets]);

  function select(path: string) {
    setTarget(path);
    setReport(null);
    setRegistered(null);
  }

  const pick = async (): Promise<void> => {
    try {
      const r = await call<{ path: string | null }>('system:pickFile', {
        filters: [{ name: '视频', extensions: ['mp4', 'mov', 'm4v'] }],
      });
      if (r.path) { select(r.path); setAssetLabel(r.path.split(/[\\/]/).at(-1) ?? '本地视频'); }
    } catch { toast('err', '暂时无法打开文件选择器，请从当前项目选择作品。'); }
  };

  const run = async (): Promise<void> => {
    if (!app.projectId) { toast('err', '先选择项目'); return; }
    if (!target) { toast('err', '先选择要检查的视频'); return; }
    setBusy(true);
    try {
      const r = await call<QaReport>('qa:run', { projectId: app.projectId, absPath: target, preset: 'MINIMAL_UGC_V1' });
      setReport(r);
      toast(r.passed ? 'ok' : 'warn', r.passed ? '媒体检查通过，仍需人工确认' : '存在未通过的检查项');
    } catch (e) {
      toast('err', e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const register = async (): Promise<void> => {
    if (!app.projectId || !report?.passed || busy) return;
    setBusy(true);
    try {
      const r = await call<{ ok: boolean; exportId: string; digest: string; absPath: string }>('export:register', {
        projectId: app.projectId, absPath: report.targetAbsPath, channel, qaId: report.qaId,
      });
      setRegistered(r);
      toast('ok', '已登记到作品库');
    } catch (e) {
      toast('err', e instanceof Error ? e.message : String(e));
    } finally { setBusy(false); }
  };

  const fails = report?.findings.filter((f) => f.severity === 'FAIL') ?? [];
  const warns = report?.findings.filter((f) => f.severity === 'WARN') ?? [];
  const passes = report?.findings.filter((f) => f.severity === 'PASS') ?? [];

  return (
    <div className="split">
      <div className="col" style={{ gap: 12 }}>
        <Card title="交付前检查">
          <div className="grid c2" style={{ gap: 10 }}>
            <Field label="视频文件">
              <div className="row">
                <span>{target ? assetLabel || '已选视频' : '未选择'}</span>
                <Btn onClick={pick} disabled={busy}>选本地视频</Btn>
              </div>
            </Field>
            {assets.length > 0 && <Field label="选已有作品或素材"><select defaultValue="" disabled={busy} onChange={async event => {
              const assetId = event.target.value;
              if (!assetId) return;
              try { select((await call<{ absPath: string }>('asset:abs', { assetId })).absPath); setAssetLabel('已选项目视频'); }
              catch { toast('err', '这份素材暂不可读取，请返回素材库核对。'); }
            }}><option value="">选择视频</option>{assets.map((asset, index) => <option key={asset.assetId} value={asset.assetId}>
              {asset.role === 'review_draft' ? '待审核草稿' : '项目视频'} {index + 1}
            </option>)}</select></Field>}
            <Field label="目标渠道">
              <select value={channel} onChange={(e) => setChannel(e.target.value)}>
                <option value="tiktok">TikTok</option>
                <option value="reels">Instagram Reels</option>
                <option value="shorts">YouTube Shorts</option>
              </select>
            </Field>
          </div>
          <div className="row" style={{ marginTop: 10 }}>
            <Btn kind="primary" onClick={run} disabled={busy || !target}>检查视频</Btn>
            <span className="note">检查媒体规格、声音、字幕、水印及可核实的商品外观。</span>
          </div>
        </Card>

        {!report ? <Empty>还没有检查结果。</Empty> : (
          <>
            <Card title="结论" right={<Badge kind={report.passed ? 'ok' : 'fail'}>{report.passed ? '媒体检查通过' : '未通过'}</Badge>}>
              <div className="row">
                <Badge kind="ok">通过 {passes.length}</Badge>
                <Badge kind="warn">待核对 {warns.length}</Badge>
                <Badge kind="fail">未通过 {fails.length}</Badge>
              </div>
              <div className="note" style={{ marginTop: 8 }}>
                {report.technical.cleanExportEligible ? '具备媒体导出条件，商业交付仍需人工确认。' : '请核对检查结果后再交付。'}
              </div>
            </Card>

            <Card title="检查明细">
              <table>
                <thead><tr><th style={{ width: 60 }}>级别</th><th style={{ width: 190 }}>项</th><th>说明</th></tr></thead>
                <tbody>
                  {report.findings.map((f, i) => (
                    <tr key={i}>
                      <td><Badge kind={f.severity === 'PASS' ? 'ok' : f.severity === 'WARN' ? 'warn' : 'fail'}>{f.severity === 'PASS' ? '通过' : f.severity === 'WARN' ? '待核对' : '未通过'}</Badge></td>
                      <td>第 {i + 1} 项</td>
                      <td>{f.message}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </Card>

            <Card title="登记导出">
              <div className="row">
                <Btn onClick={register} disabled={busy || !report.passed || !!registered}>登记到作品库</Btn>
                {registered && <Btn onClick={() => app.goto('works')}>打开作品库</Btn>}
              </div>
              <div className="note" style={{ marginTop: 8 }}>
                登记后可以从作品库打开，存在未通过的项目时请先修正。
              </div>
            </Card>
          </>
        )}
      </div>

      <div className="col" style={{ gap: 12 }}>
        <Card title="水印规则">
          <div className="note" style={{ lineHeight: 1.8 }}>
            服务要求保留的水印须保持完整。需要无水印成片时，请使用服务提供的授权导出选项。
            平台要求的 AI 内容披露不等于需要在 MP4 内伪造或擦除标识。
          </div>
        </Card>
      </div>
    </div>
  );
}
