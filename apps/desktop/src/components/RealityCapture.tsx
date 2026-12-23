/**
 * LOOP30 —— 商品真实世界档案入口（普通人 UI）。
 * 原始表达 → 系统理解 → 人工确认，全部走正式 Authority（reality:* IPC）。
 * 不填技术字段：Scope/状态/版本只在高级诊断中显示。
 */
import { useCallback, useEffect, useState } from 'react';
import { call } from '../api.ts';
import { useApp } from '../ctx.tsx';
import { Badge, Btn, Card, Field, useToast } from '../ui.tsx';
import type {
  CaptureExpressionResult, ConfirmKnowledgeResult, RealityKnowledge,
} from '../../../../packages/core/src/loop30/contracts.ts';

const STATUS_LABEL: Record<string, string> = {
  INFERRED: '系统初判（待核对）',
  PENDING_VERIFICATION: '待你确认',
  VERIFIED: '已确认',
  SUPERSEDED: '已被新判断取代',
  ARCHIVED: '已归档',
};

export function RealityCapture() {
  const app = useApp();
  const toast = useToast();
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [captured, setCaptured] = useState<CaptureExpressionResult | null>(null);
  const [knowledge, setKnowledge] = useState<readonly RealityKnowledge[]>([]);

  const load = useCallback(async () => {
    if (!app.projectId) return;
    try {
      const list = await call<RealityKnowledge[]>('reality:knowledge', { projectId: app.projectId });
      setKnowledge(list);
    } catch { /* 服务不可用时保持空，不伪造 */ }
  }, [app.projectId]);

  useEffect(() => { void load(); }, [load]);

  const capture = useCallback(async () => {
    const q = text.trim();
    if (!q || busy || !app.projectId) return;
    setBusy(true);
    try {
      const res = await call<CaptureExpressionResult>('reality:capture', {
        projectId: app.projectId,
        text: q,
        source: '商品页·我的真实世界认知',
        productId: null,
        actorId: 'CEO-local',
      });
      setCaptured(res);
      if (!res.ok) toast('err', res.error ?? '记录失败');
      else { toast('ok', '已记录，请核对系统理解'); void load(); }
    } catch (e) {
      toast('err', e instanceof Error ? e.message : String(e));
    } finally { setBusy(false); }
  }, [text, busy, app.projectId, toast, load]);

  const confirm = useCallback(async (decision: 'VERIFY' | 'REJECT' | 'NOT_THIS') => {
    if (!captured?.correctionId || !app.projectId) return;
    setBusy(true);
    try {
      const res = await call<ConfirmKnowledgeResult>('reality:confirm', {
        correctionId: captured.correctionId,
        projectId: app.projectId,
        decision,
        actorId: 'CEO-local',
      });
      toast(res.ok ? 'ok' : 'err', res.ok ? '已写入真实档案' : (res.error ?? '确认失败'));
      if (res.ok) { setCaptured(null); setText(''); void load(); }
    } catch (e) {
      toast('err', e instanceof Error ? e.message : String(e));
    } finally { setBusy(false); }
  }, [captured, app.projectId, toast, load]);

  const confirmed = knowledge.filter((k) => k.status === 'VERIFIED');

  return (
    <Card title="我的真实世界认知" right={<Badge kind="info">LOOP30</Badge>}>
      <div className="note" style={{ marginBottom: 10, lineHeight: 1.7 }}>
        直接用平常的话告诉我商品的真实细节，例如「座垫有纹路，别被改成纯黑」。
        原话会原样保存，系统只做初步理解，最终由你确认。
      </div>
      <Field label="说说真实情况">
        <textarea
          value={text}
          onChange={(e) => setText(e.target.value)}
          placeholder="例如：这个车架的三角空洞是真的，AI 不要把它填平。"
          rows={3}
          style={{ width: '100%' }}
        />
      </Field>
      <div className="row" style={{ marginTop: 8, gap: 8 }}>
        <Btn kind="primary" disabled={busy || !text.trim()} onClick={() => void capture()}>
          {busy ? '处理中…' : '记录真实观察'}
        </Btn>
      </div>

      {captured?.understanding && (
        <div style={{ marginTop: 12, padding: 10, border: '1px solid #2b4a6b', borderRadius: 8 }}>
          <div><b>系统理解</b> <Badge kind="warn">{STATUS_LABEL[captured.understanding.status] ?? captured.understanding.status}</Badge></div>
          <div style={{ marginTop: 6 }}>{captured.understanding.content}</div>
          <div className="muted" style={{ marginTop: 6 }}>
            原话已原样保存 · 校验值 {captured.rawSha256.slice(0, 12)}
          </div>
          <div className="row" style={{ marginTop: 10, gap: 8 }}>
            <Btn kind="primary" disabled={busy} onClick={() => void confirm('VERIFY')}>确认正确</Btn>
            <Btn disabled={busy} onClick={() => void confirm('NOT_THIS')}>不是这个意思</Btn>
            <Btn disabled={busy} onClick={() => void confirm('REJECT')}>不适用</Btn>
          </div>
        </div>
      )}

      {confirmed.length > 0 && (
        <div style={{ marginTop: 12 }}>
          <b>已确认的真实规则（{confirmed.length}）</b>
          <ul style={{ margin: '6px 0 0', paddingLeft: 18, lineHeight: 1.8 }}>
            {confirmed.map((k, i) => (
              <li key={i}>{k.content} <span className="muted">（v{k.version} · {STATUS_LABEL[k.status]}）</span></li>
            ))}
          </ul>
        </div>
      )}
    </Card>
  );
}
