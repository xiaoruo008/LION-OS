/**
 * LOOP-IMPERFECTION-01 · P4
 * Amazon 6 张详情图 + 4 张 A+ 的客户工作台。
 * 生成走真实 creative 任务系统；资料不足或引擎未配置时如实显示，不伪造图片。
 */
import { useEffect, useMemo, useState } from 'react';
import { call, type AssetRow, type ProductTruthRow } from '../api.ts';

interface CreativeProductionTask {
  readonly taskId: string;
  readonly workflowType: string;
  readonly state: string;
  readonly objective?: string | null;
}
import { useApp } from '../ctx.tsx';
import { Badge, Btn, Card, Empty, useToast } from '../ui.tsx';
import {
  planListing, DELIVERY_FOLDERS, deliveryPath,
  type ListingSlotView,
} from '../amazon-planning.ts';
import type { EvidenceSource, TruthFacts } from '../product-completeness.ts';

interface DeliveryResult {
  root: string;
  written: readonly { slotId: string; relPath: string; bytes: number }[];
  missing: readonly string[];
  manifestPath: string;
}

const CAPABILITY_LABEL: Readonly<Record<string, string>> = {
  llm: '整理内容', vlm: '看真实素材', ocr: '读画面文字', asr: '听视频原声',
};

interface ProductionStatusLite {
  amazon: {
    readyCount: number; writtenCount: number; deliveryRoot: string;
    canDeliverToCustomer: boolean;
    slots: readonly {
      slotId: string; title: string; contentStatus: string;
      qa: { ok: boolean; bytes: number; sha256: string };
    }[];
  } | null;
}

interface ExecuteResult {
  taskId: string;
  state: 'PLANNED' | 'RUNNING' | 'SUCCEEDED' | 'FAILED' | 'BLOCKED';
  authority: 'HERMES' | 'DETERMINISTIC_WORKER';
  steps: readonly {
    name: string; capability: string; ok: boolean;
    durationMs: number; error: string | null; summary: string;
  }[];
  reason: string;
  startedAt: string;
  finishedAt: string;
}

