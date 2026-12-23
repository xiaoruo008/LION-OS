import { useCallback, useEffect, useState } from 'react';
import { call, fmtMs, type AnalysisRow, type AssetRow, type ReferenceRow } from '../api.ts';
import { Badge, Btn, Card, Empty, Field, useToast } from '../ui.tsx';
import { useApp } from '../ctx.tsx';

export function Analyzer() {
  const app = useApp();
  const toast = useToast();
  const [refs, setRefs] = useState<ReferenceRow[]>([]);
  const [assets, setAssets] = useState<AssetRow[]>([]);
  const [refId, setRefId] = useState<string>('');
  const [assetId, setAssetId] = useState<string>('');
  const [analysis, setAnalysis] = useState<AnalysisRow | null>(null);
  const [detail, setDetail] = useState<string>('');
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    if (!app.projectId) return;
    try {
      const [r, a] = await Promise.all([
        call<ReferenceRow[]>('competitor:listRefs', { projectId: app.projectId }),
        call<AssetRow[]>('works:listAssets', { projectId: app.projectId }),
      ]);
      setRefs(r);
      setAssets(a.filter((x) => /\.(mp4|mov|mkv|webm|m4v)$/i.test(x.relPath)));
      setRefId((current) => r.some((ref) => ref.refId === current) ? current : r[0]?.refId ?? '');
    } catch (e) {
      toast('err', e instanceof Error ? e.message : String(e));
    }
  }, [app.projectId, toast]);

  useEffect(() => { void load(); }, [load]);

  useEffect(() => {
    if (!refId) { setAnalysis(null); return; }
    void call<AnalysisRow | null>('analysis:get', { refId }).then(setAnalysis).catch(() => undefined);
  }, [refId]);

  const importVideo = async (): Promise<void> => {
    if (!app.projectId) { toast('err', '先选择项目'); return; }
    try {
      const picked = await call<{ path: string | null }>('system:pickFile', {
        filters: [{ name: '视频', extensions: ['mp4', 'mov', 'mkv', 'webm', 'm4v'] }],
      });
      if (!picked.path) return;
      const asset = await call<AssetRow>('works:importAsset', {
        projectId: app.projectId, sourcePath: picked.path, kind: 'video', role: 'reference',
      });
      const ref = await call<ReferenceRow>('competitor:registerLocal', { projectId: app.projectId, assetId: asset.assetId });
      toast('ok', `已导入 ${asset.relPath}（${Math.round(asset.bytes / 1024)} KB）`);
      await load();
      setRefId(ref.refId);
      setAssetId(asset.assetId);
    } catch (e) {
      toast('err', e instanceof Error ? e.message : String(e));
    }
  };

  const run = async (): Promise<void> => {
    if (!refId) { toast('err', '先选择一个参考视频'); return; }
    setBusy(true);
    setDetail('正在跑真实链路：ffprobe → 场景检测 → 抽帧 → OCR → 分段 ASR → VLM → LLM…');
    try {
      // 不传 localAbsPath：让后端用 ref.localAssetId 解析真实媒体路径。
      // 之前恒传 null 且导入素材未 attach，导致"选了文件仍提示无本地视频"。
      const r = await call<{ ok: boolean; detail: string; analysis: AnalysisRow | null }>('analysis:run', {
        refId,
      });
      setDetail(r.detail);
      if (r.analysis) setAnalysis(r.analysis);
      toast(r.ok ? 'ok' : 'warn', r.detail);
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      setDetail(msg);
      toast('err', msg);
    } finally {
      setBusy(false);
    }
  };

  const totalMs = analysis?.durationMs ?? 0;
  const degraded = (analysis?.summary?.degraded ?? null) as Record<string, unknown> | null;

  return (
    <div className="col" style={{ gap: 12 }}>
      <Card title="参考视频分析">
        <div className="grid c3" style={{ gap: 10 }}>
          <Field label="参考视频">
            <select value={refId} onChange={(e) => setRefId(e.target.value)}>
              <option value="">— 选择 —</option>
              {refs.map((r) => (
                <option key={r.refId} value={r.refId}>{r.platform} · {(r.title ?? r.sourceUrl).slice(0, 40)}</option>
              ))}
            </select>
          </Field>
          <Field label="本地视频文件" hint="分析只对本地文件执行，在线链接需先导入文件">
            <select value={assetId} onChange={(e) => setAssetId(e.target.value)}>
              <option value="">— 自动匹配 —</option>
              {assets.map((a) => (
                <option key={a.assetId} value={a.assetId}>{a.relPath} ({fmtMs(a.durationMs)})</option>
              ))}
            </select>
          </Field>
          <div className="col" style={{ justifyContent: 'flex-end', gap: 6 }}>
            <Btn onClick={importVideo}>导入视频文件</Btn>
            <Btn kind="primary" onClick={run} disabled={busy || !refId}>运行分析</Btn>
          </div>
        </div>
        {detail && <div className={busy ? 'note' : 'note'} style={{ marginTop: 8 }}>{busy && <span className="spin" style={{ marginRight: 6 }} />}{detail}</div>}
        <div className="row" style={{ marginTop: 6 }}>
          <Btn sm onClick={async () => {
            if (!app.projectId || !assetId) { toast('err', '请选择本地文件'); return; }
            try {
              const ref = await call<ReferenceRow>('competitor:registerLocal', { projectId: app.projectId, assetId });
              await load();
              setRefId(ref.refId);
              toast('ok', '已登记为本地风格参考');
            } catch (e) { toast('err', e instanceof Error ? e.message : String(e)); }
          }}>登记所选文件为风格参考</Btn>
          <span className="note">关联后，AI/视频工作室可直接用这份素材。</span>
        </div>
      </Card>

      {!analysis ? (
        <Empty>还没有分析结果。选一个参考视频 + 本地文件后运行分析。</Empty>
      ) : (
        <>
          <div className="grid c4">
            <Card title="Hook"><div style={{ fontSize: 13, fontWeight: 600 }}>{analysis.hookText ?? 'UNAVAILABLE'}</div></Card>
            <Card title="时长 / 镜头"><div className="mono" style={{ fontSize: 16 }}>{fmtMs(analysis.durationMs)} · {analysis.shotCount} 镜</div></Card>
            <Card title="模型链"><div className="mono" style={{ fontSize: 10, wordBreak: 'break-all' }}>{analysis.modelId}</div></Card>
            <Card title="降级状态">
              {degraded ? (
                <div className="note mono" style={{ fontSize: 10 }}>
                  llm={String(degraded.llmStructured)} · vlmFrames={String(degraded.vlmFrames)} · ocrFrames={String(degraded.ocrFrames)} · asrSegs={String(degraded.asrSegments)}
                </div>
              ) : <Badge kind="plain">未知</Badge>}
            </Card>
          </div>

          <Card title="镜头时间轴">
            <div className="tl-ruler"><span>0:00</span><span>{fmtMs(totalMs)}</span></div>
            <div style={{ position: 'relative', height: 54, background: '#0a0e14', border: '1px solid var(--line-soft)', borderRadius: 6, overflow: 'hidden' }}>
              {analysis.shots.map((s) => (
                <div
                  key={s.shotId}
                  className="tl-clip"
                  style={{
                    left: `${(s.startMs / Math.max(1, totalMs)) * 100}%`,
                    width: `${Math.max(1.2, ((s.endMs - s.startMs) / Math.max(1, totalMs)) * 100)}%`,
                  }}
                  title={`${s.idx}. ${s.visualDesc ?? ''}`}
                >
                  {s.idx}
                </div>
              ))}
            </div>
            <div className="note" style={{ marginTop: 6 }}>镜头边界来自 ffmpeg 场景分数检测（阈值 0.28），不是人工标注。</div>
          </Card>

          <Card title="逐镜头结构">
            <table>
              <thead>
                <tr>
                  <th>#</th><th>时间</th><th>画面</th><th>屏幕文字</th><th>对白</th><th>角色</th>
                </tr>
              </thead>
              <tbody>
                {analysis.shots.map((s) => (
                  <tr key={s.shotId}>
                    <td className="mono">{s.idx}</td>
                    <td className="mono" style={{ whiteSpace: 'nowrap' }}>{fmtMs(s.startMs)}–{fmtMs(s.endMs)}</td>
                    <td>{s.visualDesc ?? <span className="note">UNAVAILABLE</span>}</td>
                    <td>{s.onScreenText ?? <span className="note">—</span>}</td>
                    <td>{s.spokenDialogue ?? <span className="note">—</span>}</td>
                    <td>{s.hookRole ? <Badge kind="plain">{s.hookRole}</Badge> : <span className="note">—</span>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <div className="note" style={{ marginTop: 8 }}>
              模型给出的画面描述不是人类审批结论。未识别字段留空，不推测填充。
            </div>
          </Card>
        </>
      )}
    </div>
  );
}
