import {useEffect,useRef,useState,type CSSProperties} from 'react';
import {call} from './api.ts';
import {SignalOrb} from './SignalOrb.tsx';
import './catalog.css';

type Title={sku:string;title:string;titleZh:string;titleEn:string;key:string};
type Role={status:string;result?:{vote?:string;model?:string;checked?:number}};
export type Catalog={id:string;project:string;stage:string;done:number;total:number;failed?:number;duplicates?:number;products?:number;peakWorkers?:number;verified?:number;review?:number;active:unknown[];elapsedMs?:number;roles?:Record<string,Role>;mismatch?:boolean;incomplete?:boolean;error?:string;titles?:Title[];plan?:{workers:number;reason:string};referenceCheck?:{decisionsByImage?:Record<string,number>;decisionsByRow:Record<string,number>}};
export const runCatalog=(projectId:string,op:string,goal='')=>call<Catalog|null>('works:catalogBatch',{projectId,op,goal});
export const batchBusy=(x:Catalog)=>!['done','partial','error','cancelled','interrupted'].includes(x.stage);
const label:Record<string,string>={stopping:'已停止派发，正在保存进度',scan:'读取商品目录',process:'整理图片',checking:'等待复核结果',verify:'回读草稿',draft:'整理商品页',paused:'已暂停',cancelled:'已停止，进度已保留',error:'整理中断',interrupted:'上次任务尚未完成',partial:'部分结果待复核',done:'商品草稿已就绪'};
const roleLabel:Record<string,string>={running:'处理中',done:'已完成',unavailable:'未返回',stopping:'停止中',paused:'已暂停',error:'中断',interrupted:'中断',cancelled:'已停止'};
const errorLabel:Record<string,string>={'reference-changed':'参考图与登记摘要不符，请核对原图和清单。','invalid-source':'图片路径无效，请核对商品目录。','link-not-allowed':'目录包含链接，请改选原始文件夹。','catalog-readback-mismatch':'草稿回读不一致，请检查可用空间。'};
export function CatalogRun({project,tick}:{project:string;tick:number}){
 const [status,update]=useState<Catalog|null>(null),[issue,show]=useState(''),[refresh,trigger]=useState(0);
 const [quiet,reduce]=useState(()=>localStorage.getItem('lion.quietRoles')==='1');
 const [titles,setTitles]=useState<Title[]>([]),[entry,edit]=useState<Title>(),[sending,lock]=useState(false);
 const seen=useRef(''),[reveal,merge]=useState(false);
 useEffect(()=>{
   let live=true,timer=0;
   const poll=async()=>{
    try{
     const v=await runCatalog(project,'status');if(!live)return;
     if(v&&batchBusy(v)){seen.current=v.id;merge(false);timer=window.setTimeout(poll,320)}
     else if(v&&seen.current===v.id){merge(true);seen.current=''}
     update(v);
    }catch{if(live)show('进度暂时无法读取，请重新打开项目。')}
   };
   void poll();return()=>{live=false;clearTimeout(timer)}
 },[project,tick,refresh]);
 useEffect(()=>{setTitles([]);edit(undefined);show('')},[project,status?.id]);
 if(!status||status.project!==project)return issue?<p>{issue}</p>:null;
 const x=status,paused=x.stage==='paused',busy=batchBusy(x),ready=['done','partial'].includes(x.stage);
 const act=async(op:string)=>{
   if(sending)return;
   lock(true);show('');
   try{
    const next=await runCatalog(project,op,op==='correct'?JSON.stringify({...entry,id:x.id}):'');
    if(op==='titles'&&next?.titles){setTitles(next.titles);edit(next.titles[0]);return}
    if(op==='correct'||op==='resume'){setTitles([]);edit(undefined)}
    update(next);trigger(v=>v+1)
   }catch{show('原图已保留。请核对目录、标题和当前任务后重试。')}finally{lock(false)}
 };
 const roles=[{key:'images',name:'图片整理',hue:201,state:ready||x.stage==='checking'?'done':paused||!busy?x.stage:'running'},
   ...Object.entries(x.roles??{}).map(([key,v])=>({key,name:key==='pi'?'文件核对':'审阅建议',hue:key==='pi'?158:272,state:!busy&&v.status==='running'?'interrupted':v.status}))];
 const warnings=x.incomplete||x.mismatch||x.failed||x.stage==='error';
 const refs=x.referenceCheck?.decisionsByImage??x.referenceCheck?.decisionsByRow;
 return <section className={'catalog-run'+(quiet?' quiet':'')} aria-label="商品批处理">
   <div className="catalog-head"><div><small>商品目录　/　仅本机　·　云端费用 ¥0</small>
    <h3 aria-live="polite">{label[x.stage]??'正在处理'}</h3></div>
    <div>{busy&&<><button className="motion-choice" onClick={()=>{localStorage.setItem('lion.quietRoles',quiet?'0':'1');reduce(!quiet)}}>{quiet?'显示动效':'跳过动效'}</button>
      {!['checking','stopping'].includes(x.stage)&&<button disabled={sending} onClick={()=>act(paused?'resume':'pause')}>{paused?'继续':'暂停'}</button>}
      <button disabled={sending||x.stage==='stopping'} onClick={()=>act('cancel')}>停止</button></>}
      {!busy&&(!ready||x.stage==='partial')&&<button disabled={sending} onClick={()=>act('resume')}>从断点继续</button>}
      {ready&&<><button disabled={sending||!x.products} onClick={()=>act('titles')}>编辑标题</button><button className="catalog-open" onClick={()=>act('open')}>查看草稿 ↗</button></>}
    </div>
   </div>
   {(busy||ready)&&<div className={'crew'+(ready?' collected':'')+(reveal?' reveal':'')+(warnings?' attention':'')} key={x.id}>
    {roles.map((item,i)=><div key={item.key} style={{'--offset':String((roles.length-1)/2-i)} as CSSProperties} className={'crew-role '+item.state}>
     {!quiet&&<SignalOrb small phase={item.state==='done'?'done':item.state==='unavailable'?'error':item.state==='paused'?'paused':'analysis'} tint={item.hue}/>}
     <span>{item.name}<small>{roleLabel[item.state]??'待核对'}</small></span></div>)}
    {ready&&<div className="crew-result" onAnimationEnd={e=>{if(e.animationName==='reveal-work')merge(false)}}>{!quiet&&<SignalOrb small phase={warnings?'waiting':'done'}/>}
     <div><strong>{x.products??0} 件商品</strong><small>已回读 {x.verified??0} 件　·　待核对 {x.review??0} 件</small></div></div>}
   </div>}
   <div className="catalog-count"><span>{x.done.toLocaleString()} / {x.total.toLocaleString()} 张</span>
   <span>{busy?('当前并行 '+x.active.length+' 组'):('峰值 '+(x.peakWorkers??0)+' 组')}　·　重复 {x.duplicates??0}　·　失败 {x.failed??0}</span></div>
   {busy&&<progress max={Math.max(1,x.total)} value={x.done} aria-label="已处理图片"/>}
   {refs&&<p>同图复用 {refs.reused??0}　·　外观待核 {refs.review??0}　·　冲突 {refs.conflict??0}</p>}
   {x.stage==='error'&&<p role="alert">{errorLabel[x.error??'']??'无法完成当前批次，请重新选择具体商品目录。'} 原图保留。</p>}
   {ready&&<p>{x.mismatch?'文件核对有差异，请检查清单。':x.incomplete?'复核未完成，草稿已保留。可从断点继续或人工核对。':'请核对商品编号、变体和缺图提示。'} 草稿未发布。</p>}
   {entry&&ready&&<form className="catalog-edit" onSubmit={ev=>{ev.preventDefault();void act('correct')}}>
    <label>商品编号<select autoFocus value={entry.key} onChange={ev=>edit(titles.find(t=>t.key===ev.target.value))}>{titles.map(t=><option key={t.key} value={t.key}>{t.sku} · {t.title}</option>)}</select></label>
    <label>中文标题<input required maxLength={180} value={entry.titleZh} placeholder={entry.title} onChange={ev=>edit({...entry,titleZh:ev.target.value})}/></label>
    <label>英文标题<input required maxLength={180} value={entry.titleEn} placeholder={entry.title} onChange={ev=>edit({...entry,titleEn:ev.target.value})}/></label>
    <small>保存后重读当前目录。同项目、同编号、同主图才复用标题。</small>
    <div><button type="button" onClick={()=>edit(undefined)}>取消</button><button disabled={sending||!entry.titleZh.trim()||!entry.titleEn.trim()}>保存并复核</button></div>
   </form>}
   <details><summary>运行详情</summary><small>任务 {x.id}　·　并行上限 {x.plan?.workers??'—'} 组</small>
   {Object.entries(x.roles??{}).map(([k,v])=><small key={k}>{k==='pi'?'Pi 文件核对':'Hermes 本机建议'}　{roleLabel[!busy&&v.status==='running'?'interrupted':v.status]}　{v.result?.vote??v.result?.checked} {v.result?.model}</small>)}
   <small>{x.plan?.reason} {x.error}</small></details>
   {issue&&<p role="alert">{issue}</p>}
 </section>
}
