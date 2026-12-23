/**
 * Creative Studio —— AI 电商视觉制作中心。
 *
 * 四个入口：商品中心 / 爆款研究 / 图片工作台 / 视频工作台。
 * 三栏：左（项目·商品·资产） 中（画布/工作流） 右（Agent 任务·适配器·成本）。
 * 底部：任务队列。
 *
 * 数据全部来自主进程真实调用。拿不到就显示缺口，不造假数据。
 */

import { useCallback, useMemo, useState } from 'react';
import { call } from '../api.ts';
import { useApp } from '../ctx.tsx';
import { Badge, Btn, Card, Empty, ErrLine, Kpi, StatusDot, useAsync } from '../ui.tsx';

/* ---------------------------------- 类型 --------------------------------- */

interface DnaField {
  field: string;
  state: 'PRESENT' | 'MISSING' | 'UNVERIFIED';
  value: string | null;
  note: string | null;
}

/** 凭证只读投影：只有状态，永远没有值。 */
interface CredentialSlot {
  lane: 'VIDEO' | 'IMAGE' | 'LLM' | 'BUDGET';
  env: string;
  label: string;
  status: 'CONFIGURED' | 'NOT_CONFIGURED';
  source: 'SYSTEM_ENV' | 'ENV_FILE' | 'NONE';
  lengthBand: 'EMPTY' | 'TOO_SHORT' | 'NORMAL';
  probe: {
    status: 'NOT_PROBED' | 'VALID' | 'INVALID';
    detail: string;
    httpStatus: number | null;
    at: string;
    endpoint: string;
  };
}

interface CredentialReport {
  loaded: boolean;
  slots: CredentialSlot[];
  configuredCount: number;
  validCount: number;
  invalidCount: number;
  budgetApproved: boolean;
}

interface LlmProvider {
  providerId: string;
  label: string;
  baseUrl: string;
  modelId: string;
  modelIdVerified: boolean;
  declaredVersion: string;
  capability: string[];
  price: { amount: number | null; unit: string | null; currency: string | null; verified: boolean };
  credentialEnv: string;
  credentialStatus: 'CONFIGURED' | 'NOT_CONFIGURED';
  notes: string;
}

interface ProductDna {
  skuId: string;
  skuCode: string;
  name: string;
  category: string | null;
  dimensions: string | null;
  materials: string[];
  colors: string[];
  structure: string | null;
  features: string[];
  usage: string | null;
  forbiddenClaims: string[];
  referenceImages: { assetId: string; role: string | null; relPath: string }[];
  verified: boolean;
  completeness: number;
  fields: DnaField[];
  gaps: string[];
}

interface BrandDna {
  brandId: string;
  brandName: string;
  logoAssetId: string | null;
  colors: string[];
  brandVoice: string | null;
  description: string | null;
  forbiddenCopy: string[];
  completeness: number;
  gaps: string[];
}

interface AppAction {
  action: string;
  support: string;
  detail: string;
  evidence: string | null;
}

interface AppStatus {
  appId: string;
  label: string;
  installed: boolean;
  version: string | null;
  installPath: string | null;
  actions: AppAction[];
  blockers: string[];
  note: string;
}

interface DesktopMatrix {
  capturedAt: string;
  platform: string;
  apps: AppStatus[];
  ffmpeg: { ffmpegVersion: string | null; encoders: string[]; usable: string[]; detail: string };
  summary: string[];
}

interface Preflight {
  canProduce: boolean;
  blockers: string[];
  warnings: string[];
  analysis: { analysisId: string; shotCount: number; durationMs: number; modelId: string } | null;
}

interface BriefElement {
  kind: 'KEEP' | 'BORROW' | 'REPLACE' | 'FORBID';
  item: string;
  reason: string;
}

interface Brief {
  briefId: string;
  objective: string;
  elements: BriefElement[];
  promptSkeleton: string;
  qcCriteria: string[];
  inputGaps: string[];
}

