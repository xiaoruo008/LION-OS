/**
 * PHASE6 帧级圈画反馈组件。
 *
 * 唯一写入：frameFeedback:record → frame-feedback-service → human_decision（唯一 Authority）。
 * 圈画坐标归一化 0..1（annotation-geometry.ts 纯函数），跨视频分辨率可复用。
 * 没有圈画时也能提交纯文字/正负向反馈；AI 不自动批准，提交者必须填 actorId（默认本地操作员）。
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { call } from '../api.ts';
import { useApp } from '../ctx.tsx';
import { Badge, Btn, useToast } from '../ui.tsx';
import {
  toNormalized, normalizedRect, isDegenerate, secondsToFrame,
  type Pt, type Rect,
} from '../annotation-geometry.ts';

interface NormalizedAnnotation {
  readonly kind: 'RECT';
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
  readonly color: string;
}

const ISSUE_TYPES = [
  'PRODUCT_COLOR_DEVIATION', 'SHAPE_PROPORTION', 'MATERIAL_MISMATCH', 'FAKE_FEATURE',
  'BAD_HOOK', 'BAD_PACE', 'SUBTITLE_ERROR', 'GOOD_HOOK', 'GOOD_SHOT', 'OTHER',
] as const;

export function FrameAnnotator(props: {
  readonly projectId: string;
  readonly assetId: string;
  readonly previewUrl: string;
  readonly isVideo: boolean;
}) {
  const app = useApp();
  const toast = useToast();
  const wrapRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const dragRef = useRef<Pt | null>(null);

  const [annotations, setAnnotations] = useState<readonly NormalizedAnnotation[]>([]);
  const [issueType, setIssueType] = useState<string>(ISSUE_TYPES[0]);
  const [rationale, setRationale] = useState('');
  const [desiredChange, setDesiredChange] = useState('');
  const [decision, setDecision] = useState<'ACCEPT' | 'REJECT' | 'REVISE'>('REVISE');
  const [startSec, setStartSec] = useState(0);
  const [endSec, setEndSec] = useState(0);
  const [fps, setFps] = useState(30);
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState<string | null>(null);

  const tenantId = app.customerId ?? '';

  // 每次标注或窗口变化重绘（归一化坐标映射到当前 canvas 尺寸）
  const redraw = useCallback(() => {
    const canvas = canvasRef.current;
    const wrap = wrapRef.current;
    if (!canvas || !wrap) return;
    const w = wrap.clientWidth;
    const h = wrap.clientHeight;
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.clearRect(0, 0, w, h);
    ctx.lineWidth = 2;
    ctx.strokeStyle = '#ff4d4f';
    ctx.fillStyle = 'rgba(255,77,79,0.08)';
    for (const a of annotations) {
      ctx.strokeStyle = a.color;
      ctx.fillStyle = a.color + '14';
      ctx.strokeRect(a.x * w, a.y * h, a.w * w, a.h * h);
      ctx.fillRect(a.x * w, a.y * h, a.w * w, a.h * h);
    }
  }, [annotations]);

  useEffect(() => { redraw(); }, [redraw]);

  const onPointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const wrap = wrapRef.current;
    if (!wrap) return;
    const rect = wrap.getBoundingClientRect();
    dragRef.current = toNormalized({ x: e.clientX - rect.left, y: e.clientY - rect.top }, rect.width, rect.height);
    e.currentTarget.setPointerCapture(e.pointerId);
  };

  const onPointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!dragRef.current) return;
    const wrap = wrapRef.current;
    if (!wrap) return;
    const rect = wrap.getBoundingClientRect();
    const cur = toNormalized({ x: e.clientX - rect.left, y: e.clientY - rect.top }, rect.width, rect.height);
    const r = normalizedRect(dragRef.current, cur);
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    redraw(); // 先恢复已保存标注
    if (!isDegenerate(r)) {
      ctx.strokeStyle = '#ff4d4f';
      ctx.setLineDash([4, 3]);
      ctx.strokeRect(r.x * rect.width, r.y * rect.height, r.w * rect.width, r.h * rect.height);
      ctx.setLineDash([]);
    }
  };

  const onPointerUp = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const start = dragRef.current;
    dragRef.current = null;
    if (!start || !wrapRef.current) return;
    const rect = wrapRef.current.getBoundingClientRect();
    const end = toNormalized({ x: e.clientX - rect.left, y: e.clientY - rect.top }, rect.width, rect.height);
    const r: Rect = normalizedRect(start, end);
    if (isDegenerate(r)) return; // 误点不生成标注
    setAnnotations((prev) => [...prev, { kind: 'RECT', x: r.x, y: r.y, w: r.w, h: r.h, color: '#ff4d4f' }]);
  };

  const captureFrame = (): number => {
    const v = videoRef.current;
    return v ? secondsToFrame(v.currentTime, fps) : 0;
  };

  const submit = async () => {
    if (!tenantId) { toast('err', '未选择客户，无法写入该客户的反馈'); return; }
    if (!rationale.trim()) { toast('err', '请填写反馈理由'); return; }
    const sf = secondsToFrame(startSec, fps);
    const ef = secondsToFrame(endSec, fps);
    if (ef < sf) { toast('err', '结束时间不能早于开始时间'); return; }
    setBusy(true);
    try {
      const r = await call<{ ok: boolean; decisionId: string; error: string | null }>('frameFeedback:record', {
        tenantId, projectId: props.projectId, stage: 'REVIEW', subject: props.assetId,
        decision, rationale, actorId: 'CEO-local',
        videoId: props.assetId, versionId: 'current',
        startFrame: sf, endFrame: ef, fps,
        annotations, issueType, desiredChange,
        beforeAsset: props.assetId, afterAsset: null,
        accepted: decision === 'ACCEPT', outcome: null,
      });
      if (!r.ok) { toast('err', r.error ?? '提交失败'); return; }
      setSaved(r.decisionId);
      toast('ok', `反馈已写入 human_decision：${r.decisionId.slice(0, 12)}`);
    } catch (e) {
      toast('err', e instanceof Error ? e.message : String(e));
    } finally { setBusy(false); }
  };

  const currentFrame = captureFrame();

  return (
    <div className="frame-annotator">
      <div className="muted" style={{ marginBottom: 6 }}>
        在画面上拖拽画框标注问题区域；坐标按归一化保存，视频缩放后仍对齐。反馈写入 human_decision（唯一人工决策 Authority）。
      </div>
      <div ref={wrapRef} className="fa-stage">
        {props.isVideo ? (
          <video ref={videoRef} src={props.previewUrl} controls preload="metadata" style={{ width: '100%', display: 'block' }} />
        ) : (
          <img src={props.previewUrl} alt="反馈画面" style={{ width: '100%', display: 'block' }} />
        )}
        <canvas
          ref={canvasRef}
          className="fa-canvas"
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerUp}
        />
      </div>
      <div className="fa-toolbar">
        <span>标注 {annotations.length} 个</span>
        <span className="mono">当前帧 {currentFrame}</span>
        <Btn sm onClick={() => setAnnotations([])} disabled={annotations.length === 0}>清空标注</Btn>
        {props.isVideo && (
          <Btn sm onClick={() => { setStartSec(videoRef.current?.currentTime ?? 0); }}>设起点</Btn>
        )}
        {props.isVideo && (
          <Btn sm onClick={() => { setEndSec(videoRef.current?.currentTime ?? 0); }}>设终点</Btn>
        )}
      </div>
      <div className="fa-form">
        <label>问题类型
          <select value={issueType} onChange={(e) => setIssueType(e.target.value)}>
            {ISSUE_TYPES.map((t) => <option key={t} value={t}>{t}</option>)}
          </select>
        </label>
        <label>fps
          <input type="number" min={1} max={120} value={fps} onChange={(e) => setFps(Number(e.target.value) || 30)} />
        </label>
        <label>起(秒)<input type="number" min={0} step={0.1} value={startSec} onChange={(e) => setStartSec(Number(e.target.value) || 0)} /></label>
        <label>止(秒)<input type="number" min={0} step={0.1} value={endSec} onChange={(e) => setEndSec(Number(e.target.value) || 0)} /></label>
      </div>
      <div className="fa-form">
        <label>反馈理由<textarea value={rationale} onChange={(e) => setRationale(e.target.value)} rows={2} placeholder="例：圈选处产品颜色与商品事实不符" /></label>
        <label>期望修改<textarea value={desiredChange} onChange={(e) => setDesiredChange(e.target.value)} rows={2} placeholder="例：改成实拍色，不要增加不存在的配件" /></label>
      </div>
      <div className="fa-toolbar">
        <span>结论</span>
        {(['REVISE', 'REJECT', 'ACCEPT'] as const).map((d) => (
          <Btn key={d} sm kind={d === 'REVISE' ? 'primary' : d === 'REJECT' ? 'danger' : 'ghost'} onClick={() => setDecision(d)}>
            {d === 'REVISE' ? '要求修改' : d === 'REJECT' ? '驳回' : '认可'}
          </Btn>
        ))}
        <Badge kind="info">{decision}</Badge>
        <Btn sm kind="primary" disabled={busy || !rationale.trim()} onClick={() => void submit()}>{busy ? '提交中…' : '提交反馈'}</Btn>
        {saved && <span className="muted">已存 {saved.slice(0, 12)}</span>}
      </div>
    </div>
  );
}
