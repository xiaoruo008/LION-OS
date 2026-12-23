/** LOOP33 · 商品真实世界档案：SKU 标准与具体实物严格分离，事实必须有证据。 */
import { useCallback, useEffect, useState } from 'react';
import { call } from '../api.ts';
import { useApp } from '../ctx.tsx';

interface ProductTruth {
  skuId: string; skuCode: string; name: string; category: string | null;
  attributes: Record<string, string>; coreSellingPoints: string[];
  forbiddenClaims: string[]; provenance: string; verified: number;
}
interface Specimen { specimenId: string; skuId: string; label: string; notes: string | null }
interface FounderMedia { mediaId: string; mediaKind: string; sha256: string; relPath: string; analysisJson: string | null }
interface Lineage { lineage_id: string; child_asset_id: string; parent_asset_id: string | null; relation: string }

/**
 * 不允许改变的部分来自当前商品事实（coreSellingPoints / attributes），不再写死任何单一行业商品。
 * 没有事实数据时给出空状态提示，绝不编造商品特征。
 */
function immutableFeatures(truth: ProductTruth | null): string[] {
  if (!truth) return [];
  const fromPoints = (truth.coreSellingPoints ?? []).filter((x) => typeof x === 'string' && x.trim());
  const fromAttrs = Object.entries(truth.attributes ?? {})
    .filter(([k, v]) => typeof v === 'string' && v.trim())
    .map(([k, v]) => `${k}：${v}`);
  return [...new Set([...fromPoints, ...fromAttrs])].slice(0, 12);
}
const MEDIA_KIND_LABEL: Record<string, string> = {
  image: '图片', video: '视频', audio: '语音', file: '文件',
  screenshot: '截图', text: '文字', note: '文字',
};

