import {useState,useEffect,useRef} from 'react';
import {call} from './api.ts';
import './native-board.css';
type Still={shot:string;question:string;title:string;url?:string;range:number[];hash?:string;from?:string};
type Take={id:string;shots:Still[];grid?:string};
type Check={id:string;segment?:string;quality:string;operation:string;state:string;issues:string[];note:string;estimatedCredits:number|null;actualCredits:number|null;url?:string};
const qualities:Record<string,string>={preview:'极速预览',commercial:'商业品质',flagship:'MAX 旗舰品质',assisted:'实拍辅助'};
export type Board={fact?:{id:string;text:string;at:string;prev:string};proof?:{matches:number;total:number;version:number;tracks:number;segments:number};platformDraft?:{id:string;assetId:string;targets:unknown[]};inspection?:{ok:boolean;copy?:string};job?:{note:string;label:string;since:number};finishing?:{version:number;policy:string[]};cuts?:{versionNo:number;edit?:string;board?:string;files:{url?:string;assetId:string;captioned:boolean;variant?:string}[]}[];checks?:Check[];recall?:{model:string;constraints:string;query?:string;images?:number[]};motions?:{url?:string;shot:string;id:string;status:string;stale:boolean}[];order:string;shots:Still[];previous:Take[];runId:string;revision:string;phase:string;rule:Record<string,string>;grid?:string;locks?:string[];mark?:boolean;issues?:string[];originals:string[];progress?:string[];memory?:string;verified:boolean};
export const getBoard=(projectId:string,op='read',args:object={})=>call<Board|null>('works:nativeBoard',{projectId,op,...args});
export function NativeBoard({b,refresh,projectId,assist,onStop,focusShot,selectedCut,compare}:{selectedCut:number;compare:(v:number)=>void;b:Board;focusShot?:number;projectId:string;refresh:(v:Board)=>void;assist:boolean;onStop:()=>void}){
 const [correction,reviseFact]=useState('');
 async function editFact(value:string){
   busy(true);
   try{
    const res=await getBoard(projectId,'direct_cut',{revision:b.revision,note:value});
    if(!res)throw Error();
    refresh(res);reviseFact('');msg('已更新本商品的约束。历史作品保留原版。')
   }catch{msg('未保存，请核对内容或重新打开当前版本。')}finally{busy(false)}
 }
 const [idx,select]=useState(0),[version,setVersion]=useState(''),[detail,setDetail]=useState(''),[side,setSide]=useState(false);
 const [note,write]=useState(''),[notice,msg]=useState(''),[pending,busy]=useState(false);
 const [guide,mode]=useState(''),[command,type]=useState('看第八镜'),[memo,info]=useState('');
 const grid=useRef<HTMLDivElement>(null);
 const prev=b.previous?.find(v=>v.id===version),t=(prev?.shots||b.shots)[idx]!,still=t.shot,locked=b.locks?.includes(still),running=['RUNNING','I2V'].includes(b.phase);
 const [quality,choose]=useState('flagship');
 const check=b.checks?.find(v=>v.id===still);
 const legacyBoarding=check?.operation==='boarding'&&check.id==='S04'&&!check.segment;
 const checkLabel=legacyBoarding?'S04 → S05':check?.segment??still;
 const count=b.shots.filter(v=>v.hash).length;
 const old=b.previous?.at(-1)?.shots[idx];
 const perform=async(op:string,reason=note)=>{
   busy(true);msg('');
   try{
    const job=['redo','retouch','motion','continue'].includes(op);
    const action=!job?op:quality==='preview'?'preview_'+op:quality==='flagship'&&op==='motion'?'flagship_motion':quality==='commercial'?op:quality;
    const reply=await getBoard(projectId,action,{revision:b.revision,shot:still,note:reason});if(!reply)throw Error();refresh(reply);
    if(job&&quality==='preview'){write('');msg(still+' 本机预览已排队，保留前版。')}
    else if(job){
      const result=reply.checks?.find(x=>x.id===still);
      msg(still+' · '+(result?.state==='REVIEW'?'已收到候选，请对比原版。':result?.state==='SUBMITTED'?'已提交，请查询原任务。':result?.issues?.join(' · ')||'请检查本镜状态。'))
    }
    if(op==='export')msg('连续登车审阅版已加入作品库。');
    if(op==='mark'||op==='undo')msg(reply.mark?'已标记 S08 待修':'已撤销 S08 标记')
   }catch{msg('操作未生效。请核对最新版本、任务状态和镜头锁。')}finally{busy(false)}
 };
 const report=(action:string,elapsed=0)=>void call('works:nativeBoard',{projectId,op:'assist',action,shot:still,elapsed}).catch(()=>{});
 const stop=(cause:string)=>{const t=performance.now();mode('');info('');onStop();report(cause,performance.now()-t)};
 useEffect(()=>{
  if(!assist)return;
  let last=-1e6;const key=(e:KeyboardEvent)=>{if(e.key==='Escape'){if(performance.now()-last<950)stop('escape');last=performance.now()}};
  const pause=()=>stop('blur');
  window.addEventListener('keydown',key);window.addEventListener('blur',pause);window.addEventListener('resize',pause);
  const timer=window.setTimeout(()=>stop('timeout'),90000);
  return()=>{clearTimeout(timer);window.removeEventListener('keydown',key);window.removeEventListener('blur',pause);window.removeEventListener('resize',pause)}
 },[assist,idx]);
 useEffect(()=>{if(guide!=='guide')return;const timer=setTimeout(()=>mode('read'),15000);return()=>clearTimeout(timer)},[guide]);
 const show=(n:number)=>{select(n);setSide(false);write('');msg('')};
 const runIntent=async()=>{
  if(command.trim()==='停止')return stop('stop');
  const res=await call<{intent?:string}>('works:nativeBoard',{projectId,op:'intent',intent:command.trim()}).catch(()=>null);
  if(res?.intent==='inspect_shot'){show(7);info('S08 · 已定位，仅供查看')}
  else if(res?.intent==='propose_rework'){show(7);info('仅建议调整 S08 黑框，未改动其他镜头，未执行生成。')}
  else info('仅支持查看第八镜、提出黑框修改建议和停止。')
 };
 useEffect(()=>{if(focusShot){show(7);grid.current?.scrollIntoView({block:'nearest'});msg('已选中 S08。填写要改的细节，其他八镜不变。')}},[focusShot]);
 const [variant,chooseCut]=useState('PREMIUM_EN');
 const cuts=b.cuts?.filter(v=>v.edit&&v.files.some(f=>f.url)).slice().reverse()??[];
 const focus=cuts.find(v=>v.versionNo===selectedCut)??cuts[0];
 const file=focus?.files.find(f=>f.variant===variant)??focus?.files[0];
 return <section className="native10">
  {b.job&&<aside className="director-facts" role="status"><strong>精剪　/　{b.job.label}</strong><p>{b.job.note}</p></aside>}
  <details className="director-facts"><summary>本商品纠正记录 · {b.fact?.text?'人工规则优先':'核对端部与结构'}</summary>
   <p>{b.fact?.text||'尚无生效的端部修订。'} 仅限本项目商品，历史记录可追溯。</p>
   <textarea maxLength={420} aria-label="修订商品端部与结构" value={correction} onChange={e=>reviseFact(e.target.value)} placeholder="填写完整的材质、受力与结构要求"/>
   <button disabled={pending||correction.trim().length<3} onClick={()=>editFact('保存商品纠正，'+correction.trim())}>更新纠正</button>
   {b.fact?.text&&<button onClick={()=>reviseFact(b.fact!.text)}>编辑当前规则</button>}
   {b.fact&&<button disabled={pending} onClick={()=>editFact('撤销商品纠正')}>撤销上次修订</button>}
   {b.fact?.text&&<button disabled={pending} onClick={()=>editFact('删除商品纠正')}>删除生效规则并保留历史</button>}</details>
  {b.recall?.query&&<details className="director-facts"><summary>本品依据 · {b.recall.query.slice(0,40)}</summary>
    <p>{b.recall.constraints}</p>{b.recall.images?.map(i=>b.originals[i-1]&&<button key={i} onClick={()=>setDetail(b.originals[i-1]!)}><img width="110" alt={'商品原图 '+i} src={b.originals[i-1]}/></button>)}</details>}
  {focus&&file?.url&&<article className="director-watch" aria-label="广告审片">
    <div className="director-stage">
      <video key={file.assetId} controls playsInline preload="metadata" src={file.url+'#t=0.04'} aria-label="播放广告" />
    </div>
    <div className="director-info">
      <small>作品库　/　待审片</small>
      <h3>商品广告 · V{focus.versionNo}</h3>
      <div className="director-options">{focus.files.map(f=><button key={f.assetId} aria-pressed={f.assetId===file.assetId} onClick={()=>chooseCut(f.variant??'')}>{f.variant==='SHORT'?'短版':f.variant==='NO_BGM'?'无音乐':f.variant==='PREMIUM_EN'&&focus.files.length>=4?'品牌版':f.captioned?'英文字幕':'无字母版'}</button>)}</div>
      {cuts.length>1&&<label>对比版本 <select value={focus.versionNo} onChange={e=>compare(Number(e.currentTarget.value))}>{cuts.map((v,i)=><option key={v.versionNo} value={v.versionNo}>V{v.versionNo}{i===0?' · 最新':''}</option>)}</select></label>}
      {focus.versionNo===b.finishing?.version&&<details><summary>精剪依据与待核对项</summary>{b.finishing.policy.map(t=><p key={t}>{t}</p>)}</details>}
      {b.proof?.version===focus.versionNo&&<small>复导校验　{b.proof.matches} / {b.proof.total} 文件一致 · {b.proof.tracks} 轨 {b.proof.segments} 段</small>}
      {b.platformDraft?.assetId===file.assetId&&<small>本地草稿 · 方形 / 竖屏　{b.inspection?.ok?'询盘预览已核对':'未发布'}</small>}
      {focus.board&&<button className="director-grid" onClick={()=>setDetail(focus.board!)}><img src={focus.board} alt="查看本版九宫格"/>放大九宫格</button>}
    </div>
  </article>}
  {assist&&<div role="region" aria-label="屏幕助手" className="nbdesk">
   <div className="nbrow"><strong>屏幕助手</strong><small>仅当前 LION 窗口 · 麦克风关闭 · 不采集桌面</small><button onClick={()=>stop('stop')}>停止助手</button></div>
   <div className="nbrow">{[['read','只看'],['guide','带我做'],['assist','帮我做']].map(([key,title])=><button key={key} aria-pressed={guide===key} onClick={()=>{mode(key!);report(key!)}}>{title}</button>)}
   <small>{guide?b.order+' · '+still+' · '+t.title:'选择本窗口内的协作方式'}</small></div>
   {guide==='guide'&&<p>点击高亮的 S08，再点「商品对照」。标注 15 秒后消失。</p>}
   {guide==='assist'&&<p>系统控制尚未独立授权，仅可在本页手动标记和撤销。<button onClick={()=>stop('decline')}>拒绝接管</button></p>}
   {guide&&<div className="nbrow"><input aria-label="助手口令" value={command} maxLength={30} onChange={e=>type(e.target.value)}/><button onClick={()=>void runIntent()}>解析口令</button><small>{memo||'双击 Esc 停止'}</small></div>}
  </div>}
  <header className="nbrow"><strong>写实分镜</strong><small>{b.order}　·　16∶9　·　{count}/9　·　{running?'本机生成中 '+(b.progress?.[0]??''):b.phase==='INTERRUPTED'?'已中断':b.phase==='PAUSED'?'已暂停':b.phase==='READY'?'待提交':'待核对'}</small>
  <select aria-label="创意修订" value={version} onChange={e=>{setVersion(e.target.value);setSide(false)}}><option value="">当前版 · {(b.previous?.length??0)+1}</option>{b.previous?.map((v,i)=><option key={v.id} value={v.id}>历史版 {i+1}</option>)}</select>
  {running&&<button onClick={()=>void perform('pause')}>暂停队列</button>}
  {['PAUSED','INTERRUPTED'].includes(b.phase)&&<button onClick={()=>void perform('resume')}>继续本次任务</button>}
  {b.phase==='CHECK_STRUCTURE'&&<button onClick={()=>void perform('preview_continue')}>继续本机预览其余六镜</button>}
  </header>
  <div className="nbmain"><div>
    <div className="nbtiles" ref={grid} onKeyDown={e=>{if(e.key==='ArrowRight'||e.key==='ArrowLeft'){e.preventDefault();show((9+idx+(e.key==='ArrowRight'?1:-1))%9)}}}>
    {(prev?.shots||b.shots).map((x,i)=><button className={guide==='guide'&&i===7?'nbguide':''} key={x.shot} aria-label={x.shot+' '+x.question} aria-pressed={i===idx} onClick={()=>show(i)}>
    {x.url?<img alt="" src={x.url}/>:<small>{x.question}</small>}<span>{x.shot}{i===7&&b.mark?' · 待修':b.locks?.includes(x.shot)?' · 锁定':''}</span></button>)}
    </div>
    <div className="nbrow"><button onClick={()=>setDetail((prev?.grid||b.grid)??'')} disabled={!(prev?.grid||b.grid)}>查看拼版</button>
    <small>AI 生成商品情景演示 · 未发布</small></div>
    <details><summary>商品与动作 · 本单记录</summary><p>{b.rule.walking_face}</p><p>{b.rule.back}</p><p>{b.rule.half_fold}</p><p>{b.rule.fully_folded}</p>
    <div className="nbrow">{b.originals?.map((x,i)=><button onClick={()=>setDetail(x)} key={x}>原图 {i+1}</button>)}</div></details>
    <small>下方保留原分镜和单镜记录。成片采用的九张母图请在作品播放器旁查看。</small>
   </div><div className="nbinfo">
    <strong>{still}　{t.question}</strong><small>{t.range.join(' – ')} 秒　·　{t.title}</small>
    {t.url&&<button className="nbhero" onClick={()=>setDetail(t.url!)}><img src={t.url} alt={'放大 '+still}/></button>}
    {side&&<button className="nbhero" onClick={()=>setDetail(b.originals[idx===7?4:3]!)}><img alt="商品原图" src={b.originals[idx===7?4:3]}/></button>}
    <div className="nbrow"><button className={guide==='guide'&&idx===7?'nbguide':''} onClick={()=>setSide(!side)}>{side?'收起对照':'商品对照'}</button>
     {old?.url&&!prev&&<button onClick={()=>setDetail(old.url!)}>对比前版</button>}
     <button disabled={pending||running||!!prev} onClick={()=>void perform(locked?'unlock':'lock')}>{locked?'解锁本镜':'锁定本镜'}</button></div>
    {!prev&&<><label>生成模式　<select aria-label="生成模式" value={quality} onChange={e=>{choose(e.target.value);msg('')}}>{Object.entries(qualities).map(([k,v])=><option key={k} value={k}>{v}</option>)}</select></label>
     <small>{quality==='preview'?'仅本机预览 · 预计 0 积分':quality==='assisted'?'只整理已授权素材，不发起生成。':'先检查报价与授权，无法提交时保留原图。'}</small>
     {check&&<div className="nbcheck"><strong>{qualities[check.quality]} · {check.state==='REVIEW'?(check.operation==='boarding'?'待审片':'待审图'):check.state==='SUBMITTED'?'生成中':check.state==='BLOCKED'?'未提交':check.state==='ASSISTED'?'实拍辅助':'待查单'}</strong>
      <small>{checkLabel}　{check.note}</small>
      <small>预计积分 {check.estimatedCredits??'待报价'}　实际积分 {check.actualCredits??(check.state==='BLOCKED'||check.state==='ASSISTED'?'未扣':'待核实')}</small>
      {check.issues.length>0&&<small>{check.issues.join(' · ')}</small>}
      <small>范围 · {legacyBoarding?'仅连续登车镜头':'仅 '+checkLabel}，保留原版</small>
      {check.url&&(check.operation==='boarding'?<video controls preload="metadata" style={{width:'100%'}} src={check.url}/>:<button onClick={()=>setDetail(check.url!)}>审阅返修图</button>)}
      {!check.segment&&check.operation==='boarding'&&['SUBMITTED','CHECK_LEDGER'].includes(check.state)&&<button disabled={pending||locked||running||quality!==check.quality} onClick={()=>void perform('motion',check.note)}>查询原任务</button>}
      {!check.segment&&check.state==='BLOCKED'&&<button disabled={pending||locked||running||quality!==check.quality} onClick={()=>void perform(check.operation==='boarding'?'motion':'redo',check.note)}>重新检查本镜</button>}
     </div>}
     {legacyBoarding&&check?.url&&check.operation==='boarding'&&!(b.cuts?.length)&&<button disabled={pending||running} onClick={()=>void perform('export','英文字幕和无字版')}>导出登车审阅版 · 英文版和无字版</button>}
     {b.cuts?.slice().reverse().filter(v=>!v.edit&&still==='S04').map(v=><details className="director-review" key={v.versionNo}><summary>作品库 · {v.edit?'九镜广告':'登车短片'} V{v.versionNo}</summary>{v.board&&<img src={v.board} alt="本版母图" style={{width:'100%'}}/>}{v.files.map(f=><div key={f.assetId}><small>{f.variant==='NO_BGM'?'英文配音和字幕 · 无配乐':f.captioned?'英文配音和字幕':'英文配音 · 无字'}</small><video controls style={{width:'100%'}} preload="metadata" src={f.url}/></div>)}</details>)}
     {still==='S04'&&['commercial','flagship'].includes(quality)&&<button disabled={pending||running||locked} onClick={()=>void perform('motion','同一金毛四爪落地，沿固定坡道进入后备厢，最后后爪越过车槛并站稳。')}>检查 S04 → S05 连续登车</button>}
     </>}
    {idx===7&&<><small>{b.rule.half_fold}</small>
    <div className="nbrow"><button disabled={pending||running||!!prev} onClick={()=>void perform(b.mark?'undo':'mark')}>{b.mark?'撤销 S08 标记':'标记 S08 待修'}</button>
    <button disabled={pending||running||!!prev||locked||!b.verified} onClick={()=>void perform('retouch','只在左上角加两片红枫叶，保护商品')}>只改左上角落叶</button></div></>}
    {!prev&&<><input value={note} onChange={e=>write(e.target.value)} aria-label="单镜修改" maxLength={450} placeholder="只修改本镜，写下画面要求"/><button disabled={pending||running||!note.trim()||locked||!t.url} onClick={()=>void perform('redo')}>{quality==='preview'?'预览':quality==='assisted'?'核对素材':'检查并提交'} {still}</button></>}
    {!prev&&b.motions?.filter(m=>!m.stale&&m.url&&m.shot===still).map(m=><div key={m.id}><small>本机动作试样 · 未通过商业审片</small><video controls preload="metadata" style={{width:'100%'}} src={m.url}/></div>)}
    <small role="status">{notice||((prev?.id||b.runId||'').slice(0,8)+'　'+(t.hash?.slice(0,12)??'尚无母图'))}</small>
   </div></div>
   {detail&&<div role="dialog" aria-label="查看大图" className="nbzoom" onClick={()=>setDetail('')}><img src={detail} alt="本地核对图"/><button onClick={()=>setDetail('')}>关闭大图</button></div>}
 </section>
}