interface Step {
  idx: number;
  name: string;
  status: string;
  detail: string;
}

interface Shot {
  shotId: string;
  idx: number;
  startMs: number;
  endMs: number;
  purpose: string | null;
  state: string;
  attempts: number;
  error: string | null;
}

interface Task {
  taskId: string;
  workflowType: string;
  state: string;
  finalStatus: string;
  attempts: number;
  rejected: string[];
  generationCost: number | null;
  humanTimeMin: number | null;
  createdAt: string;
}

interface LedgerLine {
  label: string;
  value: number | null;
  note: string;
}

interface Ledger {
  tasks: number;
  tasksWithAcceptedOutput: number;
  generationCost: number | null;
  costPerAccepted: number | null;
  lines: LedgerLine[];
  notes: string[];
}

interface EditTemplate {
  templateId: string;
  name: string;
  version: string;
  workflowType: string;
  platform: string | null;
  targetDurationMs: number | null;
  shotStructure: { idx: number; purpose: string; durationMs: number; shotType: string }[];
  assetRequirements: string | null;
  usageNote: string | null;
  usageCount: number;
  adoptedCount: number;
  avgHumanCorrectionMin: number | null;
}

const SUPPORT_KIND: Record<string, 'ok' | 'warn' | 'fail' | 'plain'> = {
  AVAILABLE: 'ok',
  PARTIAL: 'warn',
  EXPERIMENTAL: 'warn',
  NOT_INSTALLED: 'fail',
  NOT_FOUND: 'fail',
  NOT_SUPPORTED: 'fail',
};

const STATUS_KIND: Record<string, 'ok' | 'warn' | 'fail' | 'plain'> = {
  EXECUTED: 'ok',
  PENDING: 'warn',
  SKIPPED: 'plain',
  BLOCKED: 'fail',
  PLANNED: 'plain',
  GENERATED: 'warn',
  APPROVED: 'ok',
  REJECTED: 'fail',
  FAILED: 'fail',
  OPEN: 'plain',
};

function pct(v: number): string {
  return `${Math.round(v * 100)}%`;
}

/* ---------------------------------- 视图 --------------------------------- */

type Tab = 'product' | 'reference' | 'image' | 'video';

const TABS: readonly { key: Tab; label: string; hint: string }[] = [
  { key: 'product', label: '商品中心', hint: 'Product DNA / Brand DNA / 资产' },
  { key: 'reference', label: '爆款研究', hint: '对标结构与 Hook 拆解' },
  { key: 'image', label: '图片工作台', hint: 'A+ 图文生产' },
  { key: 'video', label: '视频工作台', hint: '镜头级视频生产' },
];

