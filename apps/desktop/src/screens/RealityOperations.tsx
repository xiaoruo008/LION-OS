/**
 * LOOP32 真实业务中枢：客户、创始人表达、商品实物、差异复核与业务结果。
 * 全部使用业务语言；不向普通用户展示接口、通道或内部技术字段。
 */
import { useCallback, useEffect, useState } from 'react';
import type { OutcomeWork32 } from '../../../../packages/core/src/loop32/contracts.ts';
import { call, type AssetRow, type ProductTruthRow } from '../api.ts';
import { useApp } from '../ctx.tsx';
import { Badge, Btn, Card, Field, useToast } from '../ui.tsx';
import { RealityCapture } from '../components/RealityCapture.tsx';

type Tab = 'customer' | 'founder' | 'product' | 'delta' | 'outcome';
type View = Record<string, unknown>;

const TABS: readonly { key: Tab; label: string }[] = [
  { key: 'customer', label: '客户与品牌' },
  { key: 'founder', label: '创始人表达' },
  { key: 'product', label: '商品与实物' },
  { key: 'delta', label: '差异复核' },
  { key: 'outcome', label: '业务结果' },
];

function text(v: unknown): string {
  return v === null || v === undefined ? '' : String(v);
}

function workLabel(work: OutcomeWork32): string {
  const time = new Date(work.createdAt).toLocaleString();
  const channel = work.channel === 'tiktok' ? 'TikTok' : work.channel;
  return `${time} · ${channel} · ${Math.round(work.durationMs / 1000)} 秒${work.cleanExport ? '' : ' · 待复核'}`;
}

