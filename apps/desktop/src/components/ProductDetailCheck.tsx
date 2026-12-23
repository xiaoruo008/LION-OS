import { useEffect, useRef, useState, type PointerEvent } from 'react';
import { call } from '../api.ts';
import type { ProductDetailReview, ProductRegionPurpose, ProductRegionSelection } from '../../../../packages/core/src/ipc/contract.ts';

const labels: Record<ProductRegionPurpose,string> = {
  folds:'折叠段和接缝',top:'靠车端接触边缘',base:'落地端和底座',hardware:'铰链、铆接、提手或挂绳',
};
type Point = readonly [number,number];
const box = ([x,y]:Point,[a,b]:Point):ProductRegionSelection['bounds'] =>
  [Math.min(x,a),Math.min(y,b),Math.max(x,a),Math.max(y,b)];

export function ProductDetailCheck({projectId, images}:{
  projectId:string; images:readonly {assetId:string;url:string}[];
}) {
  const [photo,setPhoto]=useState('');
  const [purpose,setPurpose]=useState<ProductRegionPurpose>('folds');
  const [bounds,setBounds]=useState<ProductRegionSelection['bounds'] | null>(null);
  const [regions,setRegions]=useState<ProductRegionSelection[]>([]);
  const [review,setReview]=useState<ProductDetailReview|null>(null);
  const [working,setWorking]=useState(false);
  const [notice,setNotice]=useState('');
  const [count,setCount]=useState('');
  const [ends,setEnds]=useState('');
  const drag=useRef<Point|null>(null);
  const current=images.find(item=>item.assetId===photo) ?? images[0];
  const valid=!!bounds && bounds[2]-bounds[0]>=0.035 && bounds[3]-bounds[1]>=0.035;
  const required=['folds','top','base'].every(kind=>review?.regions.some(item=>item.purpose===kind));
  const photoNumber=(assetId:string)=>images.findIndex(item=>item.assetId===assetId)+1;
  useEffect(()=>{
    let active=true;
    void call<ProductDetailReview|null>('commercial:productDetails',{projectId}).then(value=>{if(active) setReview(value);}).catch(()=>undefined);
    return ()=>{active=false;};
  },[projectId]);
  function point(event:PointerEvent<HTMLDivElement>):Point {
    const { left,top,width,height }=event.currentTarget.getBoundingClientRect();
    const clamp=(value:number)=>Math.max(0,Math.min(1,value));
    return [clamp((event.clientX-left)/width),clamp((event.clientY-top)/height)];
  }
  function add(){
    if (!current || !bounds || !valid || regions.length>=5) return;
    setRegions(items=>[...items,{assetId:current.assetId,purpose,bounds}]);
    setBounds(null);
  }
  async function analyze(){
    setWorking(true);setNotice('');
    try {setReview(await call<ProductDetailReview>('commercial:inspectProductDetails',{projectId,regions}));setRegions([]);}
    catch {setNotice('没有完成局部复核。请确认选区来自本品原图后再试。');}
    finally {setWorking(false);}
  }
  async function confirm(){
    if(!review || !required) return;
    setWorking(true);setNotice('');
    try {setReview(await call<ProductDetailReview>('commercial:confirmProductDetails',{projectId,reviewId:review.reviewId,foldCount:Number(count),ends}));}
    catch {setNotice('请核对段数并描述两处接触边缘，再使用有权限的账户确认。');}
    finally {setWorking(false);}
  }
  if (!current) return null;
  return <section className="product-detail-check" aria-label="折叠与两端结构">
    <h3>折叠与两端结构</h3>
    <details>
      <summary>从本品原图框选待核对细节</summary>
      <div className="row">
        <label>原图 <select aria-label="复核用原图" value={current.assetId} onChange={event=>{setPhoto(event.target.value);setBounds(null);}}>
          {images.map((item,index)=><option value={item.assetId} key={item.assetId}>原图 {index+1}</option>)}
        </select></label>
        <label>需要核对 <select aria-label="核对项目" value={purpose} onChange={event=>setPurpose(event.target.value as ProductRegionPurpose)}>
          {Object.entries(labels).map(([key,label])=><option value={key} key={key}>{label}</option>)}
        </select></label>
      </div>
      <div className="product-region-picker" data-testid="product-region-picker"
        onPointerDown={event=>{if(event.button!==0)return;const start=point(event);drag.current=start;setBounds(box(start,start));event.currentTarget.setPointerCapture(event.pointerId);}}
        onPointerMove={event=>{if(drag.current)setBounds(box(drag.current,point(event)));}}
        onPointerUp={event=>{if(drag.current)setBounds(box(drag.current,point(event)));drag.current=null;}}
        onPointerCancel={()=>{drag.current=null;setBounds(null);}}>
        <img src={current.url} alt="拖动框选需要放大的原图区域" draggable={false}/>
        {bounds && <span aria-hidden="true" style={{left:100*bounds[0]+'%',top:100*bounds[1]+'%',
          width:100*(bounds[2]-bounds[0])+'%',height:100*(bounds[3]-bounds[1])+'%'}}/>}
      </div>
      <div className="row">
        <button className="btn" type="button" onClick={()=>setBounds([0,0,1,1])}>选择整张原图</button>
        <button className="btn" type="button" disabled={!valid||working||regions.length>=5} onClick={add}>加入核对</button>
        <button className="btn primary" type="button" disabled={!regions.length||working} onClick={()=>void analyze()}>{working?'正在核对…':'复核所选区域'}</button>
      </div>
      {regions.length>0 && <ul>{regions.map((item,index)=><li key={index}>原图 {photoNumber(item.assetId)} · {labels[item.purpose]}{' '}
        <button className="living-link-button" type="button" disabled={working} onClick={()=>setRegions(previous=>previous.filter((_,i)=>i!==index))}>移除</button>
      </li>)}</ul>}
    </details>
    {review && <>
      <div className="product-region-evidence">{review.regions.map((item,index)=><figure key={item.cropSha256+':'+index}>
        <img src={'data:image/jpeg;base64,'+item.thumbnail} alt={labels[item.purpose]}/>
        <figcaption>原图 {photoNumber(item.assetId)} · {labels[item.purpose]}</figcaption>
        <details><summary>查看本地视觉观察</summary><p>{item.visibleObservation ?? '这处细节仍待人工核对。'}</p></details>
        {item.printedText.length>0 && <details><summary>图上文字 · 待核实</summary><p>{item.printedText.join(' · ')}</p></details>}
      </figure>)}</div>
      {review.humanDecision ? <p>已记录本订单确认的 {review.humanDecision.foldCount} 段结构和两端区别。</p> :
        <form className="product-region-confirm" onSubmit={event=>{event.preventDefault();void confirm();}}>
          <p>请根据上面的实物局部确认两个问题。</p>
          <label>实物展开后共有几段？ <input aria-label="实物段数" type="number" min={1} max={20} value={count} onChange={event=>setCount(event.target.value)} required /></label>
          <label>靠车端与落地端实际各是什么样？ <textarea aria-label="两端结构" value={ends} maxLength={450} onChange={event=>setEnds(event.target.value)} /></label>
          <button className="btn primary" type="submit" disabled={!required||working||!count||ends.trim().length<8}>核对并确认本订单结构</button>
        </form>}
    </>}
    {notice && <p role="status">{notice}</p>}
  </section>;
}
