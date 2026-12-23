import { useCallback, useEffect, useMemo, useState } from 'react';
import { call, type ProductSkuView } from '../api.ts';
import { Badge, Btn, Card, Empty, ErrLine, Field, useToast } from '../ui.tsx';
import { useApp } from '../ctx.tsx';

interface AuditResult {
  baseUrl: string;
  checkedAt: string;
  credential: { present: boolean; envName: string | null; fingerprint: string | null; length: number | null; scanned: string[] };
  reachability: { url: string; status: number; ms: number; error: string | null };
  auth: { mode: string; endpoint: string; status: number; message: string | null; requestId: string | null; verdict: string };
  models: { modelId: string; listedByAccount: boolean; source: string; note: string }[];
  price: { amount: number | null; currency: string | null; verified: boolean; source: string; blocker: string };
  paidSpend: number;
}

interface ClipRow {
  label: string;
  durationSec: number;
  sha256: string | null;
  bytes: number | null;
  width: number | null;
  height: number | null;
  fps: number | null;
  absPath: string;
}

interface ImageRow {
  label: string;
  sha256: string | null;
  absPath: string;
  assetId: string;
}

interface PrepareResult {
  reference: { refId: string; sourceUrl: string; durationMs: number | null; localAssetId: string | null } | null;
  clipDetail: ClipRow[];
  imageDetail: ImageRow[];
  request: Record<string, unknown> | null;
  issues: string[];
  warnings: string[];
  totals: { clipCount: number; clipDurationSec: number; imageCount: number };
  assetResolution: 'RESOLVED' | 'UNRESOLVED';
  gate: {
    canSubmit: boolean;
    credential: string;
    priceVerified: boolean;
    budgetApproved: boolean;
    requestValid: boolean;
    blockers: string[];
  };
  modelId: string;
  generationApproval: {
    contractId: string;
    decision: string;
    reason: string;
    promptHash: string;
    finalPrompt: string;
    submitAllowed: boolean;
    scope: { tenantId: string; productId: string; variantId: string | null; skuSource: string };
    memorySummary?: { facts: number; confirmed: number; contradicted: number; unknownBlockers: number; defectRules: number };
  } | null;
  scopeError: string | null;
}

interface SubmitResult {
  submitted: boolean;
  taskId: string | null;
  status: number;
  requestId: string | null;
  error: string | null;
  gate: PrepareResult['gate'];
  requestIdDb?: string;
}

const VERDICT_KIND: Record<string, 'ok' | 'warn' | 'fail' | 'info' | 'plain'> = {
  AUTHORIZED: 'ok',
  UNAUTHORIZED: 'fail',
  INVALID_TOKEN: 'fail',
  NETWORK_ERROR: 'fail',
  UNKNOWN: 'warn',
};

