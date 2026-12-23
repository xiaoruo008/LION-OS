/**
 * 商品视觉创作（LOOP26.2 商品主体保真版）。
 *
 * 业务语言优先：选商品图 -> 选场景 -> 生成 -> 对比 -> 采用 -> 保存。
 * 真实商品由 LION 抠图后原样保留，AI 只创造背景与场景。
 * 所有数据来自主进程真实调用；技术词只在「高级诊断」折叠区。
 */
import { useCallback, useEffect, useState } from 'react';
import { call } from '../api.ts';
import { useApp } from '../ctx.tsx';
import { Badge, Btn, Card, Empty, ErrLine, useAsync } from '../ui.tsx';
import { scenesForCategory, type SceneSuggestion } from '../product-scenes.ts';

// LOOP-IMPERFECTION-01 P3：场景来自商品类目，不再写死车库/户外或某个摩托车商品。
type Scene = string;
const GENERIC_SCENES: SceneSuggestion[] = scenesForCategory(null);

interface FidelityResult {
  ok: boolean; requestId: string; assetId: string | null; absPath: string | null;
  sha256: string | null; scene: string; state: string; error: string | null;
  costCny: number; reused: boolean;
}
interface Job {
  requestId: string; assetId: string | null; prompt: string; state: string;
  createdAt: string; costCny: number; error: string | null;
}

