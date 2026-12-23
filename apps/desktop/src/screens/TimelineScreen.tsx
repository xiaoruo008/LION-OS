import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  call, fmtMs, type AssetRow, type RenderResult, type SubtitleCue, type SubtitleStyle, type TimelineDoc,
} from '../api.ts';
import { Badge, Btn, Card, Empty, Field, useToast } from '../ui.tsx';
import { useApp } from '../ctx.tsx';
import type { IpcMap } from '../../../../packages/core/src/ipc/contract.ts';

interface DraftClip {
  clipId: string;
  assetId: string;
  trackKind: 'video' | 'audio' | 'image' | 'text';
  durationMs: number;
  inMs: number;
}

const DEFAULT_STYLE: SubtitleStyle = {
  fontName: 'Microsoft YaHei',
  fontSize: 46,
  primaryColour: '#FFFFFF',
  outlineColour: '#000000',
  backColour: '#00000000',
  outline: 2,
  shadow: 1,
  marginV: 220,
  alignment: 2,
};

function toFileUrl(p: string): string {
  return `file:///${p.replace(/\\/g, '/')}`;
}

export function TimelineScreen() {
  const app = useApp();
  const toast = useToast();
  const [assets, setAssets] = useState<AssetRow[]>([]);
  const [clips, setClips] = useState<DraftClip[]>([]);
  const [cues, setCues] = useState<SubtitleCue[]>([]);
  const [style, setStyle] = useState<SubtitleStyle>(DEFAULT_STYLE);
  const [burn, setBurn] = useState(true);
  const [result, setResult] = useState<RenderResult | null>(null);
  const [busy, setBusy] = useState(false);
  const [detail, setDetail] = useState('');
  const [version, setVersion] = useState<number | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [existingPreview, setExistingPreview] = useState('');
  const [otioPath, setOtioPath] = useState<string | null>(null);
  const previewRef = useRef<HTMLVideoElement | null>(null);

  const load = useCallback(async () => {
    if (!app.projectId) return;
    try {
      const [a, tl] = await Promise.all([
        call<AssetRow[]>('works:listAssets', { projectId: app.projectId }),
        call<TimelineDoc | null>('timeline:latest', { projectId: app.projectId, ...(app.navParams?.assetId ? { assetId:app.navParams.assetId } : {}) }),
      ]);
      setAssets(a.filter((x) => x.kind === 'video' || x.kind === 'image' || x.kind === 'audio'));
      if (tl) {
        setClips(tl.clips.map((c) => ({ clipId: c.clipId, assetId: c.assetId, trackKind: c.trackKind, durationMs: c.durationMs, inMs: c.inMs })));
        setVersion(tl.versionNo);
      }
    } catch (e) {
      toast('err', e instanceof Error ? e.message : String(e));
    }
  }, [app.projectId, app.navParams?.assetId]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => { void load(); }, [load]);
  useEffect(() => { setOtioPath(null); }, [app.projectId, app.navParams?.assetId]);
  useEffect(() => {
    const assetId = app.navParams?.assetId;
    if (!assetId) return;
    let active = true;
    void call<{absPath:string}>('asset:abs',{assetId}).then(row => { if (active) setExistingPreview(row.absPath); }).catch(() => undefined);
    return () => { active = false; };
  }, [app.navParams?.assetId]);

  const assetById = useMemo(() => new Map(assets.map((a) => [a.assetId, a])), [assets]);

  const addClip = (a: AssetRow): void => {
    const kind: DraftClip['trackKind'] =
      a.kind === 'audio' ? 'audio' : a.kind === 'image' ? 'image' : 'video';
    const dur = a.durationMs ?? (kind === 'image' ? 2500 : 3000);
    setClips((c) => [...c, { clipId: `c${Date.now()}${c.length}`, assetId: a.assetId, trackKind: kind, durationMs: dur, inMs: 0 }]);
  };

  const totalMs = clips.filter((c) => c.trackKind !== 'audio').reduce((s, c) => s + c.durationMs, 0);
  const videoClips = clips.filter((c) => c.trackKind !== 'audio');

  const move = (id: string, dir: -1 | 1): void => {
    setClips((c) => {
      const i = c.findIndex((x) => x.clipId === id);
      const j = i + dir;
      if (i < 0 || j < 0 || j >= c.length) return c;
      const next = [...c];
      [next[i], next[j]] = [next[j]!, next[i]!];
      return next;
    });
  };

  const patch = (id: string, k: 'durationMs' | 'inMs', v: number): void => {
    setClips((c) => c.map((x) => (x.clipId === id ? { ...x, [k]: Math.max(0, v) } : x)));
  };

  const positionedClips = () => {
    let cursor = 0;
    return clips.map(clip => {
      const startMs = clip.trackKind === 'audio' ? 0 : cursor;
      if (clip.trackKind !== 'audio') cursor += clip.durationMs;
      return { ...clip,startMs };
    });
  };

  const saveTimeline = async (exportOtio = false): Promise<void> => {
    if (!app.projectId) return;
    if (clips.length === 0) { toast('err', '时间线为空'); return; }
    const projectId = app.projectId;
    setBusy(true);
    setOtioPath(null);
    try {
      const doc = await call<TimelineDoc>('timeline:save', {
        projectId,
        doc: { projectId, width: 1080, height: 1920, fps: 30, durationMs: totalMs, clips:positionedClips() },
      });
      setVersion(doc.versionNo);
      if (exportOtio) {
        const result = await call<IpcMap['creative:exportOtio']['res']>('creative:exportOtio', {
          projectId, timelineId:doc.timelineId, writeToDisk:true,
        });
        if (!result.ok || !result.savedPath) throw new Error(result.problems.join('；') || 'OTIO 导出失败。');
        setOtioPath(result.savedPath);
        toast('ok', `已导出时间线 v${doc.versionNo}`);
      } else {
        toast('ok', `时间线已保存 v${doc.versionNo}`);
      }
    } catch (e) {
      toast('err', e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const render = async (): Promise<void> => {
    if (clips.length === 0) { toast('err', '时间线为空'); return; }
    setBusy(true);
    setDetail('正在制作预览…');
    try {
      const r = await call<RenderResult>('timeline:render', {
        projectId: app.projectId,
        timelineId: null,
        clips: positionedClips(),
        width: 1080,
        height: 1920,
        fps: 30,
        cues,
        style,
        burnSubtitles: burn,
      });
      setResult(r);
      setDetail(r.ok ? '编辑预览已就绪，请核对画面及声音。' : '预览制作失败，请核对素材和片段时长。');
      toast(r.ok ? 'ok' : 'err', r.ok ? '渲染完成' : '渲染失败');
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      setDetail(app.advanced ? msg : '暂时无法制作预览，请检查素材。');
      toast('err', '暂时无法制作预览');
    } finally {
      setBusy(false);
    }
  };

  const addCue = (): void => {
    const last = cues[cues.length - 1];
    const start = last ? last.endMs + 120 : 0;
    setCues((c) => [...c, { index: c.length + 1, startMs: start, endMs: start + 2200, text: '' }]);
  };

  const cueAsSubtitleText = cues.map((c) => `[${fmtMs(c.startMs)}] ${c.text || '(空)'}`);

  return (
    <div className="loop05-video-editor">
      <div className="loop05-editor-preview"><Card title="作品预览">
        {result?.ok && result.absPath || existingPreview ? <video ref={previewRef} controls src={toFileUrl((result?.ok && result.absPath) || existingPreview)} /> : <Empty>选择作品或制作编辑预览后，会在这里显示。</Empty>}
        {result?.ok && <p className="note">当前为编辑预览。交付需在作品中重新审核。</p>}
      </Card></div>
      <div className="loop05-editor-timeline">
        <Card
          title="时间线"
          right={<div className="row">{version !== null && <Badge kind="plain">v{version}</Badge>}<Badge kind="plain">{fmtMs(totalMs)} / 1080×1920 / 30fps</Badge></div>}
        >
          <div className="tl-ruler"><span>0:00</span><span>{fmtMs(totalMs)}</span></div>
          {videoClips.length === 0 ? (
            <Empty>时间线为空。从素材面板添加片段。</Empty>
          ) : (
            <div style={{ position: 'relative', height: 56, background: 'var(--bg-elev2)', border: '1px solid var(--line-soft)', borderRadius: 6, overflow: 'hidden' }}>
              {(() => {
                let acc = 0;
                return videoClips.map((c) => {
                  const left = (acc / Math.max(1, totalMs)) * 100;
                  const width = (c.durationMs / Math.max(1, totalMs)) * 100;
                  acc += c.durationMs;
                  const a = assetById.get(c.assetId);
                  return (
                    <div
                      key={c.clipId}
                      className={`tl-clip ${c.trackKind === 'text' ? 'text' : ''} ${selected === c.clipId ? 'sel' : ''}`}
                      style={{ left: `${left}%`, width: `${Math.max(1.5, width)}%` }}
                      onClick={() => setSelected(c.clipId)}
                      title={`${a?.kind === 'audio' ? '音频' : '画面片段'} · ${fmtMs(c.durationMs)}`}
                    >
                      {Math.round(c.durationMs / 100) / 10}s
                    </div>
                  );
                });
              })()}
            </div>
          )}

          <table style={{ marginTop: 10 }}>
            <thead><tr><th>#</th><th>素材</th><th>类型</th><th className="num-col">入点</th><th className="num-col">时长</th><th></th></tr></thead>
            <tbody>
              {clips.map((c, i) => (
                <tr key={c.clipId} style={selected === c.clipId ? { background: 'rgba(76,154,255,0.08)' } : undefined}>
                  <td className="mono">{i + 1}</td>
                  <td>{app.advanced ? assetById.get(c.assetId)?.relPath : `片段 ${i+1}`}</td>
                  <td><Badge kind="plain">{c.trackKind === 'audio' ? '音频' : c.trackKind === 'image' ? '图片' : '画面'}</Badge></td>
                  <td className="num-col">
                    <input type="number" value={c.inMs} min={0} step={100} style={{ width: 86 }}
                      onChange={(e) => patch(c.clipId, 'inMs', Number(e.target.value))} />
                  </td>
                  <td className="num-col">
                    <input type="number" value={c.durationMs} min={200} step={100} style={{ width: 86 }}
                      onChange={(e) => patch(c.clipId, 'durationMs', Number(e.target.value))} />
                  </td>
                  <td>
                    <div className="row" style={{ gap: 4 }}>
                      <Btn sm onClick={() => move(c.clipId, -1)} disabled={i === 0}>↑</Btn>
                      <Btn sm onClick={() => move(c.clipId, 1)} disabled={i === clips.length - 1}>↓</Btn>
                      <Btn sm onClick={() => setClips((x) => [...x, { ...c, clipId: `c${Date.now()}d` }])}>复制</Btn>
                      <Btn sm kind="danger" onClick={() => setClips((x) => x.filter((y) => y.clipId !== c.clipId))}>删</Btn>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>

          <div className="row" style={{ marginTop: 10 }}>
            <Btn onClick={() => void saveTimeline()} disabled={busy || clips.length === 0}>保存时间线</Btn>
            <Btn onClick={() => void saveTimeline(true)} disabled={busy || clips.length === 0}>保存并导出 OTIO</Btn>
            <Btn kind="primary" onClick={render} disabled={busy || clips.length === 0}>制作编辑预览</Btn>
            {detail && <span className="note" style={{ maxWidth: 420 }}>{busy && <span className="spin" style={{ marginRight: 6 }} />}{detail}</span>}
          </div>
          {otioPath && <p className="note" role="status">OTIO 已保存到 {otioPath}</p>}
        </Card>

        <Card title="字幕轨" right={<Btn sm onClick={addCue}>添加字幕</Btn>}>
          {cues.length === 0 ? <Empty>还没有字幕。</Empty> : (
            <table>
              <thead><tr><th>#</th><th className="num-col">开始 ms</th><th className="num-col">结束 ms</th><th>文本</th><th></th></tr></thead>
              <tbody>
                {cues.map((c, i) => (
                  <tr key={i}>
                    <td className="mono">{i + 1}</td>
                    <td className="num-col"><input type="number" value={c.startMs} step={100} style={{ width: 90 }}
                      onChange={(e) => setCues((x) => x.map((y, j) => (j === i ? { ...y, startMs: Number(e.target.value) } : y)))} /></td>
                    <td className="num-col"><input type="number" value={c.endMs} step={100} style={{ width: 90 }}
                      onChange={(e) => setCues((x) => x.map((y, j) => (j === i ? { ...y, endMs: Number(e.target.value) } : y)))} /></td>
                    <td><input type="text" value={c.text} placeholder="最多两行，别写长句"
                      onChange={(e) => setCues((x) => x.map((y, j) => (j === i ? { ...y, text: e.target.value } : y)))} /></td>
                    <td><Btn sm kind="danger" onClick={() => setCues((x) => x.filter((_, j) => j !== i).map((y, j) => ({ ...y, index: j + 1 })))}>删</Btn></td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          {cueAsSubtitleText.length > 0 && <div className="note" style={{ marginTop: 6 }}>预览：{cueAsSubtitleText.join(' · ')}</div>}
        </Card>

        {app.advanced && result && (
          <Card title="渲染结果" right={<Badge kind={result.ok ? 'ok' : 'fail'}>{result.ok ? 'OK' : 'FAILED'}</Badge>}>
            {result.ok && result.absPath ? (
              <div className="col">
                <video ref={previewRef} controls src={toFileUrl(result.absPath)} style={{ width: '100%', maxHeight: 420, background: '#000', borderRadius: 6 }} />
                <div className="mono note" style={{ wordBreak: 'break-all' }}>{result.absPath}</div>
                <div className="row">
                  <Badge kind="plain">{fmtMs(result.durationMs)}</Badge>
                  <Badge kind="plain">{Math.round((result.bytes ?? 0) / 1024)} KB</Badge>
                  <Badge kind="plain">sha256 {result.digest?.slice(0, 12)}…</Badge>
                  <Btn sm onClick={() => call('system:openPath', { target: result.absPath })}>在系统中打开</Btn>
                </div>
              </div>
            ) : (
              <pre className="log">{result.stderrTail || '渲染失败，无 stderr'}</pre>
            )}
          </Card>
        )}
      </div>

      <div className="loop05-editor-assets">
        <Card title="素材">
          {assets.length === 0 ? <Empty>Works 里还没有视频/图片/音频。先到参考分析或创作者工作室导入。</Empty> : (
            <table>
              <thead><tr><th>素材</th><th className="num-col">时长</th><th></th></tr></thead>
              <tbody>
                {assets.map((a) => (
                  <tr key={a.assetId}>
                    <td>{app.advanced ? a.relPath : `${a.kind === 'audio' ? '音频' : a.kind === 'image' ? '图片' : '视频'} ${assets.indexOf(a)+1}`}</td>
                    <td className="num-col mono">{fmtMs(a.durationMs)}</td>
                    <td><Btn sm onClick={() => addClip(a)}>加入</Btn></td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </Card>

      </div>
      <div className="loop05-editor-properties"><Card title="字幕样式">
          <div className="col">
            <div className="grid c2" style={{ gap: 8 }}>
              <Field label="字号"><input type="number" value={style.fontSize} min={28} max={96} onChange={(e) => setStyle({ ...style, fontSize: Number(e.target.value) })} /></Field>
              <Field label="底部边距"><input type="number" value={style.marginV} min={0} max={800} onChange={(e) => setStyle({ ...style, marginV: Number(e.target.value) })} /></Field>
              <Field label="字体"><input type="text" value={style.fontName} onChange={(e) => setStyle({ ...style, fontName: e.target.value })} /></Field>
              <Field label="描边"><input type="number" value={style.outline} min={0} max={6} onChange={(e) => setStyle({ ...style, outline: Number(e.target.value) })} /></Field>
            </div>
            <label className="row" style={{ gap: 8 }}>
              <input type="checkbox" checked={burn} onChange={(e) => setBurn(e.target.checked)} style={{ width: 'auto' }} />
              <span>把字幕烧进画面</span>
            </label>
            <div className="note">1080×1920 推荐字号 42–56px；边距低于 120px 会进入平台 UI 遮挡区，QA 会告警。</div>
          </div>
        </Card>
      </div>
    </div>
  );
}