export function RealityOperations() {
  const app = useApp();
  const toast = useToast();
  const [tab, setTab] = useState<Tab>('customer');
  const [customers, setCustomers] = useState<readonly View[]>([]);
  const [brands, setBrands] = useState<readonly View[]>([]);
  const [media, setMedia] = useState<readonly View[]>([]);
  const [assets, setAssets] = useState<readonly AssetRow[]>([]);
  const [product, setProduct] = useState<ProductTruthRow | null>(null);
  const [specimens, setSpecimens] = useState<readonly View[]>([]);
  const [outcomes, setOutcomes] = useState<readonly View[]>([]);
  const [learning, setLearning] = useState<View | null>(null);
  const [delta, setDelta] = useState<View | null>(null);

  const [members, setMembers] = useState<readonly View[]>([]);
  const [grants, setGrants] = useState<readonly View[]>([]);
  const [selectedCustomerId, setSelectedCustomerId] = useState('');
  const [grantUserId, setGrantUserId] = useState('');
  const [bindCustomerId, setBindCustomerId] = useState('');

  const [customerName, setCustomerName] = useState('');
  const [brandName, setBrandName] = useState('');
  const [specimenLabel, setSpecimenLabel] = useState('');
  const [region, setRegion] = useState({ x: 0, y: 0, w: 100, h: 100 });
  const [realAssetId, setRealAssetId] = useState('');
  const [generatedAssetId, setGeneratedAssetId] = useState('');
  const [outcomeMetric, setOutcomeMetric] = useState('已采用');
  const [outcomeValue, setOutcomeValue] = useState('');
  const [outcomeNote, setOutcomeNote] = useState('');
  const [outcomeWorks, setOutcomeWorks] = useState<readonly OutcomeWork32[]>([]);
  const [outcomeExportId, setOutcomeExportId] = useState('');
  const [savingOutcome, setSavingOutcome] = useState(false);

  const refresh = useCallback(async () => {
    if (!app.projectId) return;
    try {
      const [c, b, m, a, p, o, mb] = await Promise.all([
        call<View[]>('customer:list'),
        call<View[]>('brand:list', {}),
        call<View[]>('founder:mediaList', { projectId: app.projectId }),
        call<AssetRow[]>('works:listAssets', { projectId: app.projectId }),
        call<ProductTruthRow | null>('works:getProductTruth', { projectId: app.projectId }),
        call<View[]>('outcome:list', { projectId: app.projectId }),
        call<View[]>('auth:members'),
      ]);
      setCustomers(c);
      setBrands(b);
      setMedia(m);
      setAssets(a);
      setProduct(p);
      setOutcomes(o);
      setMembers(mb);
      setSelectedCustomerId((prev) => prev || (c[0] ? text(c[0].customerId) : ''));
      setRealAssetId((prev) => prev || a[0]?.assetId || '');
      setGeneratedAssetId((prev) => prev || a[1]?.assetId || '');
      if (p) {
        setSpecimens(await call<View[]>('specimen:list', { skuId: p.skuId }));
      }
    } catch (error) {
      toast('err', error instanceof Error ? error.message : String(error));
    }
  }, [app.projectId, toast]);

  useEffect(() => { void refresh(); }, [refresh]);

  useEffect(() => {
    setOutcomeWorks([]);
    setOutcomeExportId('');
    if (tab !== 'outcome' || !app.projectId) return;
    let current = true;
    void call<readonly OutcomeWork32[]>('outcome:listWorks', { projectId: app.projectId })
      .then(works => { if (current) setOutcomeWorks(works); })
      .catch(error => { if (current) toast('err', error instanceof Error ? error.message : String(error)); });
    return () => { current = false; };
  }, [app.projectId, tab, toast]);

  useEffect(() => {
    if (!selectedCustomerId) { setGrants([]); return; }
    void call<View[]>('customer:grants', { customerId: selectedCustomerId })
      .then(setGrants)
      .catch((error) => toast('err', error instanceof Error ? error.message : String(error)));
  }, [selectedCustomerId, toast]);

  const addCustomer = useCallback(async () => {
    if (!customerName.trim()) return;
    try {
      await call('customer:create', { name: customerName.trim(), market: 'US' });
      setCustomerName('');
      toast('ok', '客户已建立');
      void refresh();
    } catch (error) { toast('err', error instanceof Error ? error.message : String(error)); }
  }, [customerName, refresh, toast]);

  const addBrand = useCallback(async () => {
    const customerId = customers[0] ? text(customers[0].customerId) : '';
    if (!brandName.trim() || !customerId) return;
    try {
      await call('brand:create', { customerId, brandName: brandName.trim(), notes: null });
      setBrandName('');
      toast('ok', '品牌已建立');
      void refresh();
    } catch (error) { toast('err', error instanceof Error ? error.message : String(error)); }
  }, [brandName, customers, refresh, toast]);

  const grantMember = useCallback(async () => {
    if (!selectedCustomerId || !grantUserId) return;
    try {
      await call('customer:grant', {
        customerId: selectedCustomerId, userId: grantUserId, permission: 'WRITE',
      });
      toast('ok', '成员已获得该客户的访问权限');
      setGrants(await call<View[]>('customer:grants', { customerId: selectedCustomerId }));
    } catch (error) { toast('err', error instanceof Error ? error.message : String(error)); }
  }, [selectedCustomerId, grantUserId, toast]);

  const revokeGrant = useCallback(async (userId: string) => {
    if (!selectedCustomerId || !userId) return;
    try {
      await call('customer:revoke', { customerId: selectedCustomerId, userId });
      toast('ok', '已撤销该成员的访问权限');
      setGrants(await call<View[]>('customer:grants', { customerId: selectedCustomerId }));
    } catch (error) { toast('err', error instanceof Error ? error.message : String(error)); }
  }, [selectedCustomerId, toast]);

  const bindProject = useCallback(async () => {
    if (!app.projectId) return;
    try {
      await call('project:bindCustomer', {
        projectId: app.projectId, customerId: bindCustomerId || null,
      });
      toast('ok', bindCustomerId ? '当前项目已归属该客户' : '已解除当前项目的客户归属');
      void refresh();
    } catch (error) { toast('err', error instanceof Error ? error.message : String(error)); }
  }, [app.projectId, bindCustomerId, refresh, toast]);

  const importMedia = useCallback(async (kind: 'IMAGE' | 'VIDEO' | 'AUDIO') => {
    if (!app.projectId) return;
    try {
      const picked = await call<{ path: string | null }>('system:pickFile', {
        filters: kind === 'IMAGE'
          ? [{ name: '图片', extensions: ['png', 'jpg', 'jpeg', 'webp'] }]
          : kind === 'VIDEO'
            ? [{ name: '视频', extensions: ['mp4', 'mov', 'mkv', 'webm'] }]
            : [{ name: '音频', extensions: ['wav', 'mp3', 'm4a'] }],
      });
      if (!picked.path) return;
      await call('founder:media', {
        projectId: app.projectId,
        skuId: product?.skuId ?? null,
        mediaKind: kind,
        sourceCategory: 'ORIGINAL_CAPTURE',
        relPath: '',
        sha256: '',
        bytes: 0,
        width: null,
        height: null,
        durationMs: null,
        transcript: null,
        note: `${kind} 原始素材`,
        absPath: picked.path,
      });
      toast('ok', '素材已保存并关联当前项目');
      void refresh();
    } catch (error) { toast('err', error instanceof Error ? error.message : String(error)); }
  }, [app.projectId, product, refresh, toast]);

  const addRegion = useCallback(async () => {
    const mediaId = media[0] ? text(media[0].mediaId) : '';
    if (!mediaId) return;
    try {
      await call('founder:region', {
        mediaId, ...region, sourceW: 1920, sourceH: 1080, note: '创始人圈选的真实特征区域',
      });
      toast('ok', '圈选已保存');
    } catch (error) { toast('err', error instanceof Error ? error.message : String(error)); }
  }, [media, region, toast]);

  const addSpecimen = useCallback(async () => {
    if (!app.projectId || !product || !specimenLabel.trim()) return;
    try {
      await call('specimen:create', { skuId: product.skuId, label: specimenLabel.trim(), notes: null });
      setSpecimenLabel('');
      toast('ok', '实物档案已建立');
      void refresh();
    } catch (error) { toast('err', error instanceof Error ? error.message : String(error)); }
  }, [app.projectId, product, specimenLabel, refresh, toast]);

  const runDelta = useCallback(async () => {
    if (!app.projectId || !realAssetId || !generatedAssetId) return;
    try {
      const result = await call<View>('delta:run', {
        projectId: app.projectId, realAssetId, generatedAssetId, note: '产品内差异复核',
      });
      setDelta(result);
      toast(result.ok ? 'ok' : 'err', result.ok ? '复核完成，等待人工判断' : text(result.note));
    } catch (error) { toast('err', error instanceof Error ? error.message : String(error)); }
  }, [app.projectId, realAssetId, generatedAssetId, toast]);

  const loadLearning = useCallback(async () => {
    if (!app.projectId || !product) return;
    try {
      setLearning(await call<View>('learning:bundle', { projectId: app.projectId, skuId: product.skuId }));
      toast('ok', '已读取本次生产规则');
    } catch (error) { toast('err', error instanceof Error ? error.message : String(error)); }
  }, [app.projectId, product, toast]);

  const addOutcome = useCallback(async () => {
    if (!app.projectId || !outcomeMetric.trim() || savingOutcome) return;
    const value = outcomeValue.trim() ? Number(outcomeValue) : null;
    if (value !== null && !Number.isFinite(value)) {
      toast('err', '请输入有效数值，或留空。');
      return;
    }
    setSavingOutcome(true);
    try {
      await call('outcome:create', {
        projectId: app.projectId,
        exportId: outcomeExportId || null,
        metric: outcomeMetric,
        value,
        measuredAt: new Date().toISOString(),
        note: outcomeNote.trim() || '人工录入',
        source: '人工录入',
      });
      setOutcomeValue('');
      setOutcomeNote('');
      toast('ok', '真实结果已记录');
      void refresh();
    } catch (error) { toast('err', error instanceof Error ? error.message : String(error)); }
    finally { setSavingOutcome(false); }
  }, [app.projectId, outcomeExportId, outcomeMetric, outcomeValue, outcomeNote, refresh, savingOutcome, toast]);

  if (!app.projectId) {
    return <Card title="真实业务中枢"><div className="note">请先选择或创建一个项目。</div></Card>;
  }

  return (
    <div>
      <Card title="真实业务中枢" right={<Badge kind="info">LOOP32</Badge>}>
        <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
          {TABS.map((item) => (
            <Btn key={item.key} kind={tab === item.key ? 'primary' : 'ghost'} onClick={() => setTab(item.key)}>
              {item.label}
            </Btn>
          ))}
        </div>
      </Card>

      {tab === 'customer' && (
        <Card title="客户与品牌">
          <div className="row" style={{ gap: 8 }}>
            <Field label="客户名称"><input value={customerName} onChange={(e) => setCustomerName(e.target.value)} /></Field>
            <Btn kind="primary" onClick={() => void addCustomer()}>建立客户</Btn>
          </div>
          <div className="row" style={{ gap: 8, marginTop: 10 }}>
            <Field label="品牌名称"><input value={brandName} onChange={(e) => setBrandName(e.target.value)} /></Field>
            <Btn onClick={() => void addBrand()} disabled={customers.length === 0}>建立品牌</Btn>
          </div>
          <div className="note" style={{ marginTop: 12 }}>
            已建立客户 {customers.length} 个，品牌 {brands.length} 个。不同工作区的数据互不可见；
            新建客户默认仅创建者可见，需单独授权给团队成员。
          </div>
          <ul style={{ lineHeight: 1.8 }}>
            {customers.map((c) => <li key={text(c.customerId)}>{text(c.name)}</li>)}
          </ul>
        </Card>
      )}

      {tab === 'customer' && (
        <Card title="客户访问授权">
          <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
            <Field label="客户">
              <select value={selectedCustomerId} onChange={(e) => setSelectedCustomerId(e.target.value)}>
                {customers.length === 0 && <option value="">暂无客户</option>}
                {customers.map((c) => (
                  <option key={text(c.customerId)} value={text(c.customerId)}>{text(c.name)}</option>
                ))}
              </select>
            </Field>
            <Field label="团队成员">
              <select value={grantUserId} onChange={(e) => setGrantUserId(e.target.value)}>
                <option value="">请选择成员</option>
                {members.map((m) => (
                  <option key={text(m.userId)} value={text(m.userId)}>
                    {text(m.displayName)}（{text(m.role)}）
                  </option>
                ))}
              </select>
            </Field>
            <Btn kind="primary" onClick={() => void grantMember()} disabled={!selectedCustomerId || !grantUserId}>
              授权可编辑
            </Btn>
          </div>
          <div className="note" style={{ marginTop: 10 }}>
            未获授权的成员即使在同一工作区，也看不到该客户的品牌、商品、真实素材与业务结果。
          </div>
          <div className="row" style={{ gap: 8, marginTop: 12, flexWrap: 'wrap' }}>
            <Field label="当前项目归属客户">
              <select value={bindCustomerId} onChange={(e) => setBindCustomerId(e.target.value)}>
                <option value="">未归属（仅所有者可见）</option>
                {customers.map((c) => (
                  <option key={text(c.customerId)} value={text(c.customerId)}>{text(c.name)}</option>
                ))}
              </select>
            </Field>
            <Btn onClick={() => void bindProject()} disabled={!app.projectId}>应用到当前项目</Btn>
          </div>
          <div className="note" style={{ marginTop: 8 }}>
            未归属客户的历史项目仅所有者可见；归属后，该客户下的项目、商品、素材与结果才按授权开放。
          </div>
          <ul style={{ lineHeight: 1.8 }}>
            {grants.length === 0 && <li>暂无额外授权</li>}
            {grants.map((g) => (
              <li key={text(g.aclId)}>
                {text(g.displayName)} · {text(g.permission)}{' '}
                <Btn kind="ghost" onClick={() => void revokeGrant(text(g.userId))}>撤销</Btn>
              </li>
            ))}
          </ul>
        </Card>
      )}

      {tab === 'founder' && (
        <>
          <RealityCapture />
          <Card title="真实素材与圈选">
            <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
              <Btn onClick={() => void importMedia('IMAGE')}>上传图片</Btn>
              <Btn onClick={() => void importMedia('VIDEO')}>上传视频</Btn>
              <Btn onClick={() => void importMedia('AUDIO')}>上传语音</Btn>
            </div>
            <div className="note" style={{ marginTop: 10 }}>已保存素材 {media.length} 件。</div>
            <div className="row" style={{ gap: 6, marginTop: 8, flexWrap: 'wrap' }}>
              {(['x', 'y', 'w', 'h'] as const).map((k) => (
                <label key={k}>{k.toUpperCase()} <input style={{ width: 70 }} type="number" value={region[k]} onChange={(e) => setRegion({ ...region, [k]: Number(e.target.value) })} /></label>
              ))}
              <Btn onClick={() => void addRegion()} disabled={media.length === 0}>保存圈选</Btn>
            </div>
          </Card>
        </>
      )}

      {tab === 'product' && (
        <Card title="商品标准与单件实物">
          <div className="note">当前商品：{product ? `${product.name}（${product.skuCode}）` : '尚未建立商品资料'}</div>
          <div className="row" style={{ gap: 8, marginTop: 10 }}>
            <Field label="实物标签"><input value={specimenLabel} onChange={(e) => setSpecimenLabel(e.target.value)} /></Field>
            <Btn kind="primary" onClick={() => void addSpecimen()} disabled={!product}>建立实物档案</Btn>
            <Btn onClick={() => void loadLearning()} disabled={!product}>读取生产规则</Btn>
          </div>
          <ul style={{ lineHeight: 1.8 }}>
            {specimens.map((s) => <li key={text(s.specimenId)}>{text(s.label)}（单件实物，不自动变成商品标准）</li>)}
          </ul>
          {learning && (
            <div className="note" style={{ marginTop: 10 }}>
              本次生产将保留真实商品主体像素，执行强制差异复核；可用规则 {Array.isArray(learning.rules) ? learning.rules.length : 0} 条。
            </div>
          )}
        </Card>
      )}

      {tab === 'delta' && (
        <Card title="差异复核">
          <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
            <Field label="真实参考">
              <select value={realAssetId} onChange={(e) => setRealAssetId(e.target.value)}>
                {assets.map((a) => <option key={a.assetId} value={a.assetId}>{a.role ?? a.assetId}</option>)}
              </select>
            </Field>
            <Field label="生成结果">
              <select value={generatedAssetId} onChange={(e) => setGeneratedAssetId(e.target.value)}>
                {assets.map((a) => <option key={a.assetId} value={a.assetId}>{a.role ?? a.assetId}</option>)}
              </select>
            </Field>
            <Btn kind="primary" onClick={() => void runDelta()}>开始复核</Btn>
          </div>
          {delta && (
            <div className="note" style={{ marginTop: 12 }}>
              {text(delta.note)} · 差异均值 {delta.meanAbsDiff === null ? '未测得' : text(delta.meanAbsDiff)}
            </div>
          )}
        </Card>
      )}

      {tab === 'outcome' && (
        <Card title="业务结果">
          <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
            <Field label="关联作品">
              <select value={outcomeExportId} onChange={(e) => setOutcomeExportId(e.target.value)}>
                <option value="">项目整体</option>
                {outcomeWorks.map(work => <option key={work.exportId} value={work.exportId}>{workLabel(work)}</option>)}
              </select>
            </Field>
            <Field label="结果类型">
              <select value={outcomeMetric} onChange={(e) => setOutcomeMetric(e.target.value)}>
                {['已采用', '已发布', '播放量', '曝光量', '点击', '互动', '询盘', '转化', '订单', '收入'].map((m) => <option key={m}>{m}</option>)}
              </select>
            </Field>
            <Field label="数值（无真实数据可留空）"><input value={outcomeValue} onChange={(e) => setOutcomeValue(e.target.value)} /></Field>
            <Field label="说明"><input value={outcomeNote} onChange={(e) => setOutcomeNote(e.target.value)} /></Field>
            <Btn kind="primary" disabled={savingOutcome} onClick={() => void addOutcome()}>记录结果</Btn>
          </div>
          <ul style={{ lineHeight: 1.8 }}>
            {outcomes.filter(o => o.projectId === app.projectId).map((o) => {
              const work = outcomeWorks.find(candidate => candidate.exportId === o.exportId);
              const scope = work ? workLabel(work) : o.exportId ? '作品版本' : '项目整体';
              return <li key={text(o.outcomeId)}>{text(o.metric)}：{o.value === null ? '未填写' : text(o.value)} · {scope} · {text(o.note)}</li>;
            })}
          </ul>
        </Card>
      )}
    </div>
  );
}
