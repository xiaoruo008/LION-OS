/** LOOP33 · 审核与现实差异：统一 QA 编排、隔离区原则、人类修正与结果洞察。 */
import { useCallback, useEffect, useState } from 'react';
import { call } from '../api.ts';
import { useApp } from '../ctx.tsx';

interface QaGate { gate_id: string; route: string; verdict: string; reason: string; created_at: string }
interface Insight {
  insightId: string; sampleSize: number; confidence: string;
  metrics: Record<string, unknown>; rule: string; provenance: string;
}
interface TrialResult { verdict: string; reason: string; gateId: string; missingChecks: string[] }

const VERDICT_CLASS: Record<string, string> = {
  PASS: 'ok', REJECT: 'fail', NEEDS_HUMAN: 'warn', NOT_DETERMINED: '', BLOCKED: '',
};
// 普通业务页只显示业务语言；内部枚举、路线编号与原始指标仅在高级模式出现。
const CONFIDENCE_LABEL: Record<string, string> = {
  LOW_SAMPLE: '样本不足，仅作参考',
  MODERATE: '可作为参考',
  HIGH: '证据较充分',
};
const VERDICT_LABEL: Record<string, string> = {
  PASS: '通过', REJECT: '拒绝', NEEDS_HUMAN: '需人工判断',
  NOT_DETERMINED: '证据不足', BLOCKED: '未执行',
};
const ROUTE_LABEL: Record<string, string> = {
  FIDELITY_COMPOSITE: '商品保真合成', AI_IMAGE: 'AI 图片生成', AI_VIDEO: 'AI 视频生成',
  TIMELINE_RENDER: '时间线渲染', REAL_FOOTAGE: '实拍视频', AI_ASSISTED: 'AI 辅助素材',
  VOICE: '语音内容', EXPORT: '交付导出',
};

