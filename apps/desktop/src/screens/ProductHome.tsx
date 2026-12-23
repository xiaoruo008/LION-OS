import { useEffect, useState } from 'react';
import { call } from '../api.ts';
import { useApp } from '../ctx.tsx';
import { Badge, Btn, Card, Empty } from '../ui.tsx';
import { ProductDetailCheck } from '../components/ProductDetailCheck.tsx';
import type { ProductTruthRow, IpcMap, PreproductionEvidence, CommercialProductReview } from '../../../../packages/core/src/ipc/contract.ts';

export function ProductHome() {
  const app = useApp();
  const [product, setProduct] = useState<ProductTruthRow | null>(null);
  const [images, setImages] = useState<{assetId:string;url:string; observation:string|null}[]>([]);
  const [evidence,setEvidence] = useState<PreproductionEvidence|null>(null);
  const [error, setError] = useState(false);
  const [review, setReview] = useState<CommercialProductReview | null>(null);
  const [checking, setChecking] = useState(false);
  const [reviewNotice, setReviewNotice] = useState('');
  useEffect(() => {
    let alive = true;
    const projectId = app.projectId;
    if (!projectId) return;
    void call<CommercialProductReview | null>('commercial:productReview',{projectId}).then(value=>{if(alive) setReview(value);}).catch(()=>undefined);
    void (async () => {
      try {
        const [truth,receipt] = await Promise.all([call<ProductTruthRow | null>('works:getProductTruth', { projectId }),
          call<IpcMap['hermes:query']['res']>('hermes:query',{projectId})]);
        if (!alive) return;
        setProduct(truth);
        setEvidence(receipt?.preproduction ?? null);
        const skus = await call<IpcMap['works:listProductSkus']['res']>('works:listProductSkus', { projectId });
        const main = skus.find(sku => sku.skuId === truth?.skuId)?.imageAssetId;
        const assets = await call<IpcMap['works:listAssets']['res']>('works:listAssets', { projectId });
        const trusted = assets.filter(asset => asset.skuId === truth?.skuId && asset.kind === 'image' && /^(product_official_image|user_image|product_main|product_detail)$/.test(asset.role ?? '')).map(asset => asset.assetId);
        const observations = new Map(receipt?.preproduction?.productImages.map(photo=>[photo.assetId,photo.observation]));
        const display = [...new Set([...(main ? [main] : []), ...observations.keys(), ...trusted])].slice(0, 12);
        const rows = await Promise.allSettled(display.map(async assetId => ({...await call<{absPath:string}>('asset:abs', { assetId }),assetId})));
        if (alive) setImages(rows.flatMap(row => row.status === 'fulfilled' ? [{assetId:row.value.assetId,url:`file:///${encodeURI(row.value.absPath.replace(/\\/g,'/'))}`,observation:observations.get(row.value.assetId)??null}] : []));
      } catch { if (alive) setError(true); }
    })();
    return () => { alive = false; };
  }, [app.projectId]);
  async function inspectProduct() {
    if (!app.projectId || checking) return;
    setChecking(true);
    setReviewNotice('');
    try { setReview(await call<CommercialProductReview>('commercial:inspectProduct',{projectId:app.projectId})); }
    catch { setReviewNotice('未能完成复核。请回到当前工作确认本品原图后再试。'); }
    finally { setChecking(false); }
  }

  return <div className="page-stack"><Card title={product?.name ?? '商品视觉档案'} right={product ? <Badge kind={product.verified ? 'ok' : 'warn'}>{product.verified ? '资料已确认' : '待确认'}</Badge> : null}>
    {error && <Empty>商品资料暂时无法读取。</Empty>}
    {!error && images.length > 0 && <><div className="loop05-product-images">{images.map(({assetId,url,observation},index) => <figure key={url}>
      <a href={url} onClick={event => { event.preventDefault(); const viewer = document.getElementById('loop05-product-photo') as HTMLDialogElement | null; const photo = viewer?.querySelector('img'); if (photo) photo.src = url; viewer?.showModal(); }} aria-label={`查看原图 ${index+1}`}><img src={url} alt={`本品原图 ${index+1}`} /></a>
      <figcaption>原图 {index+1}</figcaption>
      {observation && <details><summary>查看这张原图的观察</summary><p>{observation}</p></details>}
      {review?.photos.find(item=>item.assetId===assetId)?.ocrState === 'READ' && <details><summary>原图文字 · 待核实</summary>
        <p>{review.photos.find(item=>item.assetId===assetId)?.text.join(' · ')}</p></details>}
    </figure>)}</div><dialog id="loop05-product-photo" className="loop05-photo"><form method="dialog"><button className="btn">关闭原图</button></form><img alt={product?.name ?? '本品原图'} /></dialog></>}
    {evidence && <p>已整理 {evidence.productImages.length} 张本品原图。图像观察待核对，承重、材料和尺寸需要明确证据。</p>}
    {evidence && app.projectId && <ProductDetailCheck projectId={app.projectId} images={images} />}
    {evidence && <section className="loop06d-product-review">
      <h3>生产前需要核对的结构</h3>
      <p>请从原图核对折叠段数、两端接触边缘、灰色踏面、黑色侧边、铰链、提手、安全挂绳和整体比例。图片上的宣传标注单独记录。</p>
      <Btn disabled={checking} onClick={()=>void inspectProduct()}>{checking ? '正在复核原图…' : '复核本品原图和文字'}</Btn>
      {checking && <Btn onClick={()=>app.goto('workspace')}>查看实时复核过程</Btn>}
      {reviewNotice && <p role="status">{reviewNotice}</p>}
      {review?.comparison.map((item,index)=><details key={item.assetIds.join('/')}>
        <summary>多图对照 {index+1} · 原图 {item.assetIds.map(id=>images.findIndex(photo=>photo.assetId===id)+1).join('、')}</summary>
        <p>{item.observation || '本组未取得可用于核对的观察。'}</p>
      </details>)}
    </section>}
    {!error && !product ? <Empty>{evidence ? '尚未确认正式商品资料。' : '这项工作还没有商品档案。添加真实商品资料后即可确认。'}</Empty> : product && <>
      <dl className="loop05-facts">
        <dt>品牌</dt><dd>{product.attributes.canonical_brand || '尚未确认'}</dd>
        <dt>结构及尺寸</dt><dd>{product.dimensionNote || '尚未确认'}</dd>
        <dt>材质</dt><dd>{product.materialNote || '尚未确认'}</dd>
        <dt>重点保护细节</dt><dd>{product.attributes.logo_position_evidence || '尚未确认'}</dd>
        <dt>允许使用的卖点</dt><dd>{product.coreSellingPoints.join('、') || '尚未确认'}</dd>
        <dt>禁止使用的说法</dt><dd>{product.forbiddenClaims.join('、') || '尚未确认'}</dd>
        <dt>生产条件</dt><dd>{product.verified ? '商品资料已确认，生产仍需参考素材与预算确认。' : '部分资料已建档，生产条件待确认。'}</dd>
      </dl>
    </>}
    <div className="row">
      {app.projectId ? <Btn onClick={() => app.goto('product-facts')}>核对或修改商品资料</Btn> : <Btn onClick={() => app.goto('workspace')}>开始新工作</Btn>}
      {product && <><Btn kind="primary" onClick={() => app.prepareWork(`为「${product.name}」做一项新工作。`)}>用此商品开始工作</Btn>
        <Btn onClick={() => app.goto('works')}>查看相关作品</Btn><Btn onClick={() => app.goto('learning')}>查看相关记忆</Btn></>}
    </div>
  </Card></div>;
}