export function CreativeStudio({ maintenance = false }: { maintenance?: boolean }) {
  const app = useApp();
  const projectId = app.projectId;
  const [tab, setTab] = useState<Tab>('product');
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [brief, setBrief] = useState<Brief | null>(null);
  const [steps, setSteps] = useState<Step[]>([]);
  const [shots, setShots] = useState<Shot[]>([]);
  const [activeTaskId, setActiveTaskId] = useState<string | null>(null);
  const [brandForm, setBrandForm] = useState({ name: '', voice: '', description: '', forbidden: '' });

  const matrix = useAsync<DesktopMatrix | null>(
    async () => (await call<DesktopMatrix>('creative:desktopApps')) ?? null,
    [],
  );

  const product = useAsync<ProductDna | null>(
    async () => (projectId ? await call<ProductDna | null>('creative:productDna', { projectId }) : null),
    [projectId],
  );

  const brand = useAsync<BrandDna | null>(
    async () => (projectId ? await call<BrandDna | null>('creative:brandDna', { projectId }) : null),
    [projectId],
  );

  const pre = useAsync<Preflight | null>(
    async () =>
      projectId
        ? await call<Preflight>('creative:preflight', { projectId, workflowType: tab === 'image' ? 'IMAGE' : 'VIDEO' })
        : null,
    [projectId, tab],
  );

  const tasks = useAsync<Task[]>(
    async () => (projectId ? await call<Task[]>('creative:listTasks', { projectId }) : []),
    [projectId],
  );

  const ledger = useAsync<Ledger | null>(
    async () => (projectId ? await call<Ledger>('creative:ledger', { projectId }) : null),
    [projectId],
  );

  const templates = useAsync<EditTemplate[]>(async () => await call<EditTemplate[]>('creative:templates'), []);

  const creds = useAsync<CredentialReport | null>(
    async () => (await call<CredentialReport>('security:credentials')) ?? null,
    [],
  );

  const llms = useAsync<LlmProvider[]>(async () => await call<LlmProvider[]>('llm:matrix'), []);

  /** 真实探测：只打各家模型列表端点，零计费。 */
  const runProbe = useCallback(async () => {
    setBusy('probe');
    setErr(null);
    try {
      await call('security:probe');
      creds.reload();
    } catch (e) {
      setErr(String(e));
    } finally {
      setBusy(null);
    }
  }, [creds]);

  const refreshAll = useCallback(() => {
    product.reload();
    brand.reload();
    pre.reload();
    tasks.reload();
    ledger.reload();
  }, [product, brand, pre, tasks, ledger]);

  const runBrief = useCallback(async () => {
    if (!projectId) return;
    setBusy('brief');
    setErr(null);
    try {
      const b = await call<Brief>('creative:brief', {
        projectId,
        workflowType: tab === 'image' ? 'IMAGE' : 'VIDEO',
      });
      setBrief(b);
    } catch (e) {
      setErr(String(e));
    } finally {
      setBusy(null);
    }
  }, [projectId, tab]);

  const runTask = useCallback(async () => {
    if (!projectId) return;
    setBusy('task');
    setErr(null);
    try {
      const r = await call<{
        ok: boolean;
        task: Task | null;
        brief: Brief | null;
        steps: Step[];
        shots: Shot[];
        blockers: string[];
      }>('creative:createTask', {
        projectId,
        workflowType: tab === 'image' ? 'IMAGE' : 'VIDEO',
      });
      setSteps(r.steps);
      setShots(r.shots);
      setBrief(r.brief);
      setActiveTaskId(r.task?.taskId ?? null);
      tasks.reload();
      ledger.reload();
    } catch (e) {
      setErr(String(e));
    } finally {
      setBusy(null);
    }
  }, [projectId, tab, tasks, ledger]);

  const saveBrand = useCallback(async () => {
    if (!projectId || brandForm.name.trim() === '') {
      setErr('品牌名必填');
      return;
    }
    setBusy('brand');
    setErr(null);
    try {
      await call('creative:saveBrandDna', {
        projectId,
        brandName: brandForm.name.trim(),
        brandVoice: brandForm.voice.trim() === '' ? null : brandForm.voice.trim(),
        description: brandForm.description.trim() === '' ? null : brandForm.description.trim(),
        forbiddenCopy: brandForm.forbidden
          .split(/[,，\n]/)
          .map((s) => s.trim())
          .filter((s) => s !== ''),
        colors: [],
        fonts: [],
        approvedCopy: [],
      });
      brand.reload();
      pre.reload();
    } catch (e) {
      setErr(String(e));
    } finally {
      setBusy(null);
    }
  }, [projectId, brandForm, brand, pre]);

  const p = product.data ?? null;
  const b = brand.data ?? null;
  const pf = pre.data ?? null;

  const queue = useMemo(() => (tasks.data ?? []).slice(0, 8), [tasks.data]);

  if (!projectId) {
    return <Empty>先在上方选择一个项目。Creative Studio 的所有生产都挂在项目下。</Empty>;
  }

  return (
    <div className="col">
      <div className="grid c4">
        <Kpi
          label="Product DNA 完整度"
          value={p ? pct(p.completeness) : '—'}
          sub={p ? `${p.referenceImages.length} 张参考图 · verified=${p.verified ? '1' : '0'}` : '未登记商品事实'}
        />
        <Kpi
          label="Brand DNA 完整度"
          value={b ? pct(b.completeness) : '—'}
          sub={b ? (b.logoAssetId ? `Logo ${b.logoAssetId}` : '缺原始 Logo') : '未建品牌档案'}
        />
        <Kpi
          label="生产前置"
          value={pf ? (pf.canProduce ? '可生产' : '阻塞') : '—'}
          sub={pf ? `${pf.blockers.length} 阻塞 · ${pf.warnings.length} 提示` : ''}
        />
        <Kpi
          label="每合格产出成本"
          value={ledger.data?.costPerAccepted === null || ledger.data === null ? '未知' : `$${ledger.data?.costPerAccepted ?? 0}`}
          sub={`任务 ${ledger.data?.tasks ?? 0} · 已验收 ${ledger.data?.tasksWithAcceptedOutput ?? 0}`}
        />
      </div>

      <div className="tabs">
        {TABS.map((t) => (
          <button
            key={t.key}
            className={`tab ${tab === t.key ? 'active' : ''}`}
            onClick={() => setTab(t.key)}
            title={t.hint}
          >
            {t.label}
          </button>
        ))}
      </div>

      <ErrLine error={err} />

      <div className="studio-layout">
        {/* 左：项目与资产 */}
        <div className="studio-left">
          <Card title="项目上下文">
            <div className="kv">
              <span>项目</span>
              <b>{app.projects.find((x) => x.projectId === projectId)?.name ?? projectId}</b>
            </div>
            <div className="kv">
              <span>商品</span>
              <b>{p?.skuCode ?? '未登记'}</b>
            </div>
            <div className="kv">
              <span>类目</span>
              <b>{p?.category ?? '—'}</b>
            </div>
            <div className="kv">
              <span>尺寸</span>
              <b>{p?.dimensions ?? '—'}</b>
            </div>
            <div className="kv">
              <span>材质</span>
              <b>{p && p.materials.length > 0 ? p.materials.join(' / ') : '—'}</b>
            </div>
          </Card>

          <Card title="商品参考资产" right={<Badge kind="plain">{p?.referenceImages.length ?? 0}</Badge>}>
            {p && p.referenceImages.length > 0 ? (
              <div className="asset-list">
                {p.referenceImages.map((img) => (
                  <div key={img.assetId} className="asset-row">
                    <span className="mono">{img.assetId}</span>
                    <Badge kind="plain">{img.role ?? '?'}</Badge>
                  </div>
                ))}
              </div>
            ) : (
              <Empty>没有带 role 的商品图，无法绑定产品参考。</Empty>
            )}
          </Card>

          <Card title="DNA 缺口" right={<Badge kind={(p?.gaps.length ?? 0) > 0 ? 'warn' : 'ok'}>{p?.gaps.length ?? 0}</Badge>}>
            {(p?.gaps.length ?? 0) === 0 && (b?.gaps.length ?? 0) === 0 ? (
              <Empty>商品与品牌事实齐备。</Empty>
            ) : (
              <ul className="gap-list">
                {(p?.gaps ?? []).map((g, i) => (
                  <li key={`p${i}`}>{g}</li>
                ))}
                {(b?.gaps ?? []).map((g, i) => (
                  <li key={`b${i}`}>{g}</li>
                ))}
              </ul>
            )}
          </Card>
        </div>

        {/* 中：工作区 */}
        <div className="studio-center">
          {tab === 'product' && (
            <>
              {maintenance && <Card
                title="凭证与模型接入 Credentials &amp; Models"
                right={
                  <span style={{ display: 'inline-flex', gap: 6, alignItems: 'center' }}>
                    <Badge
                      kind={
                        creds.data
                          ? creds.data.invalidCount > 0
                            ? 'fail'
                            : creds.data.validCount > 0
                              ? 'ok'
                              : 'warn'
                          : 'plain'
                      }
                    >
                      {creds.data
                        ? `${creds.data.validCount} 可用 / ${creds.data.configuredCount} 已配置`
                        : 'N/A'}
                    </Badge>
                    <Btn onClick={runProbe} disabled={busy === 'probe'}>
                      {busy === 'probe' ? '检测中…' : '重新检测'}
                    </Btn>
                  </span>
                }
              >
                <p className="muted">
                  只显示状态，永不显示值。<strong>有 key ≠ 服务端认 key</strong>——
                  「已配置」只代表本地有值，「可用」才是服务端接受。检测只调各家的模型列表端点，
                  <strong>零计费</strong>。
                </p>
                {creds.data ? (
                  <table className="dna-table">
                    <thead>
                      <tr>
                        <th>通道</th>
                        <th>环境变量</th>
                        <th>本地有值</th>
                        <th>服务端应答</th>
                        <th>来源</th>
                      </tr>
                    </thead>
                    <tbody>
                      {creds.data.slots.map((s) => (
                        <tr key={s.env}>
                          <td className="mono">{s.lane}</td>
                          <td className="mono">{s.env}</td>
                          <td>
                            <Badge kind={s.status === 'CONFIGURED' ? 'ok' : 'fail'}>{s.status}</Badge>
                            {s.lengthBand === 'TOO_SHORT' && <Badge kind="warn">长度异常</Badge>}
                          </td>
                          <td>
                            <Badge
                              kind={
                                s.probe.status === 'VALID'
                                  ? 'ok'
                                  : s.probe.status === 'INVALID'
                                    ? 'fail'
                                    : 'plain'
                              }
                            >
                              {s.probe.status}
                            </Badge>
                            {s.probe.httpStatus !== null && (
                              <span className="mono muted"> HTTP {s.probe.httpStatus}</span>
                            )}
                            {s.probe.status !== 'NOT_PROBED' && s.probe.detail && (
                              <div className="muted" style={{ fontSize: 11 }}>
                                {s.probe.detail}
                              </div>
                            )}
                          </td>
                          <td className="mono muted">
                            {s.source === 'ENV_FILE' ? '本地 .env.local' : s.source === 'SYSTEM_ENV' ? '系统环境变量' : '—'}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                ) : (
                  <Empty>凭证状态读取失败。</Empty>
                )}

                {llms.data && llms.data.length > 0 && (
                  <table className="dna-table" style={{ marginTop: 8 }}>
                    <thead>
                      <tr>
                        <th>LLM</th>
                        <th>模型标识</th>
                        <th>凭证</th>
                        <th>单价</th>
                        <th>说明</th>
                      </tr>
                    </thead>
                    <tbody>
                      {llms.data.map((m) => (
                        <tr key={m.providerId}>
                          <td className="mono">{m.label}</td>
                          <td className="mono">
                            {m.modelId}
                            {!m.modelIdVerified && <Badge kind="warn">未核实</Badge>}
                          </td>
                          <td>
                            <Badge kind={m.credentialStatus === 'CONFIGURED' ? 'ok' : 'fail'}>
                              {m.credentialStatus}
                            </Badge>
                          </td>
                          <td className="mono muted">
                            {m.price.verified && m.price.amount !== null
                              ? `${m.price.amount} ${m.price.currency ?? ''}/${m.price.unit ?? ''}`
                              : '未核实'}
                          </td>
                          <td className="muted">{m.notes}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
              </Card>}

              <Card title="商品事实 Product DNA" right={<Badge kind={p ? 'ok' : 'fail'}>{p ? pct(p.completeness) : 'N/A'}</Badge>}>
                {p ? (
                  <table className="dna-table">
                    <thead>
                      <tr>
                        <th>字段</th>
                        <th>状态</th>
                        <th>值 / 缺口原因</th>
                      </tr>
                    </thead>
                    <tbody>
                      {p.fields.map((f) => (
                        <tr key={f.field}>
                          <td className="mono">{f.field}</td>
                          <td>
                            <Badge kind={f.state === 'PRESENT' ? 'ok' : 'fail'}>{f.state}</Badge>
                          </td>
                          <td>{f.value ?? f.note ?? '—'}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                ) : (
                  <Empty>该项目没有 product_truth 记录。先在「商品事实」页从官方商品页抓取。</Empty>
                )}
              </Card>

              <Card
                title="品牌事实 Brand DNA"
                right={<Badge kind={b ? 'warn' : 'fail'}>{b ? pct(b.completeness) : '未建立'}</Badge>}
              >
                <div className="form-grid">
                  <label>
                    品牌名
                    <input
                      value={brandForm.name}
                      placeholder={b?.brandName ?? '请输入品牌名称'}
                      onChange={(e) => setBrandForm({ ...brandForm, name: e.target.value })}
                    />
                  </label>
                  <label>
                    品牌语气
                    <input
                      value={brandForm.voice}
                      placeholder={b?.brandVoice ?? '例：硬核、直给、不吹参数'}
                      onChange={(e) => setBrandForm({ ...brandForm, voice: e.target.value })}
                    />
                  </label>
                  <label className="wide">
                    品牌介绍
                    <textarea
                      rows={2}
                      value={brandForm.description}
                      placeholder={b?.description ?? '一段真实品牌介绍，不能由模型编造'}
                      onChange={(e) => setBrandForm({ ...brandForm, description: e.target.value })}
                    />
                  </label>
                  <label className="wide">
                    禁用文案（逗号或换行分隔）
                    <textarea
                      rows={2}
                      value={brandForm.forbidden}
                      placeholder={b?.forbiddenCopy.join(', ') ?? 'street legal, safest, fastest'}
                      onChange={(e) => setBrandForm({ ...brandForm, forbidden: e.target.value })}
                    />
                  </label>
                </div>
                <div className="row-actions">
                  <Btn onClick={saveBrand} disabled={busy === 'brand'} kind="primary">
                    {busy === 'brand' ? '保存中…' : '保存 Brand DNA'}
                  </Btn>
                  <span className="muted">
                    保存后重算完整度；Logo 必须来自真实素材，系统不会代为生成。
                  </span>
                </div>
              </Card>
            </>
          )}

          {tab === 'reference' && (
            <Card title="对标结构" right={<Badge kind={pf?.analysis ? 'ok' : 'warn'}>{pf?.analysis ? '已分析' : '无分析'}</Badge>}>
              {pf?.analysis ? (
                <div className="kv-list">
                  <div className="kv">
                    <span>镜头数</span>
                    <b>{pf.analysis.shotCount}</b>
                  </div>
                  <div className="kv">
                    <span>总时长</span>
                    <b>{(pf.analysis.durationMs / 1000).toFixed(1)}s</b>
                  </div>
                  <div className="kv">
                    <span>分析模型</span>
                    <b className="mono">{pf.analysis.modelId}</b>
                  </div>
                </div>
              ) : (
                <Empty>
                  该项目还没有参考分析。到「参考分析」页对已采集的对标视频跑一次分析，这里会自动绑定。
                </Empty>
              )}
              {(templates.data ?? []).length > 0 && (
                <>
                  <h4>可用剪辑模板</h4>
                  <div className="tpl-list">
                    {(templates.data ?? []).map((t) => (
                      <div key={t.templateId} className="tpl-row">
                        <div>
                          <b>{t.name}</b> <span className="mono">v{t.version}</span>
                        </div>
                        <div className="muted">
                          {t.platform ?? '—'} · {t.shotStructure.length} 镜 · 采用 {t.adoptedCount}/{t.usageCount}
                        </div>
                        <div className="muted">{t.assetRequirements ?? ''}</div>
                      </div>
                    ))}
                  </div>
                </>
              )}
            </Card>
          )}

          {(tab === 'image' || tab === 'video') && (
            <>
              <Card
                title={tab === 'image' ? '图片工作台 / A+ 图文' : '视频工作台 / 镜头级生产'}
                right={
                  <div className="row-actions">
                    <Btn onClick={runBrief} disabled={busy === 'brief'} sm>
                      {busy === 'brief' ? '生成中…' : '生成 Brief'}
                    </Btn>
                    <Btn onClick={runTask} disabled={busy === 'task'} sm kind="primary">
                      {busy === 'task' ? '建单中…' : '建立生产任务'}
                    </Btn>
                  </div>
                }
              >
                {pf && (
                  <div className="preflight">
                    <StatusDot state={pf.canProduce ? 'ok' : 'fail'} />
                    <b>{pf.canProduce ? '前置条件齐备' : '前置条件未满足'}</b>
                    {pf.blockers.map((x, i) => (
                      <div key={i} className="blocker">
                        {x}
                      </div>
                    ))}
                    {pf.warnings.map((x, i) => (
                      <div key={`w${i}`} className="warn">
                        {x}
                      </div>
                    ))}
                  </div>
                )}

                {brief && (
                  <>
                    <h4>创作方案 · {brief.objective}</h4>
                    <div className="brief-groups">
                      {(['KEEP', 'BORROW', 'REPLACE', 'FORBID'] as const).map((k) => {
                        const items = brief.elements.filter((e) => e.kind === k);
                        if (items.length === 0) return null;
                        const kindMap: Record<'KEEP' | 'BORROW' | 'REPLACE' | 'FORBID', 'ok' | 'info' | 'warn' | 'fail'> = {
                          KEEP: 'ok',
                          BORROW: 'info',
                          REPLACE: 'warn',
                          FORBID: 'fail',
                        };
                        return (
                          <div key={k} className="brief-group">
                            <Badge kind={kindMap[k] ?? 'plain'}>{k}</Badge>
                            <ul>
                              {items.map((e, i) => (
                                <li key={i}>
                                  {e.item} <span className="muted">— {e.reason}</span>
                                </li>
                              ))}
                            </ul>
                          </div>
                        );
                      })}
                    </div>
                    <h4>Prompt 骨架</h4>
                    <pre className="prompt-box">{brief.promptSkeleton}</pre>
                    <h4>质检标准（{brief.qcCriteria.length}）</h4>
                    <ul className="gap-list">
                      {brief.qcCriteria.map((q, i) => (
                        <li key={i}>{q}</li>
                      ))}
                    </ul>
                    {brief.inputGaps.length > 0 && (
                      <>
                        <h4>输入缺口（{brief.inputGaps.length}）</h4>
                        <ul className="gap-list">
                          {brief.inputGaps.map((g, i) => (
                            <li key={i}>{g}</li>
                          ))}
                        </ul>
                      </>
                    )}
                  </>
                )}

                {steps.length > 0 && (
                  <>
                    <h4>工作流执行</h4>
                    <ol className="step-list">
                      {steps.map((s) => (
                        <li key={s.idx}>
                          <Badge kind={STATUS_KIND[s.status] ?? 'plain'}>{s.status}</Badge>
                          <b>{s.name}</b>
                          <span className="muted">{s.detail}</span>
                        </li>
                      ))}
                    </ol>
                  </>
                )}

                {shots.length > 0 && (
                  <>
                    <h4>镜头计划（{shots.length}）</h4>
                    <table className="dna-table">
                      <thead>
                        <tr>
                          <th>#</th>
                          <th>时间</th>
                          <th>用途</th>
                          <th>状态</th>
                          <th>尝试</th>
                        </tr>
                      </thead>
                      <tbody>
                        {shots.map((s) => (
                          <tr key={s.shotId}>
                            <td>{s.idx + 1}</td>
                            <td className="mono">
                              {(s.startMs / 1000).toFixed(1)}–{(s.endMs / 1000).toFixed(1)}s
                            </td>
                            <td>{s.purpose ?? '—'}</td>
                            <td>
                              <Badge kind={STATUS_KIND[s.state] ?? 'plain'}>{s.state}</Badge>
                            </td>
                            <td>{s.attempts}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                    <p className="muted">
                      每个镜头独立生成、独立重试。首轮为 PLANNED/BLOCKED —— 未拿到 Provider 凭证与预算批准前不会产生任何付费调用。
                    </p>
                  </>
                )}

                {!brief && steps.length === 0 && (
                  <Empty>点「生成 Brief」先看方案；点「建立生产任务」把它落成可执行任务与镜头计划。</Empty>
                )}
              </Card>
            </>
          )}
        </div>

        {/* 右：Agent / 适配器 / 成本 */}
        <div className="studio-right">
          <Card title="适配器实况" right={<Badge kind="plain">{matrix.data?.platform ?? '—'}</Badge>}>
            {(matrix.data?.apps ?? []).map((a) => (
              <div key={a.appId} className="adapter-block">
                <div className="adapter-head">
                  <StatusDot state={a.installed ? 'ok' : 'fail'} />
                  <b>{a.label}</b>
                  <Badge kind={a.installPath ? 'ok' : a.installed ? 'warn' : 'fail'}>
                    {a.installPath ? '已定位' : a.installed ? '数据存在·无程序' : '缺失'}
                  </Badge>
                </div>
                <div className="muted mono">{a.version ?? a.installPath ?? '无可执行文件'}</div>
                {a.blockers.map((x, i) => (
                  <div key={i} className="blocker">
                    {x}
                  </div>
                ))}
                <div className="action-list">
                  {a.actions.map((act) => (
                    <div key={act.action} className="action-row">
                      <Badge kind={SUPPORT_KIND[act.support] ?? 'plain'}>{act.support}</Badge>
                      <span className="mono">{act.action}</span>
                    </div>
                  ))}
                </div>
              </div>
            ))}
            {matrix.error && <ErrLine error={matrix.error} />}
          </Card>

          <Card title="成本台账">
            {ledger.data ? (
              <>
                <div className="ledger-list">
                  {ledger.data.lines.map((l) => (
                    <div key={l.label} className="kv">
                      <span>{l.label}</span>
                      <b>{l.value === null ? '未知' : l.value}</b>
                    </div>
                  ))}
                </div>
                {ledger.data.notes.map((n, i) => (
                  <p key={i} className="muted">
                    {n}
                  </p>
                ))}
              </>
            ) : (
              <Empty>暂无台账。</Empty>
            )}
          </Card>
        </div>
      </div>

      <Card title="任务队列" right={<Badge kind="plain">{tasks.data?.length ?? 0}</Badge>}>
        {queue.length === 0 ? (
          <Empty>还没有生产任务。到图片/视频工作台点「建立生产任务」。</Empty>
        ) : (
          <table className="dna-table">
            <thead>
              <tr>
                <th>任务</th>
                <th>类型</th>
                <th>状态</th>
                <th>尝试</th>
                <th>成本</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {queue.map((t) => (
                <tr key={t.taskId} className={activeTaskId === t.taskId ? 'row-active' : ''}>
                  <td className="mono">{t.taskId.slice(0, 18)}</td>
                  <td>{t.workflowType}</td>
                  <td>
                    <Badge kind={STATUS_KIND[t.state] ?? 'plain'}>{t.state}</Badge>
                  </td>
                  <td>{t.attempts}</td>
                  <td>{t.generationCost === null ? '未知' : `$${t.generationCost}`}</td>
                  <td>
                    <Btn
                      sm
                      onClick={async () => {
                        const r = await call<{ task: Task; shots: Shot[] } | null>('creative:getTask', {
                          taskId: t.taskId,
                        });
                        if (r) {
                          setShots(r.shots);
                          setActiveTaskId(t.taskId);
                          setTab(t.workflowType === 'IMAGE' ? 'image' : 'video');
                        }
                      }}
                    >
                      查看
                    </Btn>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        <div className="row-actions">
          <Btn sm onClick={refreshAll}>
            刷新全部
          </Btn>
        </div>
      </Card>
    </div>
  );
}
