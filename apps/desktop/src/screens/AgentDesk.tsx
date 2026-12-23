/**
 * LOOP-IMPERFECTION-03 · 本机助理执行台。
 * 用户只看到目标、执行过程和需要确认的结果；不暴露 Hermes/工具名/IPC 术语。
 */
import { useEffect, useState } from 'react';
import { call, type AssetRow, type ProductTruthRow, type ReferenceRow } from '../api.ts';
import { useApp } from '../ctx.tsx';
import { Badge, Btn, Card, Empty, useToast } from '../ui.tsx';
import { planParagraphs } from '../plan-view.ts';

interface HermesTaskUI {
  taskId: string;
  state: 'SUBMITTED' | 'RUNNING' | 'SUCCEEDED' | 'FAILED' | 'BLOCKED' | 'DUPLICATE';
  sessionId: string | null;
  resultText: string | null;
  error: string | null;
  attempts: number;
  fingerprint: string;
  videoInputs?: { assetIds: readonly string[] };
}

const taskLabels: Record<HermesTaskUI['state'], string> = {
  SUBMITTED: '已提交', RUNNING: '正在编排', SUCCEEDED: '方案待确认', FAILED: '未完成', BLOCKED: '需要处理后继续', DUPLICATE: '已提交过',
};

export function AgentDesk() {
  const app = useApp();
  const toast = useToast();
  const [goal, setGoal] = useState('用真实素材做一套 Amazon 图片方案');
  const [workflow, setWorkflow] = useState<'IMAGE' | 'VIDEO'>('IMAGE');
  const [assets, setAssets] = useState<readonly AssetRow[]>([]);
  const [videoCandidates, setVideoCandidates] = useState<readonly AssetRow[]>([]);
  const [truth, setTruth] = useState<ProductTruthRow | null>(null);
  const [refs, setRefs] = useState<readonly ReferenceRow[]>([]);
  const [referenceId, setReferenceId] = useState('');
  const [assetIds, setAssetIds] = useState<string[]>([]);
  const [voiceoverAssetId, setVoiceoverAssetId] = useState('');
  const [hermesTask, setHermesTask] = useState<HermesTaskUI | null>(null);
  const [hermesBusy, setHermesBusy] = useState(false);
  const [renderBusy, setRenderBusy] = useState(false);
  const [draft, setDraft] = useState<{ assetId: string; exportId: string } | null>(null);

  useEffect(() => {
    setHermesTask(null);
    setReferenceId('');
    setAssetIds([]);
    setVoiceoverAssetId('');
    setRefs([]);
    setVideoCandidates([]);
    setDraft(null);
    const projectId = app.projectId;
    if (!projectId) return;
    let cancelled = false;
    void Promise.all([
      call<readonly AssetRow[]>('works:listAssets', { projectId }),
      call<ProductTruthRow | null>('works:getProductTruth', { projectId }),
      call<readonly ReferenceRow[]>('competitor:listRefs', { projectId }),
      call<HermesTaskUI | null>('hermes:query', { projectId }),
    ]).then(([as, t, rs, latest]) => {
      if (cancelled) return;
      setAssets(as);
      setTruth(t);
      setRefs(rs.filter((ref) => ref.localAssetId));
      setHermesTask(latest);
      if (t) void call<readonly AssetRow[]>('works:listVideoCandidates', { projectId, skuId: t.skuId })
        .then(choices => { if (!cancelled) setVideoCandidates(choices); }).catch(() => undefined);
    }).catch(() => undefined);
    return () => { cancelled = true; };
  }, [app.projectId]);

  if (!app.projectId) return <Empty>请先在「我的项目」选择或创建一个项目。</Empty>;

  const runHermes = async () => {
    setHermesBusy(true);
    setDraft(null);
    try {
      const projectId = String(app.projectId);
      const res = await call<HermesTaskUI>('hermes:submit', {
        projectId,
        requestBody: goal.trim(),
        workflowType: workflow,
        ...(referenceId ? { referenceId } : {}),
        ...(truth ? { skuId: truth.skuId } : {}),
        ...(workflow === 'VIDEO' ? { assetIds } : {}),
        ...(workflow === 'VIDEO' && voiceoverAssetId ? { voiceoverAssetId } : {}),
      });
      setHermesTask(res.state === 'DUPLICATE'
        ? await call<HermesTaskUI>('hermes:query', { projectId, taskId: res.taskId })
        : res);
      if (res.state === 'SUCCEEDED') toast('ok', 'AI 员工已完成编排，结果仍需人工复核');
      else if (res.state === 'DUPLICATE') toast('ok', '该任务已提交过，未重复执行');
      else if (res.state === 'FAILED' || res.state === 'BLOCKED') toast('err', res.error ?? 'AI 员工未能执行');
      else toast('warn', `AI 员工状态：${res.state}`);
    } catch (e) {
      toast('err', `提交失败：${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setHermesBusy(false);
    }
  };
  const renderVideo = async () => {
    if (!hermesTask) return;
    setRenderBusy(true);
    try {
      const result = await call<{ assetId: string; exportId: string }>('hermes:renderVideo', {
        projectId: app.projectId, taskId: hermesTask.taskId,
      });
      setDraft(result);
      toast('ok', '新作品已进入素材库，等待人工审核');
    } catch (e) {
      toast('err', e instanceof Error ? e.message : String(e));
    } finally {
      setRenderBusy(false);
    }
  };
  const generateVideo = async () => {
    const projectId = app.projectId;
    if (!projectId || !goal.trim() || hermesBusy || renderBusy) return;
    setHermesBusy(true);
    try {
      const result = await call<HermesTaskUI>('commercial:hermesProduce', { projectId, objective: goal.trim(), ...(referenceId ? {referenceId} : {}) });
      setHermesTask(result);
      if (result.error) toast('err', result.error);
    } catch (e) {
      toast('err', e instanceof Error ? e.message : String(e));
    } finally {
      setHermesBusy(false);
    }
  };
  const referenceAssetId = refs.find((ref) => ref.refId === referenceId)?.localAssetId;
  const reusableMedia = videoCandidates.filter((a) => truth && a.skuId === truth.skuId && a.assetId !== referenceAssetId &&
    (a.kind === 'image' || (a.kind === 'video' && a.durationMs)) &&
    a.role !== 'review_draft' && a.role !== 'reference' && !a.role?.startsWith('export:'));

  return (
    <div className="page-stack">
      <Card title="交给助理做"
        right={<Badge kind="plain">本机执行</Badge>}>
        <p className="muted">说清楚你要什么，助理会先看真实素材，再整理方案；没有证据的数字和功效不会被当成事实。</p>
        <textarea rows={3} value={goal}
          onChange={(e) => setGoal(e.target.value)} placeholder="例如：给这款车做一套 Amazon 主图和卖点方案" />
        <div className="row">
          <Btn kind={workflow === 'IMAGE' ? 'primary' : 'ghost'}
            onClick={() => setWorkflow('IMAGE')}>做图片</Btn>
          <Btn kind={workflow === 'VIDEO' ? 'primary' : 'ghost'}
            onClick={() => setWorkflow('VIDEO')}>规划视频</Btn>
          <Btn kind="primary" disabled={hermesBusy || !goal.trim() || (workflow === 'VIDEO' && (!referenceId || !assetIds.length))} onClick={() => void runHermes()}>
            {hermesBusy ? 'AI 员工执行中…' : '交给 AI 员工'}
          </Btn>
        </div>
        {workflow === 'VIDEO' && (
          <label>
            已分析的参考视频
            <select value={referenceId} onChange={(e) => {
              setReferenceId(e.target.value);
              setAssetIds([]);
            }}>
              <option value="">选择参考视频</option>
              {refs.map((ref) => <option key={ref.refId} value={ref.refId}>{ref.title ?? ref.refId}</option>)}
            </select>
          </label>
        )}
        {workflow === 'VIDEO' && referenceId && (
          <fieldset>
            <legend>授权用于本次成片的素材</legend>
            {reusableMedia.map((asset) => (
              <label key={asset.assetId}>
                <input type="checkbox" value={asset.assetId} checked={assetIds.includes(asset.assetId)}
                  disabled={assetIds.length >= 12 && !assetIds.includes(asset.assetId)}
                  onChange={(e) => setAssetIds((current) => e.target.checked
                    ? [...current, asset.assetId]
                    : current.filter((id) => id !== asset.assetId))} />
                {asset.role ?? asset.relPath}
              </label>
            ))}
            {!reusableMedia.length && <p>当前商品 SKU 没有可选素材。</p>}
          </fieldset>
        )}
        {workflow === 'VIDEO' && truth && (
          <label>
            已授权配音
            <select value={voiceoverAssetId} onChange={(e) => setVoiceoverAssetId(e.target.value)}>
              <option value="">使用源素材音轨</option>
              {assets.filter((asset) => asset.kind === 'audio' && asset.skuId === truth.skuId && asset.durationMs)
                .map((asset) => <option key={asset.assetId} value={asset.assetId}>{asset.relPath}</option>)}
            </select>
          </label>
        )}
        {workflow === 'VIDEO' && truth?.verified && <Btn disabled={hermesBusy || renderBusy} onClick={() => void generateVideo()}>生成 AI 动态视频</Btn>}
        <p className="note">AI 员工返回创意方案，供人工审核。</p>
      </Card>

      {hermesTask && (
        <Card title="AI 员工执行记录"
          right={<Badge kind={hermesTask.state === 'SUCCEEDED' ? 'ok'
            : hermesTask.state === 'FAILED' || hermesTask.state === 'BLOCKED' ? 'fail' : 'info'}>
            {taskLabels[hermesTask.state]}
          </Badge>}>
          {hermesTask.resultText && <div className="delivery-result">{planParagraphs(hermesTask.resultText).map((line, index) => <p key={index}>{line}</p>)}</div>}
          {hermesTask.error && <p className="warn-text">这一步没有返回可用的方案。请核对素材和任务记录后继续。</p>}
          <p className="note">相同目标重复提交只会查询原任务，不会重复执行。</p>
          {hermesTask.state === 'SUCCEEDED' && hermesTask.videoInputs && (
            <Btn kind="primary" disabled={renderBusy} onClick={() => void renderVideo()}>
              {renderBusy ? '正在渲染…' : '按方案渲染已有素材'}
            </Btn>
          )}
          {draft && <Btn onClick={() => app.goto('review-center', { assetId: draft.assetId })}>打开草稿审核</Btn>}
        </Card>
      )}
    </div>
  );
}