export function VisualCreation() {
  const app = useApp();
  return <ProductScene key={app.projectId??''} projectId={app.projectId??''}/>;
}
function ProductScene({projectId}:{projectId:string}){
  const app=useApp();
  const [skuId,pickSku]=useState(''), [assetId,pickAsset]=useState('');
  const [cut,setCut]=useState<{cutProof:string;maskPreview:string;sourcePreview:string}|null>(null);
  const [confirmed,confirm]=useState(false);
  const clear=()=>{setResult(null);setError(null);setCut(null);confirm(false);};
  const skus=useAsync<{skuId:string;name:string;skuCode:string;verified:boolean;category:string;referenceIds?:string[]}[]>(
    ()=>projectId?call('works:listProductSkus',{projectId}):Promise.resolve([]),[projectId]);
  const assets=useAsync<{assetId:string;role:string;skuId:string|null;kind:string}[]>(
    ()=>projectId?call('works:listAssets',{projectId}):Promise.resolve([]),[projectId]);
  const sku=skus.data?.find(x=>x.skuId===skuId);
  const photos=assets.data?.filter(x=>x.kind.toLowerCase()==='image'&&
    ((x.skuId===skuId&&x.role==='PRODUCT_REFERENCE')||
    ((!x.skuId||x.skuId===skuId)&&x.role==='workbench_attachment'&&sku?.referenceIds?.includes(x.assetId))))??[];

  const [scene, setScene] = useState<Scene>('clean_studio');
  const [, setCategory] = useState<string>('');
  const [scenes, setScenes] = useState<SceneSuggestion[]>(GENERIC_SCENES);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<FidelityResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [showTech, setShowTech] = useState(false);

  const jobs = useAsync<Job[]>(
    () => projectId ? call('comfyui:list', { projectId }) : Promise.resolve([]),
    [projectId, result?.requestId],
  );
  const canGenerate=!!sku?.verified && confirmed && !!cut && photos.some(p=>p.assetId===assetId);
  useEffect(()=>{
    const cat=sku?.category??'';
    setCategory(cat);
    const list=scenesForCategory(cat);
    setScenes(list);setScene(list[0]?.key??'clean_studio');
  },[skuId,sku?.category]);
  async function preview(){
    clear();setBusy(true);
    try{
      const x=await call<{cutProof:string;maskPreview:string;sourcePreview:string}>('comfyui:fidelity',{projectId,skuId,assetId,scene,preview:true});
      if(!x.cutProof||!x.maskPreview||!x.sourcePreview)throw Error('无法核对商品。');
      setCut(x);
    }catch(e){setError(String(e));}finally{setBusy(false);}
  }
  const doGenerate = useCallback(async () => {
    if (!canGenerate) return;
    setBusy(true); setError(null); setResult(null);
    try {
      const r = await call<FidelityResult>('comfyui:fidelity', {projectId,skuId,assetId,scene,confirmedCut:cut?.cutProof});
      setResult(r);
      if (r.ok) {
        // LOOP38：做好了一件事就告诉伴侣，客户不用守在页面上看状态。
        void call('companion:notify', {
          kind: 'done',
          title: '场景图片做好了',
          detail: r.absPath ? '图片已生成，可以打开看看效果，不满意告诉我哪里不对。' : '图片已生成，去商品图片页查看。',
          assetPath: r.absPath ?? undefined,
          target: 'visual',
        }).catch(() => undefined);
      } else if(r.state!=='PENDING_HUMAN_REVIEW') {
        setError(r.error);
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally { setBusy(false); }
  }, [canGenerate, projectId, scene,skuId,assetId,cut]);

  const friendly = (m: string) => {
    if (/BiRefNet|fetch|ComfyUI|ECONN|8188|图片服务/i.test(m)) return '本机抠图服务不可用，请先运行 START_COMFYUI.cmd，检查模型后再试。';
    if (/轮廓|原图|遮罩|商品图片|本款商品/.test(m)) return '请重新选择该款已登记的商品原图，再核对抠图。';
    return '处理失败，未采用旧图。请检查本机图片服务和当前商品资料。';
  };

  return (
    <div className="stack">
      <Card>
        <h2>把真实商品图片放进自然的营销场景，商品本身保持原样不变。</h2>
        <p className="muted">四步完成：选商品图片、选场景、生成、核对结果。你不需要了解任何模型或参数。</p>
        {!projectId && <ErrLine error="请先在「项目」里选择或创建一个项目。" />}
      </Card>

      <Card>
        <h3>第一步 · 选择商品图片</h3>
        <select disabled={busy} value={skuId} onChange={e=>{clear();pickSku(e.target.value);pickAsset('');}}>
          <option value="">选择商品款式</option>{skus.data?.map(x=><option key={x.skuId} value={x.skuId} disabled={!x.verified}>{x.name} · {x.skuCode}{x.verified?'':'（待确认）'}</option>)}
        </select>
        <select disabled={busy||!skuId} value={assetId} onChange={e=>{clear();pickAsset(e.target.value);}}>
          <option value="">{skuId&&!photos.length?'请先关联本款原图':'选择商品原图'}</option>
          {photos.map((x,i)=><option key={x.assetId} value={x.assetId}>原图 {i+1}</option>)}
        </select>
        <Btn disabled={!assetId||busy} onClick={preview}>核对抠图</Btn>
        {cut&&<div><div style={{display:'flex',gap:12,background:'#dce5ed'}}>
          <img src={cut.sourcePreview} width="46%" alt="商品原图"/>
          <img src={cut.sourcePreview} width="46%" alt="本款抠图" style={{maskImage:'url('+cut.maskPreview+')',maskMode:'luminance',maskSize:'100% 100%'}}/>
        </div><label><input type="checkbox" disabled={busy} checked={confirmed} onChange={e=>confirm(e.target.checked)}/>右侧保留了本款商品和完整配件。若只抠出人物、宠物或局部，请换一张单品图。</label></div>}
        <Btn onClick={() => app.goto('products')}>查看商品档案</Btn>
      </Card>

      <Card>
        <h3>第二步 · 选择场景</h3>
        <div className="grid-3">
          {scenes.map((s) => (
            <button key={s.key} className={`choice ${scene === s.key ? 'active' : ''}`}
              disabled={busy} onClick={() => {setResult(null); setScene(s.key);}}>
              <strong>{s.label}</strong><span className="muted">{s.hint}</span>
            </button>
          ))}
        </div>
        <Btn kind="primary" onClick={doGenerate} disabled={!canGenerate || busy}>
          {busy ? '正在生成场景…' : '开始生成场景图片'}
        </Btn>
      </Card>

      <Card>
        <h3>第三步 · 对比结果</h3>
        {busy && <div className="note">正在处理：提取商品 → 生成场景 → 合成图片，通常需要几十秒。</div>}
        {error && <ErrLine error={friendly(error)} />}
        {result?.absPath && (result.ok || result.state==='PENDING_HUMAN_REVIEW') ? (
          <div className="stack">
            <Badge kind="info">仅供核对，未经审核不得采用</Badge>
            <img src={`file:///${encodeURI(result.absPath.replace(/\\/g,'/'))}`} alt="商品场景草稿" style={{maxWidth: '100%', maxHeight:460, objectFit:'contain'}} />
            <div className="row-between">
              {result.assetId && <Btn kind="primary" onClick={() => app.goto('works', { assetId: result.assetId! })}>在作品中审核</Btn>}
            </div>
          </div>
        ) : <Empty>还没有生成结果。选好场景后点「开始生成场景图片」。</Empty>}
      </Card>

      <Card>
        <h3>第四步 · 保存与历史</h3>
        <p className="muted">作品中的审核决定会保留在对应版本。</p>
        {(jobs.data ?? []).length === 0 ? <Empty>还没有历史记录。</Empty> :
          jobs.data!.map((j) => (
            <div className="row-between" key={j.requestId}>
              <span>{j.prompt.slice(0, 46)}</span>
              <Badge kind={j.state === 'SUCCEEDED' ? 'ok' : 'plain'}>{j.state === 'SUCCEEDED' ? '已完成' : j.state}</Badge>
              <span className="muted">{new Date(j.createdAt).toLocaleString('zh-CN')}</span>
            </div>
          ))}
      </Card>

      {app.advanced && <Card>
        <button className="btn" onClick={() => setShowTech((v) => !v)}>{showTech ? '收起高级诊断' : '展开高级诊断'}</button>
        {showTech && <pre>{JSON.stringify({
          lastRequestId: result?.requestId, sha256: result?.sha256,
          scene: result?.scene, workflowVersion: 'loop26.2-fidelity-v1',
          productModel: 'BiRefNet (MIT)', backgroundModel: 'SD1.5 (OpenRAIL-M)',
          rawError: error,
        }, null, 2)}</pre>}
      </Card>}
    </div>
  );
}