export function ProductRealityProfile() {
  const { projectId, goto } = useApp();
  const [truth, setTruth] = useState<ProductTruth | null>(null);
  const [specimens, setSpecimens] = useState<Specimen[]>([]);
  const [media, setMedia] = useState<FounderMedia[]>([]);
  const [lineage, setLineage] = useState<Lineage[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [analyzing, setAnalyzing] = useState<string | null>(null);
  const [analysis, setAnalysis] = useState<Record<string, unknown> | null>(null);

  const load = useCallback(async () => {
    if (!projectId) return;
    try {
      const [t, s, m, l] = await Promise.all([
        call<ProductTruth | null>('works:getProductTruth', { projectId }).catch(() => null),
        call<Specimen[]>('specimen:list', { skuId: '' }).catch(() => [] as Specimen[]),
        call<FounderMedia[]>('founder:mediaList', { projectId }).catch(() => [] as FounderMedia[]),
        call<Lineage[]>('lineage:list', { assetId: null }).catch(() => [] as Lineage[]),
      ]);
      setTruth(t); setSpecimens(s); setMedia(m); setLineage(l); setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }, [projectId]);

  useEffect(() => { void load(); }, [load]);

  const analyze = useCallback(async (mediaId: string) => {
    setAnalyzing(mediaId); setAnalysis(null);
    try {
      const r = await call<{ ok: boolean; analysis: Record<string, unknown> }>('founder:runAnalysis', { mediaId });
      setAnalysis(r.analysis);
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setAnalyzing(null);
    }
  }, [load]);

  if (!projectId) return <div className="ds-empty"><strong>需要项目上下文</strong>请先在全局上下文条选择项目。</div>;
  if (error) return <div className="ds-alert fail">读取失败：{error} <button className="ds-btn ghost sm" onClick={() => void load()}>重试</button></div>;

  return (
    <div className="ds-page">
      <div className="ds-section">
        <h2 className="ds-section-title">商品真实世界档案</h2>
        <div className="ds-note">SKU 是型号标准，Specimen 是具体实物，两者不能混淆。每条事实都要有真实素材、来源、证据与状态。</div>
      </div>

      <div className="ds-grid ds-grid-2 ds-section">
        <div className="ds-card">
          <h3>型号标准（SKU）</h3>
          {truth ? (
            <table className="ds-table"><tbody>
              <tr><td>名称</td><td>{truth.name}</td></tr>
              <tr><td>型号编码</td><td className="num">{truth.skuCode}</td></tr>
              <tr><td>品类 / 来源</td><td>{truth.category ?? '未填写'} / {truth.provenance}</td></tr>
              <tr><td>状态</td><td><span className={`ds-badge ${truth.verified ? 'ok' : 'warn'}`}>{truth.verified ? '已核实' : '待核实'}</span></td></tr>
              <tr><td>禁止宣称</td><td>{truth.forbiddenClaims?.length ? truth.forbiddenClaims.join('、') : '未登记'}</td></tr>
            </tbody></table>
          ) : <div className="ds-empty"><strong>未登记商品标准</strong>到「商品资料」建立型号标准。</div>}
          <button className="ds-btn ghost sm" onClick={() => goto('products')}>编辑型号标准</button>
        </div>
        <div className="ds-card">
          <h3>具体实物（Specimen）</h3>
          {specimens.length === 0
            ? <div className="ds-empty"><strong>暂无实物档案</strong>单件实物不会自动变成 SKU 标准事实。</div>
            : <table className="ds-table"><thead><tr><th>实物</th><th>所属型号</th><th>备注</th></tr></thead><tbody>
                {specimens.map((s) => <tr key={s.specimenId}><td>{s.label}</td><td className="num">{s.skuId}</td><td>{s.notes ?? '—'}</td></tr>)}
              </tbody></table>}
          <button className="ds-btn ghost sm" onClick={() => goto('reality-ops')}>建立实物档案</button>
        </div>
      </div>

      <div className="ds-card ds-section">
        <h3>不允许改变的部分（来自当前商品事实）</h3>
        <div className="ds-row">
          {immutableFeatures(truth).length > 0
            ? immutableFeatures(truth).map((f) => <span key={f} className="ds-badge warn">{f}</span>)
            : <span className="ds-note">当前商品尚未录入产品事实，无法生成核对清单。请先建立 Product Truth。</span>}
        </div>
        <div className="ds-note" style={{ marginTop: 10 }}>
          这些是核对清单，不是已核实事实；只有关联真实素材并经过人工确认后才可标记为已核实，AI 不会自行升级。
        </div>
      </div>

      <div className="ds-grid ds-grid-2 ds-section">
        <div className="ds-card">
          <h3>创始人真实表达与素材</h3>
          {media.length === 0
            ? <div className="ds-empty"><strong>暂无登记的素材</strong>到「真实业务中枢」上传图片、视频或语音。</div>
            : <table className="ds-table"><thead><tr><th>类型</th><th>摘要</th><th>操作</th></tr></thead><tbody>
                {media.map((m) => (
                  <tr key={m.mediaId}><td>{MEDIA_KIND_LABEL[m.mediaKind] ?? '素材'}</td><td>已登记<span className="ds-advanced ds-diag"> · 指纹 {m.sha256.slice(0, 12)}…</span></td>
                    <td><button className="ds-btn ghost sm" disabled={analyzing === m.mediaId}
                      onClick={() => void analyze(m.mediaId)}>{analyzing === m.mediaId ? '分析中…' : '真实分析'}</button></td></tr>
                ))}
              </tbody></table>}
          {analysis && (
            <div className="ds-alert ok" style={{ marginTop: 10 }}>
              已用本机工具完成分析：{MEDIA_KIND_LABEL[String(analysis.mediaKind ?? '')] ?? '素材'} · 元数据 {analysis.probe ? '已读取' : '不可用'} ·
              代表帧 {analysis.representativeFrame ? '已抽取' : '不可用'} · 语音转写 {analysis.asr ? '已执行' : '未执行'}。
              结果标记为推断，需人工确认。
            </div>
          )}
        </div>
        <div className="ds-card">
          <h3>素材血缘</h3>
          {lineage.length === 0
            ? <div className="ds-empty"><strong>血缘记录不足</strong>无法确认来源时会明确标注来源未确认，原件永不覆盖。</div>
            : <table className="ds-table"><thead><tr><th>衍生素材</th><th>父级</th><th>关系</th></tr></thead><tbody>
                {lineage.slice(0, 10).map((l) => (
                  <tr key={l.lineage_id}><td className="num">{l.child_asset_id.slice(0, 12)}…</td>
                    <td className="num">{l.parent_asset_id ? `${l.parent_asset_id.slice(0, 12)}…` : '来源未确认'}</td>
                    <td>{l.relation}</td></tr>
                ))}
              </tbody></table>}
        </div>
      </div>
    </div>
  );
}
