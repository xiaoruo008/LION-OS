import { useEffect, useState } from 'react';
import { call, type AssetRow, type DownloadedProductImage, type ProductSourceExtract, type ProductTruthRow } from '../api.ts';
import { Badge, Btn, Card, Field, useToast } from '../ui.tsx';
import { useApp } from '../ctx.tsx';
import { RealityCapture } from '../components/RealityCapture.tsx';

interface FormState {
  skuCode: string;
  name: string;
  category: string;
  brand: string;
  model: string;
  visualAssetId: string;
  market: string;
  language: string;
  attributesText: string;
  pointsText: string;
  forbiddenText: string;
  dimensionNote: string;
  materialNote: string;
  provenance: string;
  verified: boolean;
}

const EMPTY: FormState = {
  skuCode: '',
  name: '',
  category: '',
  brand: '',
  model: '',
  visualAssetId: '',
  market: '',
  language: '',
  attributesText: '{}',
  pointsText: '',
  forbiddenText: '',
  dimensionNote: '',
  materialNote: '',
  provenance: '',
  verified: false,
};

export function ProductTruthScreen() {
  const app = useApp();
  const toast = useToast();
  const [form, setForm] = useState<FormState>(EMPTY);
  const [existing, setExisting] = useState<ProductTruthRow | null>(null);
  const [attrError, setAttrError] = useState<string | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [srcUrl, setSrcUrl] = useState(app.navParams?.sourceUrl ?? '');
  const [extract, setExtract] = useState<ProductSourceExtract | null>(null);
  const [extracting, setExtracting] = useState(false);
  const [downloading, setDownloading] = useState(false);
  const [downloaded, setDownloaded] = useState<DownloadedProductImage[]>([]);
  const [projectImages, setProjectImages] = useState<AssetRow[]>([]);

  useEffect(() => {
    if (!app.projectId) { setLoaded(true); return; }
    const projectId = app.projectId;
    let active = true;
    void (async () => {
      try {
        const [t, files] = await Promise.all([
          call<ProductTruthRow | null>('works:getProductTruth', { projectId }),
          call<AssetRow[]>('works:listAssets', { projectId }),
        ]);
        if (!active) return;
        setProjectImages(files.filter(file => file.kind === 'image' && (!file.skuId || file.skuId === t?.skuId)
          && ['workbench_attachment', 'workbench_source', 'PRODUCT_REFERENCE', 'GALLERY'].includes(file.role ?? '')));
        setExisting(t);
        if (t) {
          setForm({
            skuCode: t.skuCode,
            name: t.name,
            category: t.category,
            brand: String(t.attributes.canonical_brand ?? ''),
            model: String(t.attributes.canonical_model ?? ''),
            visualAssetId: '',
            market: t.market,
            language: t.language,
            attributesText: JSON.stringify(t.attributes ?? {}, null, 2),
            pointsText: (t.coreSellingPoints ?? []).join('\n'),
            forbiddenText: (t.forbiddenClaims ?? []).join('\n'),
            dimensionNote: t.dimensionNote ?? '',
            materialNote: t.materialNote ?? '',
            provenance: t.provenance ?? '',
            verified: t.verified === true,
          });
        }
      } catch (e) {
        toast('err', e instanceof Error ? e.message : String(e));
      } finally {
        setLoaded(true);
      }
    })();
    return () => { active = false; };
  }, [app.projectId]); // eslint-disable-line react-hooks/exhaustive-deps

  const set = (k: keyof FormState, v: string | boolean): void => setForm((f) => ({ ...f, [k]: v }));

  /** 用隐藏 Chromium 打开官方商品页，读 JSON-LD / 变体 / 图库 / 规格。 */
  const runExtract = async (): Promise<void> => {
    const url = srcUrl.trim();
    if (!url) { toast('err', '先填官方商品页地址'); return; }
    setExtracting(true);
    setExtract(null);
    try {
      const r = await call<ProductSourceExtract>('product:extractFromUrl', { url });
      setExtract(r);
      toast(r.warnings.length ? 'warn' : 'ok', r.warnings.length ? `已提取，但有 ${r.warnings.length} 项不可用` : '官方页提取完成');
    } catch (e) {
      toast('err', e instanceof Error ? e.message : String(e));
    } finally {
      setExtracting(false);
    }
  };

  /** 把抓到的真实字段灌进表单；抓不到的保持原值，不猜。 */
  const applyExtract = (): void => {
    if (!extract) return;
    const specs = extract.specs ?? {};
    setForm((f) => ({
      ...f,
      name: extract.title ?? f.name,
      skuCode: extract.variants.find((v) => v.sku)?.sku ?? f.skuCode,
      brand: extract.vendor ?? f.brand,
      attributesText: JSON.stringify(specs, null, 2),
      provenance: extract.url,
      verified: false,
    }));
    toast('ok', '已填入表单，请逐项核对后再勾选「已验证」');
  };

  const downloadAll = async (): Promise<void> => {
    if (!app.projectId || !extract) return;
    setDownloading(true);
    const got: DownloadedProductImage[] = [];
    try {
      for (const img of extract.images.slice(0, 12)) {
        const row = await call<DownloadedProductImage>('product:downloadImage', {
          projectId: app.projectId,
          url: img.url,
          role: img.role,
          productId: extract.handle ?? undefined,
        });
        got.push(row);
      }
      setDownloaded(got);
      toast('ok', `已下载 ${got.length} 张到 Works`);
    } catch (e) {
      toast('err', e instanceof Error ? e.message : String(e));
    } finally {
      setDownloading(false);
    }
  };

  const save = async (): Promise<void> => {
    if (!app.projectId) { toast('err', '先选择项目'); return; }
    if (!form.name.trim() || !form.skuCode.trim()) { toast('err', 'SKU 编码与商品名必填'); return; }
    let attrs: Record<string, unknown> = {};
    try {
      attrs = JSON.parse(form.attributesText || '{}') as Record<string, unknown>;
      if (!attrs || typeof attrs !== 'object' || Array.isArray(attrs)) throw new Error('商品属性须为键值对');
      if (form.brand.trim()) attrs.canonical_brand = form.brand.trim();
      if (form.model.trim()) attrs.canonical_model = form.model.trim();
      if (form.brand.trim() || form.model.trim()) attrs.canonical_product_name = form.name.trim();
      if (form.visualAssetId) {
        attrs.visual_reference_asset_ids = JSON.stringify([form.visualAssetId]);
      }
      setAttrError(null);
    } catch (e) {
      setAttrError(`属性 JSON 不合法：${e instanceof Error ? e.message : String(e)}`);
      toast('err', '属性 JSON 解析失败，未保存');
      return;
    }
    try {
      const row = await call<ProductTruthRow>('works:saveProductTruth', {
        skuId: existing?.skuId ?? `sku-${app.projectId}-${Date.now()}`,
        projectId: app.projectId,
        skuCode: form.skuCode.trim(),
        name: form.name.trim(),
        category: form.category.trim(),
        market: form.market.trim().toUpperCase(),
        language: form.language.trim().toLowerCase(),
        attributes: attrs,
        coreSellingPoints: form.pointsText.split('\n').map((s) => s.trim()).filter(Boolean),
        forbiddenClaims: form.forbiddenText.split('\n').map((s) => s.trim()).filter(Boolean),
        dimensionNote: form.dimensionNote.trim() || null,
        materialNote: form.materialNote.trim() || null,
        provenance: form.provenance.trim() || 'UNAVAILABLE',
        verified: form.verified,
      });
      setExisting(row);
      toast('ok', '已保存商品资料');
    } catch (e) {
      toast('err', e instanceof Error ? e.message : String(e));
    }
  };

  if (!app.projectId) return <Card title="商品资料"><div className="note">先在「我的工作」选择项目。</div></Card>;

  return (
    <div className="split">
      <div className="col" style={{ gap: 12 }}>
        <RealityCapture />
        <Card title="从官方商品页提取" right={extract ? <Badge kind={extract.warnings.length ? 'warn' : 'ok'}>{extract.warnings.length ? '部分可用' : '已提取'}</Badge> : null}>
          <div className="row" style={{ gap: 8, alignItems: 'flex-end' }}>
            <div style={{ flex: 1 }}>
              <Field label="官方商品页 URL" hint="只读该页公开内容，不登录、不绕过任何访问控制">
                <input type="text" value={srcUrl} onChange={(e) => setSrcUrl(e.target.value)} placeholder="https://example.com/products/..." />
              </Field>
            </div>
            <Btn kind="primary" onClick={runExtract} disabled={extracting}>{extracting ? '提取中…' : '提取'}</Btn>
          </div>

          {extract && (
            <div className="col" style={{ gap: 8, marginTop: 10 }}>
              <div className="note">
                {extract.title ?? '未读取到商品名称'} · {extract.vendor ?? '—'}
                {extract.priceMin && ` · ${extract.currency ?? ''} ${extract.priceMin}${extract.priceMax && extract.priceMax !== extract.priceMin ? `–${extract.priceMax}` : ''}`}
              </div>
              <div className="note">
                变体 {extract.variants.length} · 图库 {extract.images.length} · 规格 {Object.keys(extract.specs).length} 项 · 评价 {extract.rating ? `${extract.rating.value}★ / ${extract.rating.count} 条 (${extract.rating.source})` : 'UNAVAILABLE'}
              </div>
              {extract.warnings.length > 0 && (
                <ul className="note" style={{ margin: 0, paddingLeft: 16, color: 'var(--warn)' }}>
                  {extract.warnings.map((w) => <li key={w}>{w}</li>)}
                </ul>
              )}
              {Object.keys(extract.specs).length > 0 && (
                <table>
                  <tbody>
                    {Object.entries(extract.specs).slice(0, 14).map(([k, v]) => (
                      <tr key={k}><th>{k}</th><td className="mono">{v}</td></tr>
                    ))}
                  </tbody>
                </table>
              )}
              <div className="row" style={{ gap: 8 }}>
                <Btn onClick={applyExtract}>填入表单</Btn>
                <Btn onClick={downloadAll} disabled={downloading || extract.images.length === 0}>
                  {downloading ? '下载中…' : `下载全部商品图（${Math.min(extract.images.length, 12)}）`}
                </Btn>
                {downloaded.length > 0 && <span className="note">已入 Works：{downloaded.length} 张（含 sha256 溯源）</span>}
              </div>
            </div>
          )}
        </Card>

        <Card
          title="商品事实"
          right={existing ? <Badge kind={existing.verified ? 'ok' : 'warn'}>{existing.verified ? '已验证' : '未验证'}</Badge> : null}
        >
          <div className="grid c2" style={{ gap: 10 }}>
            <Field label="SKU 编码"><input type="text" value={form.skuCode} onChange={(e) => set('skuCode', e.target.value)} /></Field>
            <Field label="商品名称"><input type="text" value={form.name} onChange={(e) => set('name', e.target.value)} /></Field>
            <Field label="品牌"><input type="text" value={form.brand} onChange={e => set('brand', e.target.value)} /></Field>
            <Field label="型号"><input type="text" value={form.model} onChange={e => set('model', e.target.value)} /></Field>
            <Field label="类目"><input type="text" value={form.category} onChange={(e) => set('category', e.target.value)} /></Field>
            <Field label="目标市场（ISO）"><input type="text" value={form.market} onChange={(e) => set('market', e.target.value)} /></Field>
            <Field label="语言"><input type="text" value={form.language} onChange={(e) => set('language', e.target.value)} /></Field>
            <Field label="事实来源" hint="供应链单据、官网或实测报告">
              <input type="text" value={form.provenance} onChange={(e) => set('provenance', e.target.value)} />
            </Field>
          </div>

          <div className="col" style={{ marginTop: 10 }}>
            {projectImages.length > 0 && <Field label="更新商品外观参考">
              <select value={form.visualAssetId} onChange={e => set('visualAssetId', e.target.value)}>
                <option value="">保留现有选择</option>
                {projectImages.map((item, index) => <option value={item.assetId} key={item.assetId}>{`商品图片 ${index + 1} · ${new Date(item.createdAt).toLocaleDateString()}`}</option>)}
              </select>
            </Field>}
            <div className="ds-advanced-only"><Field label="扩展商品属性" hint="只写已确认的事实。">
              <textarea
                rows={6}
                value={form.attributesText}
                onChange={(e) => set('attributesText', e.target.value)}
                style={{ minHeight: 110 }}
              />
            </Field></div>
            {attrError && <div className="err">{attrError}</div>}
            <Field label="核心卖点（每行一条）"><textarea rows={4} value={form.pointsText} onChange={(e) => set('pointsText', e.target.value)} /></Field>
            <Field label="禁止声明（每行一条）" hint="例如：medical cure / 100% UV guaranteed（若无法证实）">
              <textarea rows={3} value={form.forbiddenText} onChange={(e) => set('forbiddenText', e.target.value)} />
            </Field>
            <div className="grid c2" style={{ gap: 10 }}>
              <Field label="尺寸说明"><input type="text" value={form.dimensionNote} onChange={(e) => set('dimensionNote', e.target.value)} /></Field>
              <Field label="材质说明"><input type="text" value={form.materialNote} onChange={(e) => set('materialNote', e.target.value)} /></Field>
            </div>
            <label className="row" style={{ gap: 8 }}>
              <input type="checkbox" checked={form.verified} onChange={(e) => set('verified', e.target.checked)} style={{ width: 'auto' }} />
              <span>我已根据来源核对这些商品事实</span>
            </label>
            <div className="row">
              <Btn kind="primary" onClick={save}>保存商品资料</Btn>
              {loaded && !existing && <span className="note">尚未保存过</span>}
            </div>
          </div>
        </Card>
      </div>

      <div className="col" style={{ gap: 12 }}>
        <Card title="硬规则">
          <ul className="note" style={{ margin: 0, paddingLeft: 16, lineHeight: 1.9 }}>
            <li>未验证的规格不会被模型补写成事实。</li>
            <li>脚本里出现未登记的量化规格，会被真值检查拦下并告警。</li>
            <li>禁止声明一旦出现在文案中，方案会被标记为不可用。</li>
            <li>Provenance 为空时，参数不得用于对外宣传。</li>
          </ul>
        </Card>
        {existing && (
          <Card title="已保存版本">
            <table>
              <tbody>
                <tr><th>SKU</th><td className="mono">{existing.skuCode}</td></tr>
                <tr><th>更新时间</th><td className="mono">{new Date(existing.updatedAt).toLocaleString()}</td></tr>
                <tr><th>卖点</th><td>{existing.coreSellingPoints.length} 条</td></tr>
                <tr><th>禁止声明</th><td>{existing.forbiddenClaims.length} 条</td></tr>
              </tbody>
            </table>
          </Card>
        )}
      </div>
    </div>
  );
}