export function RealityReview() {
  const { projectId, goto } = useApp();
  const [gates, setGates] = useState<QaGate[]>([]);
  const [trial, setTrial] = useState<TrialResult | null>(null);
  const [insight, setInsight] = useState<Insight | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const g = await call<QaGate[]>('qa:listGates', { projectId: projectId ?? null });
      setGates(g); setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }, [projectId]);

  useEffect(() => { void load(); }, [load]);

  const runTrial = useCallback(async () => {
    setBusy(true); setTrial(null);
    try {
      // 真实检查项来自当前可见证据；血缘/规则缺失时绝不伪造 PASS。
      const r = await call<TrialResult>('qa:runGate', {
        route: 'FIDELITY_COMPOSITE', runtimeAvailable: true, qaExecuted: true,
        checks: [
          { name: 'reference_available', ok: false, evidence: null, severity: 'REVIEW' },
          { name: 'product_mask', ok: false, evidence: null, severity: 'REVIEW' },
          { name: 'alpha_subject_diff', ok: false, evidence: null, severity: 'REVIEW' },
          { name: 'asset_hash', ok: true, evidence: '正式库素材摘要', severity: 'BLOCKING' },
        ],
        meanAbsDiff: null, candidate: null, ruleCount: 0,
        lineageVerified: false, humanApproved: false,
        projectId: projectId ?? null, assetId: null,
      });
      setTrial(r);
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }, [projectId, load]);

  const runInsight = useCallback(async () => {
    setBusy(true); setInsight(null);
    try {
      const r = await call<Insight>('outcome:runInsights', { customerId: null });
      setInsight(r);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }, []);

  return (
    <div className="ds-page">
      <div className="ds-section">
        <h2 className="ds-section-title">审核与现实差异</h2>
        <div className="ds-note">原始商品、生成结果、差异位置、证据与判断状态并列。明确偏差必须拒绝，证据不足不得自动通过。</div>
      </div>

      <div className="ds-grid ds-grid-3 ds-section">
        <div className="ds-card"><h3>原始商品</h3><div className="ds-empty">真实素材原件不覆盖，来源可追溯</div></div>
        <div className="ds-card"><h3>生成结果</h3><div className="ds-empty">AI 产出进入判定，不直接入库</div></div>
        <div className="ds-card"><h3>差异位置</h3><div className="ds-empty">商品主体区域与证据位置</div></div>
      </div>

      <div className="ds-card ds-section">
        <h3>统一质量检查（覆盖全部生产路线）</h3>
        <table className="ds-table"><thead><tr><th>结论</th><th>触发条件</th><th>处置</th></tr></thead><tbody>
          <tr><td><span className="ds-badge ok">通过</span><span className="ds-advanced ds-diag"> PASS</span></td><td>必需检查齐备 + 规则复用 + 血缘成立 + 无偏差</td><td>可成为正式合格交付物</td></tr>
          <tr><td><span className="ds-badge fail">拒绝</span><span className="ds-advanced ds-diag"> REJECT</span></td><td>明确 AI 现实偏差 / 阻断检查失败</td><td>只进隔离区，不入库</td></tr>
          <tr><td><span className="ds-badge warn">需人工判断</span><span className="ds-advanced ds-diag"> NEEDS_HUMAN</span></td><td>差异 5–12 / 物理缺陷 / 拍摄伪影</td><td>等待人工判断</td></tr>
          <tr><td><span className="ds-badge">证据不足</span><span className="ds-advanced ds-diag"> NOT_DETERMINED</span></td><td>证据不足 / 无规则 / 血缘未验证</td><td>禁止 AI 自判通过</td></tr>
          <tr><td><span className="ds-badge">未执行</span><span className="ds-advanced ds-diag"> BLOCKED</span></td><td>运行时或依赖不可用</td><td>门未执行，不宣称通过</td></tr>
        </tbody></table>
        <div className="ds-row" style={{ marginTop: 12 }}>
          <button className="ds-btn" disabled={busy} onClick={() => void runTrial()}>
            {busy ? '正在检查…' : '用当前证据试算一次检查'}
          </button>
          <span className="ds-note">试算用于验证判定逻辑，不替代生产链上的强制门。</span>
        </div>
        {trial && (
          <div className={`ds-alert ${VERDICT_CLASS[trial.verdict] ?? ''}`} style={{ marginTop: 10 }}>
            试算结论 {VERDICT_LABEL[trial.verdict] ?? '需人工判断'}：{trial.reason}
            {(trial.missingChecks.length > 0 || trial.verdict) && (
              <span className="ds-advanced ds-diag"> · 原始结论 {trial.verdict} · 缺少证据 {trial.missingChecks.join('、') || '无'}</span>
            )}
          </div>
        )}
      </div>

      <div className="ds-card ds-section">
        <h3>质量检查记录</h3>
        {gates.length === 0
          ? <div className="ds-empty"><strong>暂无记录</strong>生产链执行质量检查后会在这里留下真实结果。</div>
          : <table className="ds-table"><thead><tr><th>路线</th><th>结论</th><th>原因</th><th>时间</th></tr></thead><tbody>
              {gates.slice(0, 15).map((g) => (
                <tr key={g.gate_id}><td>{ROUTE_LABEL[g.route] ?? '其他生产路线'}<span className="ds-advanced ds-diag"> · {g.route}</span></td>
                  <td><span className={`ds-badge ${VERDICT_CLASS[g.verdict] ?? ''}`}>{VERDICT_LABEL[g.verdict] ?? '需人工判断'}</span><span className="ds-advanced ds-diag"> · {g.verdict}</span></td>
                  <td>{g.reason}</td><td className="num">{g.created_at}</td></tr>
              ))}
            </tbody></table>}
        <div className="ds-row" style={{ marginTop: 10 }}>
          <button className="ds-btn ghost sm" onClick={() => goto('review-center')}>人工审核队列</button>
          <button className="ds-btn ghost sm" onClick={() => goto('reality-ops')}>提交人类修正</button>
          <button className="ds-btn ghost sm" onClick={() => void load()}>刷新</button>
        </div>
      </div>

      <div className="ds-card ds-section">
        <h3>业务结果与学习价值</h3>
        <div className="ds-row">
          <button className="ds-btn ghost sm" disabled={busy} onClick={() => void runInsight()}>分析真实结果</button>
          <span className="ds-note">样本不足时结论只作参考，不会据此修改全公司规则。</span>
        </div>
        {insight && (
          <div className="ds-alert" style={{ marginTop: 10 }}>
            本次分析基于 {insight.sampleSize} 条真实结果 · {CONFIDENCE_LABEL[insight.confidence] ?? '需人工判断'} · {insight.rule}
            <div className="ds-advanced ds-diag" style={{ marginTop: 6 }}>
              诊断：{insight.confidence} · {JSON.stringify(insight.metrics)} · 依据 {insight.provenance}
            </div>
          </div>
        )}
      </div>

      {error && <div className="ds-alert fail">{error}</div>}
    </div>
  );
}
