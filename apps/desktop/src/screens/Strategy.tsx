import { useCallback, useEffect, useState } from 'react';
import { call, type AnalysisRow, type ReferenceRow, type StrategyRow, type TruthCheck } from '../api.ts';
import { Badge, Btn, Card, Empty, Field, useToast } from '../ui.tsx';
import { useApp } from '../ctx.tsx';

export function Strategy() {
  const app = useApp();
  const toast = useToast();
  const [refs, setRefs] = useState<ReferenceRow[]>([]);
  const [refId, setRefId] = useState('');
  const [objective, setObjective] = useState('Drive add-to-cart for a 15s vertical UGC ad on TikTok');
  const [creatorType, setCreatorType] = useState<'REAL_CREATOR' | 'AI_CREATOR'>('AI_CREATOR');
  const [durationSec, setDurationSec] = useState(15);
  const [aspect, setAspect] = useState('9:16');
  const [strategy, setStrategy] = useState<StrategyRow | null>(null);
  const [check, setCheck] = useState<TruthCheck | null>(null);
  const [detail, setDetail] = useState('');
  const [busy, setBusy] = useState(false);
  const [analysis, setAnalysis] = useState<AnalysisRow | null>(null);

  const load = useCallback(async () => {
    if (!app.projectId) return;
    try {
      const [r, s] = await Promise.all([
        call<ReferenceRow[]>('competitor:listRefs', { projectId: app.projectId }),
        call<StrategyRow | null>('strategy:latest', { projectId: app.projectId }),
      ]);
      setRefs(r);
      if (s) {
        setStrategy(s);
        try { setCheck(JSON.parse(s.truthCheck ?? 'null') as TruthCheck | null); } catch { /* ignore */ }
      }
    } catch (e) {
      toast('err', e instanceof Error ? e.message : String(e));
    }
  }, [app.projectId]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => { void load(); }, [load]);
  useEffect(() => {
    if (!refId) { setAnalysis(null); return; }
    void call<AnalysisRow | null>('analysis:get', { refId }).then(setAnalysis).catch(() => undefined);
  }, [refId]);

  const generate = async (): Promise<void> => {
    if (!app.projectId) { toast('err', '先选择项目'); return; }
    setBusy(true);
    setDetail('本地 LLM 生成中（qwen2.5-3b）…');
    try {
      // 契约字段是 refAnalysisId：必须传真实 analysis_id，而非参考视频 refId。
      // analysis 由 analysis:get { refId } 加载，含 analysisId；两者不同，传错会让参考分析静默失效。
      const r = await call<{ ok: boolean; detail: string; strategy: StrategyRow | null; truthCheck: TruthCheck | null }>(
        'strategy:generate',
        { projectId: app.projectId, refAnalysisId: analysis?.analysisId ?? null, objective, creatorType, durationSec, aspect },
      );
      setDetail(r.detail);
      if (r.strategy) setStrategy(r.strategy);
      if (r.truthCheck) setCheck(r.truthCheck);
      toast(r.ok ? 'ok' : 'err', r.detail);
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      setDetail(msg);
      toast('err', msg);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="split">
      <div className="col" style={{ gap: 12 }}>
        <Card title="生成原创方案">
          <div className="grid c2" style={{ gap: 10 }}>
            <Field label="参考分析（可选）">
              <select value={refId} onChange={(e) => setRefId(e.target.value)}>
                <option value="">不使用参考</option>
                {refs.map((r) => <option key={r.refId} value={r.refId}>{(r.title ?? r.sourceUrl).slice(0, 44)}</option>)}
              </select>
            </Field>
            <Field label="创作者类型">
              <select value={creatorType} onChange={(e) => setCreatorType(e.target.value as 'REAL_CREATOR' | 'AI_CREATOR')}>
                <option value="AI_CREATOR">AI_CREATOR（合成，须披露）</option>
                <option value="REAL_CREATOR">REAL_CREATOR（真人，须授权）</option>
              </select>
            </Field>
            <Field label="时长（秒）"><input type="number" value={durationSec} min={5} max={60} onChange={(e) => setDurationSec(Number(e.target.value))} /></Field>
            <Field label="画幅"><input type="text" value={aspect} onChange={(e) => setAspect(e.target.value)} /></Field>
          </div>
          <div style={{ marginTop: 10 }}>
            <Field label="投放目标"><textarea rows={2} value={objective} onChange={(e) => setObjective(e.target.value)} /></Field>
          </div>
          <div className="row" style={{ marginTop: 10 }}>
            <Btn kind="primary" onClick={generate} disabled={busy}>生成方案</Btn>
            {detail && <span className="note">{busy && <span className="spin" style={{ marginRight: 6 }} />}{detail}</span>}
          </div>
          <div className="note" style={{ marginTop: 8 }}>
            {analysis
              ? `将使用参考结构：${analysis.shotCount} 镜，hook = ${analysis.hookText ?? '未识别'}`
              : '未选择已分析的参考视频 —— 方案将从零构建。'}
          </div>
        </Card>

        {!strategy ? (
          <Empty>还没有创意方案。先在 Product Truth 保存商品事实，再生成。</Empty>
        ) : (
          <>
            <Card title="方案" right={<Badge kind="plain">{strategy.modelId}</Badge>}>
              <div className="col">
                <div><div className="note">PERSONA</div>{strategy.persona ?? 'UNAVAILABLE'}</div>
                <div><div className="note">HOOK</div><strong>{strategy.hook ?? 'UNAVAILABLE'}</strong></div>
                <div><div className="note">脚本</div><pre className="log" style={{ maxHeight: 260 }}>{strategy.script}</pre></div>
                <div><div className="note">CTA</div>{strategy.cta ?? 'UNAVAILABLE'}</div>
                <div><div className="note">字幕策略</div>{strategy.subtitleStyle ?? 'MINIMAL_UGC_V1'}</div>
                <div><div className="note">语音策略</div>{strategy.voiceStrategy ?? 'UNAVAILABLE'}</div>
              </div>
            </Card>

            <Card title={`镜头计划（${strategy.shotPlan.length}）`}>
              {strategy.shotPlan.length === 0 ? <Empty>LLM 未给出结构化镜头计划。</Empty> : (
                <table>
                  <thead><tr><th>#</th><th>时间</th><th>画面</th><th>动作</th><th>商品镜头</th></tr></thead>
                  <tbody>
                    {strategy.shotPlan.map((s, i) => (
                      <tr key={i}>
                        <td className="mono">{String(s.index ?? i + 1)}</td>
                        <td className="mono">{String(s.seconds ?? '—')}</td>
                        <td>{String(s.visual ?? '—')}</td>
                        <td>{String(s.action ?? '—')}</td>
                        <td>{String(s.product_shot ?? '—')}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </Card>
          </>
        )}
      </div>

      <div className="col" style={{ gap: 12 }}>
        <Card title="真值检查" right={check ? <Badge kind={check.passed ? 'ok' : 'fail'}>{check.passed ? 'PASS' : 'BLOCKED'}</Badge> : null}>
          {!check ? <div className="note">生成方案后显示。</div> : (
            <div className="col">
              {check.forbiddenHits.length > 0 && (
                <div><div className="note">触碰禁止声明</div><div className="err">{check.forbiddenHits.join(', ')}</div></div>
              )}
              {check.unverifiedNumbers.length > 0 && (
                <div><div className="note">未登记规格</div><div className="err">{check.unverifiedNumbers.join(', ')}</div></div>
              )}
              {check.disclosureRequired.length > 0 ? (
                <ul className="note" style={{ margin: 0, paddingLeft: 16, lineHeight: 1.8 }}>
                  {check.disclosureRequired.map((d, i) => <li key={i}>{d}</li>)}
                </ul>
              ) : <div className="ok-text">无禁止声明、无未登记规格。</div>}
              <div className="note">{check.notes.join(' ')}</div>
            </div>
          )}
        </Card>

        <Card title="风险与披露">
          <div className="note" style={{ lineHeight: 1.8 }}>
            {strategy?.riskNotes ?? '生成后显示。'}
          </div>
        </Card>
      </div>
    </div>
  );
}