export function AmazonListing() {
  const app = useApp();
  const toast = useToast();
  const [assets, setAssets] = useState<readonly AssetRow[]>([]);
  const [truth, setTruth] = useState<ProductTruthRow | null>(null);
  const [tasks, setTasks] = useState<readonly CreativeProductionTask[]>([]);
  const [selected, setSelected] = useState<ListingSlotView | null>(null);
  const [busySlot, setBusySlot] = useState<string | null>(null);
  const [delivery, setDelivery] = useState<DeliveryResult | null>(null);
  const [execution, setExecution] = useState<ExecuteResult | null>(null);
  const [production, setProduction] = useState<ProductionStatusLite['amazon']>(null);

  const load = () => {
    const projectId = app.projectId;
    if (!projectId) return;
    void Promise.all([
      call<readonly AssetRow[]>('works:listAssets', { projectId }),
      call<ProductTruthRow | null>('works:getProductTruth', { projectId }),
      call<readonly CreativeProductionTask[]>('creative:listTasks', { projectId }),
      call<ProductionStatusLite>('production:status'),
    ]).then(([as, t, ts, prod]) => {
      setAssets(as); setTruth(t); setTasks(ts); setProduction(prod.amazon);
    }).catch(() => undefined);
  };

  useEffect(load, [app.projectId]);

  const facts: TruthFacts | null = truth ? {
    category: truth.category, dimensionNote: truth.dimensionNote,
    materialNote: truth.materialNote, verified: truth.verified, attributes: truth.attributes,
  } : null;
  const evidence: readonly EvidenceSource[] = useMemo(
    () => assets.map((a) => ({ role: a.role, kind: a.kind })), [assets],
  );
  const plan = planListing(evidence, facts);

  if (!app.projectId) return <Empty>请先在「我的项目」选择或创建一个项目。</Empty>;

  const startSlot = async (slot: ListingSlotView) => {
    setBusySlot(slot.id);
    try {
      const objective = `${slot.title}｜${slot.purpose}｜视觉方案：${slot.visualPlan}`;
      const task = await call<CreativeProductionTask>('creative:createTask', {
        projectId: app.projectId, workflowType: 'IMAGE', objective,
      });
      setTasks((prev) => [task, ...prev]);
      // LOOP02：创建后立即真实执行（本地确定性 Worker），不是只留一个 PLANNED 入口。
      const res = await call<ExecuteResult>('task:execute', {
        taskId: task.taskId, projectId: app.projectId, workflowType: 'IMAGE',
        objective, productTruth: truth?.name ?? null,
      });
      setExecution(res);
      if (res.state === 'SUCCEEDED') {
        toast('ok', '内容方案已生成（本地执行器），仍需人工审核后才能交付');
      } else if (res.state === 'BLOCKED') {
        toast('err', '无法执行：缺少可用的真实执行步骤');
      } else {
        toast('err', `执行未完成：${res.reason.slice(0, 60)}`);
      }
    } catch (e) {
      toast('err', `执行失败：${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setBusySlot(null);
    }
  };

  const doDeliver = async () => {
    const generated = assets.filter((a) => a.role?.startsWith('listing-') || a.role?.startsWith('aplus-'));
    if (generated.length === 0) {
      toast('ok', '还没有真实生成的图片，交付目录不会放占位图');
      return;
    }
    try {
      const res = await call<DeliveryResult>('listing:deliver', {
        projectId: app.projectId,
        customer: '当前客户', brand: truth?.name || '品牌', product: truth?.skuCode || '商品',
        assets: generated.map((a) => ({
          assetId: a.assetId,
          slotId: a.role || 'unknown',
          group: (a.role?.startsWith('aplus-') ? 'APLUS' : 'LISTING') as 'APLUS' | 'LISTING',
          ext: 'png', digest: a.digest,
        })),
      });
      setDelivery(res);
      toast('ok', '交付目录已生成');
    } catch (e) {
      toast('err', `生成交付目录失败：${e instanceof Error ? e.message : String(e)}`);
    }
  };

  return (
    <div className="page-stack">
      <Card title="Amazon 图片交付计划"
        right={<Badge kind={plan.canDeliver ? 'ok' : 'warn'}>{plan.readyCount}/10 资料齐备</Badge>}>
        <p className="muted">{plan.note}</p>
        <p className="muted">最终交付：6 张商品详情图 + 4 张 A+ 内容图。候选图不计入最终交付数。</p>
        <div className="slot-grid">
          {plan.slots.map((slot) => (
            <button key={slot.id}
              className={`slot-card ${selected?.id === slot.id ? 'active' : ''}`}
              onClick={() => setSelected(slot)}>
              <div className="slot-head">
                <span className="slot-num">{slot.id.replace('listing-', 'L').replace('aplus-', 'A')}</span>
                <strong>{slot.title}</strong>
              </div>
              <div className="muted">{slot.purpose}</div>
              <Badge kind={slot.status === 'READY' ? 'ok' : slot.status === 'BLOCKED' ? 'fail' : 'warn'}>
                {slot.status === 'READY' ? '资料齐备' : slot.status === 'BLOCKED' ? '资料不足' : `还差 ${slot.missing.length} 项`}
              </Badge>
            </button>
          ))}
        </div>
      </Card>

      {production && (
        <Card title="真实生产结果"
          right={<Badge kind={production.readyCount === 10 ? 'ok' : 'warn'}>
            {production.readyCount}/10 张已生成
          </Badge>}>
          <p className="muted">这是内部测试样本的真实产物，未重绘商品本体；还不能当作客户验收。</p>
          <div className="folder-row">
            {production.slots.map((s) => (
              <span key={s.slotId} className="folder-chip">
                {s.slotId.replace('listing-', 'L').replace('aplus-', 'A')} {s.qa.ok ? '✓' : '×'}
                {s.contentStatus === 'CONTENT_INCOMPLETE_REAL_DATA' ? '（尺寸待补）' : ''}
              </span>
            ))}
          </div>
          <p className="warn-text">实物尺寸没有可靠来源，尺寸相关页面明确写了「待补充」，没有编造数字。</p>
          <Btn kind="ghost" onClick={() => void call('system:openPath', { target: production.deliveryRoot })
            .catch(() => toast('err', '当前环境打不开文件夹'))}>打开交付文件夹</Btn>
        </Card>
      )}

      {selected && (
        <Card title={`${selected.title} · 制作说明`} right={<Badge kind="plain">{selected.id}</Badge>}>
          <div className="detail-grid">
            <div><h4>目的</h4><p>{selected.purpose}</p></div>
            <div><h4>需要证据</h4><p>{selected.evidenceNote}</p></div>
            <div><h4>视觉方案</h4><p>{selected.visualPlan}</p></div>
            <div><h4>文案</h4><p className="muted">{selected.copy}</p></div>
          </div>
          <h4>质检项</h4>
          <ul>{selected.qaChecks.map((c) => <li key={c}>{c}</li>)}</ul>
          {selected.missing.length > 0 && (
            <p className="warn-text">还需补充：{selected.missing.join('、')}。未补齐前不进入正式交付。</p>
          )}
          <div className="row">
            <Btn disabled={!selected.ready || busySlot === selected.id}
              onClick={() => void startSlot(selected)}>
              {busySlot === selected.id ? '正在执行…' : '开始生成内容方案'}
            </Btn>
            <Btn kind="ghost" onClick={() => app.goto('readiness')}>去补资料</Btn>
          </div>
        </Card>
      )}

      <Card title="真实生成任务" right={<Badge kind="plain">{tasks.length} 个</Badge>}>
        {tasks.length === 0 ? <Empty>还没有生成任务。先选一个交付位开始。</Empty> : (
          <ul className="task-list">
            {tasks.slice(0, 8).map((t) => (
              <li key={t.taskId}>
                <span>{t.workflowType === 'IMAGE' ? '图片' : '视频'}任务</span>
                <Badge kind={String(t.state) === 'DONE' ? 'ok' : 'info'}>{String(t.state)}</Badge>
                <span className="muted">{String(t.objective ?? '').slice(0, 60)}</span>
              </li>
            ))}
          </ul>
        )}
        <p className="muted">任务执行状态来自真实任务系统；引擎未配置时会显示 BLOCKED，不会假装完成。</p>
      </Card>

      {execution && (
        <Card title="最近一次真实执行"
          right={<Badge kind={execution.state === 'SUCCEEDED' ? 'ok' : execution.state === 'FAILED' ? 'fail' : 'warn'}>
            {execution.state === 'SUCCEEDED' ? '已完成' : execution.state === 'FAILED' ? '执行失败' : execution.state}
          </Badge>}>
          <p className="muted">
            执行方：{execution.authority === 'HERMES' ? '远程 AI 员工' : '本机助理'}
            {execution.authority === 'DETERMINISTIC_WORKER' && '（远程 AI 员工尚未接通，产物需你确认）'}
          </p>
          <ul className="flow-steps">
            {execution.steps.map((s, i) => (
              <li key={`${s.name}-${i}`} className={s.ok ? '' : 'active'}>
                {s.ok ? '✓' : '✗'} {s.name}
                <span className="muted"> · {CAPABILITY_LABEL[s.capability] ?? '真实执行'} · {s.durationMs}ms</span>
                {!s.ok && <span className="warn-text"> · {s.error}</span>}
              </li>
            ))}
          </ul>
          <p className="muted">{execution.reason}</p>
        </Card>
      )}

      <Card title="交付目录" right={<Badge kind="plain">9 个分类文件夹</Badge>}>
        <p className="muted">{deliveryPath('当前客户', truth?.name || '品牌', truth?.skuCode || '商品')}</p>
        <div className="folder-row">
          {DELIVERY_FOLDERS.map((f) => <span key={f} className="folder-chip">{f}</span>)}
        </div>
        <Btn onClick={() => void doDeliver()}>生成交付目录</Btn>
        {delivery && (
          <div className="delivery-result">
            <p>已写入 {delivery.written.length} 个真实文件；缺 {delivery.missing.length} 个位置（未放占位图）。</p>
            <p className="muted">位置：{delivery.root}</p>
            <Btn kind="ghost" onClick={() => void call('system:openPath', { target: delivery.root }).catch(() => toast('err', '当前环境不支持打开文件夹'))}>
              打开交付文件夹
            </Btn>
          </div>
        )}
      </Card>
    </div>
  );
}