export function SeedanceStudio() {
  const app = useApp();
  const toast = useToast();
  const [audit, setAudit] = useState<AuditResult | null>(null);
  const [auditErr, setAuditErr] = useState<string | null>(null);
  const [auditing, setAuditing] = useState(false);
  const [prep, setPrep] = useState<PrepareResult | null>(null);
  const [prepErr, setPrepErr] = useState<string | null>(null);
  const [draft, setDraft] = useState<Record<string, unknown> | null>(null);
  const [draftText, setDraftText] = useState<string>('');
  const [submit, setSubmit] = useState<SubmitResult | null>(null);
  const [busy, setBusy] = useState(false);
  const [skus, setSkus] = useState<ProductSkuView[]>([]);
  const [selectedSku, setSelectedSku] = useState<string | null>(null);
  const [skuErr, setSkuErr] = useState<string | null>(null);
  const [skuImage, setSkuImage] = useState<string | null>(null);

  const skuKey = (projectId: string): string => `lionos:pi-gate:sku:${projectId}`;

  // 项目切换：SKU 列表来自真实 Authority；只允许恢复已保存的合法 SKU，不默认选第一个。
  useEffect(() => {
    setPrep(null);
    setDraft(null);
    setDraftText('');
    setSubmit(null);
    setSkus([]);
    setSelectedSku(null);
    setSkuErr(null);
    const projectId = app.projectId;
    if (!projectId) return;
    void call<ProductSkuView[]>('works:listProductSkus', { projectId })
      .then((rows) => {
        setSkus(rows);
        const saved = localStorage.getItem(skuKey(projectId));
        setSelectedSku(saved && rows.some((s) => s.skuId === saved) ? saved : null);
      })
      .catch((e) => setSkuErr(e instanceof Error ? e.message : String(e)));
  }, [app.projectId]);

  // SKU 切换：旧审核回执立即失效，必须重新 prepare；只持久化 SKU，不持久化审核状态。
  useEffect(() => {
    setPrep(null);
    setDraft(null);
    setDraftText('');
    setSubmit(null);
    if (!app.projectId || !selectedSku) return;
    localStorage.setItem(skuKey(app.projectId), selectedSku);
  }, [app.projectId, selectedSku]);

  useEffect(() => {
    const hit = skus.find((s) => s.skuId === selectedSku);
    if (!hit?.imageAssetId) {
      setSkuImage(null);
      return;
    }
    void call<{ absPath: string }>('asset:abs', { assetId: hit.imageAssetId })
      .then((r) => setSkuImage(`file:///${encodeURI(r.absPath.replace(/\\/g, '/'))}`))
      .catch(() => setSkuImage(null));
  }, [selectedSku, skus]);

  const selectedSkuLabel = useMemo(
    () => skus.find((s) => s.skuId === selectedSku)?.name ?? null,
    [skus, selectedSku],
  );

  const runAudit = useCallback(async () => {
    setAuditing(true);
    setAuditErr(null);
    try {
      const r = await call<AuditResult>('moyu:audit');
      setAudit(r);
    } catch (e) {
      setAuditErr(e instanceof Error ? e.message : String(e));
    } finally {
      setAuditing(false);
    }
  }, []);

  useEffect(() => {
    void runAudit();
  }, [runAudit]);

  const runPrepare = async (): Promise<void> => {
    if (!app.projectId || !selectedSku) {
      toast('warn', '请先选择产品规格');
      return;
    }
    setBusy(true);
    setPrepErr(null);
    setSubmit(null);
    try {
      const r = await call<PrepareResult>('moyu:prepare', {
        projectId: app.projectId,
        durationSec: 15,
        skuId: selectedSku,
        tenantId: app.customerId ?? null,
      });
      setPrep(r);
      setDraft(r.request);
      setDraftText(r.request ? JSON.stringify(r.request, null, 2) : '');
      toast(r.issues.length === 0 ? 'info' : 'warn', r.issues.length === 0 ? '请求体已组装，可提交' : `请求体有 ${r.issues.length} 项未满足`);
    } catch (e) {
      setPrepErr(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const runSubmit = async (): Promise<void> => {
    if (!app.projectId || !prep || !selectedSku) return;
    if (prep.generationApproval?.scope.variantId !== selectedSku) {
      toast('err', '当前 SKU 与审核回执不一致，请重新准备');
      return;
    }
    let body: Record<string, unknown> | null = prep.request;
    try {
      const parsed = JSON.parse(draftText) as unknown;
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('请求体必须是 JSON 对象');
      body = parsed as Record<string, unknown>;
    } catch (e) {
      toast('err', `请求体不是合法 JSON：${e instanceof Error ? e.message : String(e)}`);
      return;
    }
    setBusy(true);
    try {
      const r = await call<SubmitResult>('moyu:submit', {
        projectId: app.projectId,
        body,
        requestValid: prep.issues.length === 0,
        contractId: prep.generationApproval?.contractId ?? null,
        tenantId: prep.generationApproval?.scope.tenantId ?? null,
        skuId: prep.generationApproval?.scope.variantId ?? null,
      });
      setSubmit(r);
      toast(r.submitted ? 'ok' : 'err', r.submitted ? `已提交 task ${r.taskId}` : `未提交：${r.error ?? '见闸门'}`);
    } catch (e) {
      toast('err', e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const gate = submit?.gate ?? prep?.gate ?? null;
  const canSubmit = Boolean(
    gate?.canSubmit &&
    prep?.request &&
    prep.generationApproval?.submitAllowed &&
    prep.generationApproval.scope.variantId === selectedSku,
  );

  const blockers = useMemo(() => (gate ? gate.blockers : ['尚未组装请求']), [gate]);

  if (!app.projectId) {
    return (
      <Card title="Seedance Studio">
        <Empty>该模块需要项目上下文。请先在顶部选择一个项目。</Empty>
      </Card>
    );
  }

  return (
    <div className="col" style={{ gap: 12 }}>
      {/* ---------------------------------------------------------------- */}
      <Card
        title="产品规格"
        right={
          <Badge kind={selectedSku ? 'ok' : 'warn'}>
            {selectedSku ? '已选择规格' : '请选择产品规格'}
          </Badge>
        }
      >
        <ErrLine error={skuErr} />
        {skus.length === 0 ? (
          <Empty>当前项目没有可用的产品规格。产品事实来自 Works 真实记录。</Empty>
        ) : (
          <div className="col" style={{ gap: 8 }}>
            <div className="row" style={{ gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
              <span>产品规格</span>
              <select
                className="ds-select"
                data-testid="sku-select"
                value={selectedSku ?? ''}
                onChange={(e) => setSelectedSku(e.target.value || null)}
                style={{ minWidth: 320 }}
              >
                <option value="">— 请选择产品规格 —</option>
                {skus.map((s) => (
                  <option key={s.skuId} value={s.skuId} data-sku-id={s.skuId}>
                    {s.name} · {s.skuCode}
                  </option>
                ))}
              </select>
              {skuImage && <img src={skuImage} alt={selectedSkuLabel ?? '商品图'} style={{ width: 56, height: 56, objectFit: 'cover' }} />}
            </div>
            <div className="note" data-testid="sku-state">
              {selectedSku ? `已选择：${selectedSkuLabel ?? selectedSku}` : '尚未选择 SKU。多规格产品必须明确选择后才能准备生成。'}
            </div>
            {!selectedSku && <div className="err" data-testid="sku-required">请选择产品规格。</div>}
          </div>
        )}
      </Card>

      {/* ---------------------------------------------------------------- */}
      <Card
        title="Moyu 凭证与能力审计"
        right={
          <div className="row" style={{ gap: 6 }}>
            {audit && <Badge kind={VERDICT_KIND[audit.auth.verdict] ?? 'plain'}>{audit.auth.verdict}</Badge>}
            <Btn sm kind="ghost" onClick={() => void runAudit()} disabled={auditing}>
              {auditing ? '探测中…' : '重新审计'}
            </Btn>
          </div>
        }
      >
        <ErrLine error={auditErr} />
        {!audit ? (
          <Empty>{auditing ? '正在向 Moyu 发起真实探测…' : '尚未审计。'}</Empty>
        ) : (
          <div className="col" style={{ gap: 8 }}>
            <table>
              <tbody>
                <tr>
                  <td style={{ width: 160 }}>Base URL</td>
                  <td className="mono">{audit.baseUrl}</td>
                  <td><Badge kind={audit.reachability.status > 0 ? 'ok' : 'fail'}>HTTP {audit.reachability.status || 'ERR'}</Badge></td>
                </tr>
                <tr>
                  <td>凭证</td>
                  <td className="mono">
                    {audit.credential.present
                      ? `${audit.credential.envName} · len ${audit.credential.length} · fp ${audit.credential.fingerprint}`
                      : `未配置（已扫描 ${audit.credential.scanned.join(' / ')}）`}
                  </td>
                  <td><Badge kind={audit.credential.present ? 'ok' : 'fail'}>{audit.credential.present ? 'CONFIGURED' : 'NOT_CONFIGURED'}</Badge></td>
                </tr>
                <tr>
                  <td>鉴权探测</td>
                  <td className="mono" style={{ fontSize: 11 }}>
                    {audit.auth.mode} → HTTP {audit.auth.status}
                    {audit.auth.message ? ` · ${audit.auth.message}` : ''}
                  </td>
                  <td><Badge kind={VERDICT_KIND[audit.auth.verdict] ?? 'plain'}>{audit.auth.verdict}</Badge></td>
                </tr>
                {audit.models.map((m) => (
                  <tr key={m.modelId}>
                    <td>模型</td>
                    <td className="mono" style={{ fontSize: 11 }}>{m.modelId}</td>
                    <td><Badge kind={m.listedByAccount ? 'ok' : 'warn'}>{m.source === 'NOT_PROBED' ? 'NOT_PROBED' : m.listedByAccount ? 'LISTED' : 'NOT_LISTED'}</Badge></td>
                  </tr>
                ))}
                <tr>
                  <td>单价</td>
                  <td className="mono" style={{ fontSize: 11 }}>{audit.price.blocker}</td>
                  <td><Badge kind="warn">{audit.price.verified ? 'VERIFIED' : 'UNVERIFIED'}</Badge></td>
                </tr>
                <tr>
                  <td>本轮已花费</td>
                  <td className="mono">${audit.paidSpend.toFixed(2)}</td>
                  <td><Badge kind="plain">{audit.checkedAt.slice(11, 19)}</Badge></td>
                </tr>
              </tbody>
            </table>
            <div className="note">
              凭证只在主进程读取环境变量，永远不进入渲染进程、不写日志、不进报告。携带令牌的探测只读取模型列表，不发起任何生成。
            </div>
          </div>
        )}
      </Card>

      {/* ---------------------------------------------------------------- */}
      <Card
        title="Reference Video Panel — 参考视频"
        right={
          <Btn sm kind="ghost" onClick={() => void runPrepare()} disabled={busy || !selectedSku} testId="prepare-btn">
            {busy ? '处理中…' : selectedSku ? '组装请求体' : '请先选择规格'}
          </Btn>
        }
      >
        <ErrLine error={prepErr} />
        {!prep ? (
          <Empty>点「组装请求体」读取本项目已入库的 TikTok 参考与商品图。</Empty>
        ) : (
          <div className="col" style={{ gap: 8 }}>
            {prep.reference ? (
              <table>
                <tbody>
                  <tr><td style={{ width: 160 }}>原始链接</td><td className="mono" style={{ fontSize: 11 }}>{prep.reference.sourceUrl}</td></tr>
                  <tr><td>公开时长</td><td className="mono">{prep.reference.durationMs ? `${prep.reference.durationMs / 1000}s` : 'UNAVAILABLE'}</td></tr>
                  <tr><td>入库引用</td><td className="mono" style={{ fontSize: 11 }}>{prep.reference.refId}</td></tr>
                </tbody>
              </table>
            ) : (
              <Empty>本项目没有 TikTok 参考记录。</Empty>
            )}
            <div className="row" style={{ gap: 6 }}>
              <Badge kind={prep.clipDetail.length >= 1 ? 'ok' : 'fail'}>参考片段 {prep.clipDetail.length} 段</Badge>
              <Badge kind="plain">总时长 {prep.totals.clipDurationSec}s</Badge>
              <Badge kind={prep.assetResolution === 'RESOLVED' ? 'ok' : 'fail'}>{prep.assetResolution}</Badge>
            </div>
            {prep.clipDetail.length === 0 ? (
              <div className="err">
                没有可用的参考片段：Works 里不存在 role=REFERENCE_CLIP 的视频素材。原片未取得时，Seedance reference 任务无法成立。
              </div>
            ) : (
              <table>
                <thead><tr><th>片段</th><th>时长</th><th>分辨率</th><th>fps</th><th>字节</th><th>SHA256</th></tr></thead>
                <tbody>
                  {prep.clipDetail.map((c) => (
                    <tr key={c.label}>
                      <td className="mono">{c.label}</td>
                      <td className="mono">{c.durationSec}s</td>
                      <td className="mono">{c.width && c.height ? `${c.width}x${c.height}` : '—'}</td>
                      <td className="mono">{c.fps ?? '—'}</td>
                      <td className="mono">{c.bytes ?? '—'}</td>
                      <td className="mono" style={{ fontSize: 10 }}>{c.sha256 ? c.sha256.slice(0, 16) : '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        )}
      </Card>

      {/* ---------------------------------------------------------------- */}
      <Card title="Product Reference Panel — 商品参考">
        {!prep ? (
          <Empty>与参考视频一起读取。</Empty>
        ) : (
          <div className="col" style={{ gap: 8 }}>
            <div className="row" style={{ gap: 6 }}>
              <Badge kind={prep.imageDetail.length >= 1 ? 'ok' : 'fail'}>商品图 {prep.imageDetail.length} 张</Badge>
              <Badge kind="plain">每张单图输入，不做拼贴</Badge>
            </div>
            <table>
              <thead><tr><th>角色</th><th>资产</th><th>SHA256</th><th>本地路径</th></tr></thead>
              <tbody>
                {prep.imageDetail.map((i) => (
                  <tr key={i.label}>
                    <td><Badge kind="plain">{i.label}</Badge></td>
                    <td className="mono" style={{ fontSize: 10 }}>{i.assetId}</td>
                    <td className="mono" style={{ fontSize: 10 }}>{i.sha256 ? i.sha256.slice(0, 16) : '—'}</td>
                    <td className="mono" style={{ fontSize: 10 }}>{i.absPath.split(/[\\/]/).slice(-2).join('/')}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      {/* ---------------------------------------------------------------- */}
      <Card title="Seedance Generation Panel">
        <div className="col" style={{ gap: 10 }}>
          <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
            <Badge kind="info">{prep?.modelId ?? 'doubao-seedance-2-5-260628'}</Badge>
            <Badge kind="plain">9:16</Badge>
            <Badge kind="plain">15s</Badge>
            <Badge kind="plain">720p</Badge>
            <Badge kind="plain">audio on</Badge>
            <Badge kind={gate?.priceVerified ? 'ok' : 'warn'}>{gate?.priceVerified ? '单价已核实' : '单价未核实'}</Badge>
            <Badge kind={gate?.budgetApproved ? 'ok' : 'warn'}>{gate?.budgetApproved ? '预算已批准' : '无预算批准'}</Badge>
            <Badge kind={canSubmit ? 'ok' : 'fail'}>{canSubmit ? '可提交' : '被闸门拦住'}</Badge>
            {prep?.generationApproval && (
              <Badge kind={prep.generationApproval.submitAllowed ? 'ok' : 'fail'}>
                <span data-testid="approval-status">{prep.generationApproval.decision}</span>
              </Badge>
            )}
          </div>
          {prep?.generationApproval && (
            <div className="note mono" style={{ fontSize: 11 }}
              data-testid="approval-receipt"
              data-contract-id={prep.generationApproval.contractId}
              data-decision={prep.generationApproval.decision}
              data-variant-id={prep.generationApproval.scope.variantId ?? ''}
              data-prompt-hash={prep.generationApproval.promptHash}
              data-facts={String(prep.generationApproval.memorySummary?.facts ?? 0)}
              data-defects={String(prep.generationApproval.memorySummary?.defectRules ?? 0)}
              data-final-prompt={prep.generationApproval.finalPrompt}>
              审核回执 {prep.generationApproval.contractId} · scope {prep.generationApproval.scope.tenantId}/
              {prep.generationApproval.scope.variantId ?? 'PRODUCT_LEVEL'} · prompt hash {prep.generationApproval.promptHash.slice(0, 16)}
              {' · '}产品事实 {prep.generationApproval.memorySummary?.facts ?? 0} 条 / 缺陷规则 {prep.generationApproval.memorySummary?.defectRules ?? 0} 条
            </div>
          )}
          {prep?.scopeError && <div className="err">Scope 解析失败：{prep.scopeError}</div>}
          {prep?.generationApproval && !prep.generationApproval.submitAllowed && (
            <div className="err">Product Judge {prep.generationApproval.decision}：{prep.generationApproval.reason}</div>
          )}

          {prep && prep.issues.length > 0 && (
            <div>
              <div className="note" style={{ marginBottom: 4 }}>请求体未满足项：</div>
              <ul className="mono" style={{ fontSize: 11, margin: 0, paddingLeft: 18 }}>
                {prep.issues.map((i) => <li key={i} style={{ color: 'var(--danger, #d9534f)' }}>{i}</li>)}
              </ul>
            </div>
          )}

          {blockers.length > 0 && (
            <div>
              <div className="note" style={{ marginBottom: 4 }}>提交闸门阻塞：</div>
              <ul className="mono" style={{ fontSize: 11, margin: 0, paddingLeft: 18 }}>
                {blockers.map((b) => <li key={b}>{b}</li>)}
              </ul>
            </div>
          )}

          {draft && (
            <Field label="请求体（真实将要发送的内容；修改 Prompt 后审核回执会失效）">
              <textarea
                className="mono"
                data-testid="request-draft"
                value={draftText}
                onChange={(e) => setDraftText(e.target.value)}
                spellCheck={false}
                style={{ fontSize: 10, minHeight: 220, width: '100%', boxSizing: 'border-box' }}
              />
            </Field>
          )}

          <div className="row" style={{ gap: 8 }}>
            <Btn kind="primary" onClick={() => void runSubmit()} disabled={busy || !canSubmit} testId="submit-btn">
              发起生成
            </Btn>
            <span className="note">
              闸门三相（凭证 / 单价 / 预算）全绿才会真的发请求；否则只落一条 BLOCKED 记录。
            </span>
          </div>

          {submit && (
            <table data-testid="submit-result" data-submitted={String(submit.submitted)}>
              <tbody>
                <tr><td style={{ width: 160 }}>提交结果</td><td><Badge kind={submit.submitted ? 'ok' : 'fail'}>{submit.submitted ? 'SUBMITTED' : 'NOT_SUBMITTED'}</Badge></td></tr>
                <tr><td>HTTP</td><td className="mono">{submit.status || '—'}</td></tr>
                <tr><td>task_id</td><td className="mono">{submit.taskId ?? '—'}</td></tr>
                <tr><td>request id</td><td className="mono" style={{ fontSize: 11 }}>{submit.requestId ?? '—'}</td></tr>
                <tr><td>原因</td><td className="mono" style={{ fontSize: 11 }}>{submit.error ?? '—'}</td></tr>
              </tbody>
            </table>
          )}

          <div className="note">
            HTTP 200 与 task_id 都不等于生成成功。只有真实 MP4 落盘、SHA256 入库、QA 通过，才算这一轮完成。
          </div>
        </div>
      </Card>
    </div>
  );
}
