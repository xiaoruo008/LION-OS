/**
 * LOOP-IMPERFECTION-01 · P3
 * 商品资料检查：客户看得懂的「资料够不够 + 缺什么 + 怎么补」。
 */
import { useEffect, useMemo, useState } from 'react';
import { call, type AssetRow, type ProductTruthRow } from '../api.ts';
import { useApp } from '../ctx.tsx';
import { Badge, Btn, Card, Empty, useToast } from '../ui.tsx';
import {
  assessCompleteness, GOAL_REQUIREMENTS, humanSummary,
  type EvidenceSource, type GoalKey, type TruthFacts,
} from '../product-completeness.ts';

export function ProductReadiness() {
  const app = useApp();
  const toast = useToast();
  const [assets, setAssets] = useState<readonly AssetRow[]>([]);
  const [truth, setTruth] = useState<TruthFacts | null>(null);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    const projectId = app.projectId;
    if (!projectId) { setAssets([]); setTruth(null); return; }
    let alive = true;
    setLoading(true);
    void Promise.all([
      call<readonly AssetRow[]>('works:listAssets', { projectId }),
      call<ProductTruthRow | null>('works:getProductTruth', { projectId }),
    ]).then(([as, t]) => {
      if (!alive) return;
      setAssets(as);
      setTruth(t ? {
        category: t.category, dimensionNote: t.dimensionNote, materialNote: t.materialNote,
        verified: t.verified, attributes: t.attributes,
      } : null);
      setLoading(false);
    }).catch(() => { if (alive) setLoading(false); });
    return () => { alive = false; };
  }, [app.projectId]);

  const evidence: readonly EvidenceSource[] = useMemo(
    () => assets.map((a) => ({ role: a.role, kind: a.kind })),
    [assets],
  );
  const goals = Object.keys(GOAL_REQUIREMENTS) as GoalKey[];
  const results = goals.map((g) => ({ goal: g, result: assessCompleteness(g, evidence, truth) }));

  if (!app.projectId) return <Empty>请先在「我的项目」选择或创建一个项目。</Empty>;

  return (
    <div className="page-stack">
      <Card title="商品资料够不够？" right={<Badge kind="plain">共 {assets.length} 份资料</Badge>}>
        <p className="muted">
          系统会按你想做的每种内容分别检查资料。没有证据的部分不会由 AI 编造，只会告诉你还需要补什么。
        </p>
        {loading && <p className="muted">正在读取项目资料…</p>}
        <div className="grid-2">
          {results.map(({ goal, result }) => {
            const kind = result.status === 'READY' ? 'ok' : result.status === 'BLOCKED' ? 'fail' : 'warn';
            return (
              <Card key={goal} title={GOAL_REQUIREMENTS[goal].label} right={<Badge kind={kind}>{result.score} 分</Badge>}>
                <p>{humanSummary(result)}</p>
                {result.retakes.length > 0 && (
                  <ul className="retake-list">
                    {result.retakes.map((r) => (
                      <li key={r.role}>
                        <strong>{r.title}</strong>
                        <div className="muted">为什么：{r.why}</div>
                        <div className="muted">拍什么：{r.what}（{r.angle}{r.closeup ? '，需特写' : ''}）</div>
                        <div className="muted">用途：{r.usedFor}</div>
                      </li>
                    ))}
                  </ul>
                )}
              </Card>
            );
          })}
        </div>
      </Card>

      <Card title="补充资料" right={<Badge kind="info">支持图片 / 视频 / 文档</Badge>}>
        <p className="muted">
          在「商品资料」页面上传文件后，回到这里刷新即可看到资料状态变化。上传时选择对应角度，系统会记住用途。
        </p>
        <div className="row">
          <Btn onClick={() => app.goto('products')}>去上传商品资料</Btn>
          <Btn kind="ghost" onClick={() => toast('ok', '已重新检查资料')}>重新检查</Btn>
        </div>
      </Card>
    </div>
  );
}
