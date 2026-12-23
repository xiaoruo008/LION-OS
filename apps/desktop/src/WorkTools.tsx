import {useEffect, useRef, useState} from 'react';
import {createPortal} from 'react-dom';
import {call} from './api.ts';
import type {IpcMap, ClientApiProviderView as Account} from '../../../packages/core/src/ipc/contract.ts';
import './work-tools.css';

type Result<K extends keyof IpcMap> = IpcMap[K]['res'];
const pages=['本机助手','模型服务','项目费用','运行与备份'] as const;
type Panel=typeof pages[number];
const money=(amount:number|null)=>amount==null?'待核实':'¥'+amount.toFixed(2);
const labels={llm:'本机模型',knowledge:'本地知识库',guide:'使用指引',none:'暂时无法回答'};
const providers:Record<string,string>={astra:'Lazu · GPT-6.3 Astra',flash:'Flash · 官方或中转',deepseek:'魔芋 · DeepSeek',longxiabot:'LongXiaBot · 视频'};
const failure=(e:unknown)=>/连续的整数时间段/.test(String(e))?'请从 0 秒起给出三个连续时段，单镜 1 至 10 秒。':/权限|ADMIN|FORBIDDEN/i.test(String(e))?'当前账户没有该操作的权限。':
 /离线/.test(String(e))?'当前为离线模式，未连接外部服务。':
 /预算|金额|结算/.test(String(e))?'请核对金额和待结任务，原预算保持不变。':
 /地址|模型|配置|密钥|Key/i.test(String(e))?'请核对服务地址、模型及本机凭据。':'操作未完成。请刷新后核对本机服务。';

export function WorkTools({projectId,dismiss}:{projectId?:string;dismiss:()=>void}){
 const modal=useRef<HTMLDialogElement>(null);
 const [page,select]=useState<Panel>('本机助手');
 const [info,showInfo]=useState<Result<'app:info'>>();
 const [worker,showWorker]=useState<Result<'worker:health'>>();
 const [agent,showAgent]=useState<Result<'authority:status'>>();
 const [radar,showRadar]=useState<Result<'app:agentRadar'>>();
 const [admin,setAdmin]=useState(false);
 const [accounts,setAccounts]=useState<readonly Account[]>([]);
 const [budget,setBudget]=useState<Result<'commercial:budget'>>();
 const [credits,setCredits]=useState<Result<'credits:status'>>();
 const [apps,setApps]=useState<Result<'creative:desktopApps'>>();
 const [inventory,inventoryResult]=useState<Result<'creative:piPreflight'>>();
 const [busy,setBusy]=useState(''),[message,show]=useState(''),[question,ask]=useState('');
 const [answer,reply]=useState<Result<'companion:ask'>>();
 const [draft,display]=useState<Result<'hermes:submit'>|null>(null);
 const draftText=(text:string|null)=>{
   if(!text)return '';
   try{
     const data=JSON.parse(text);
     if(Array.isArray(data?.clips)&&data.clips.length&&data.clips.length<=60&&data.clips.every((c:any)=>
         typeof c?.purpose==='string'&&Number.isFinite(c.inSeconds)&&c.inSeconds>=0&&Number.isFinite(c.seconds)&&c.seconds>0)){
       const time=(t:number)=>Number(t.toFixed(2));
       const lines=data.clips.map((c:{inSeconds:number;seconds:number;purpose:string},i:number)=>
          '镜头 '+(i+1)+'　原片 '+time(c.inSeconds)+'–'+time(c.inSeconds+c.seconds)+' 秒\n'+c.purpose.trim());
       return [typeof data.story==='string'?data.story:'',...lines].filter(Boolean).join('\n\n');
     }
     if(Array.isArray(data.shots)&&data.shots.length===3&&data.shots.every((r:any)=>typeof r?.action==='string'&&Number.isInteger(r.seconds))){
       let from=0;
       return data.shots.map((r:{seconds:number;action:string;framing?:string})=>{const start=from;from+=r.seconds;return start+'–'+from+' 秒　'+r.action+(r.framing?'\n机位建议 · '+r.framing:'')}).join('\n\n');
     }
   }catch{/* Other task types can return prose. */}
   return /^[\s]*[\[{]|^\s*```/.test(text)?'导演回复尚未形成可用分镜。请核对素材和时间范围后重试。':text;
 };
 const preview=async()=>{
   if(!projectId || !question.trim())return;
   display(null);reply(undefined);
   const receipt=await call<Result<'hermes:submit'>>('hermes:submit',{
     projectId,requestBody:question.trim(),planningMode:'LOCAL_PREVIEW',workflowType:'IMAGE',transport:'CLI_ONESHOT',
   });
   const saved=await call<Result<'hermes:query'>>('hermes:query',{projectId,taskId:receipt.taskId});
   display(saved??receipt);
 };
 const [edit,setEdit]=useState(''),[checks,tested]=useState<Record<string,string>>({});
 const pending=useRef(false);
 async function run(task:string,fn:()=>Promise<void>){
   if(pending.current)return;
   pending.current=true;setBusy(task);show('');
   try{await fn()}catch(e){show(failure(e))}finally{pending.current=false;setBusy('')}
 }
 async function refresh(){
   const rows=await Promise.allSettled([
    call<Result<'app:info'>>('app:info').then(showInfo),
    call<{role:string}>('auth:session').then(s=>setAdmin(['OWNER','ADMIN'].includes(s?.role))),
    call<Result<'worker:health'>>('worker:health').then(showWorker),
    call<Result<'authority:status'>>('authority:status').then(showAgent),
    call<Result<'clientApi:list'>>('clientApi:list').then(setAccounts),
    call<Result<'credits:status'>>('credits:status').then(setCredits),
    ...(projectId?[call<Result<'commercial:budget'>>('commercial:budget',{projectId}).then(setBudget)]:[])
   ]);
   if(rows.some(r=>r.status==='rejected'))show('部分服务未返回状态，请稍后刷新。');
 }
 useEffect(()=>{
   const d=modal.current!;d.showModal();
   void run('读取本机状态…',refresh);
   return ()=>d.close();
 },[]);
 async function check(p:Account){
   let line='';
   if(p.id==='deepseek'){
     const result=await call<Result<'clientApi:brainStatus'>>('clientApi:brainStatus');
     line=result.visible? result.model+' 已列出，'+(result.rates?'已读取计费项。':'费用仍需核实。'):
       result.status==='BINDING_MISMATCH'?'旧授权地址与生产服务不一致，未转发密钥。':'未找到当前模型，请核对账户授权。';
   }else{
     const r=await call<Result<'clientApi:test'>>('clientApi:test',{provider:p.id});
     line=r.status==='PASS'&&r.videoModels?.length?'账户可见模型 · '+r.videoModels.join('、'):
       '未取得模型目录'+(r.httpStatus?' · HTTP '+r.httpStatus:'');
   }
   tested(prev=>({...prev,[p.id]:line}));
 }
 function renderAccount(p:Account){
   const configured=p.fields.some(f=>f.kind==='secret'&&f.configured);
   return <div className="wtbox" key={p.id}>
    <div className="wtrow"><strong>{providers[p.id]||p.label}</strong><small>{!configured?'未配置':p.enabled?'已配置':'已停用'}</small></div>
    <p>{p.fields.filter(f=>f.kind==='text').map(f=>f.value).join(' · ')}</p>
    {checks[p.id]&&<p>{checks[p.id]}</p>}
    {admin&&<div className="wtrow"><button disabled={!!busy} onClick={()=>setEdit(edit===p.id?'':p.id)}>{edit===p.id?'取消':configured?'管理授权':'配置本机授权'}</button>
     {configured&&<button disabled={!!busy||!p.enabled||info?.offline!==false} onClick={()=>void run('读取服务目录…',()=>check(p))}>查询模型</button>}
    </div>}
    {edit===p.id&&admin&&<form autoComplete="off" onSubmit={e=>{
      e.preventDefault();const form=e.currentTarget;
      const fields=Object.fromEntries(new FormData(form).entries());form.reset();setEdit('');
      void run('保存中…',async()=>{await call('clientApi:save',{provider:p.id,fields});tested({});await refresh();show('已保存到本机。请查询模型以核对账户。')});
    }}>
     {p.fields.map(f=><label key={f.key}>{f.label}
       <input required={f.kind!=='secret'||!configured} autoComplete="off" name={f.key} type={f.kind==='secret'?'password':'text'}
         placeholder={f.kind==='secret'&&configured?'留空保留本机密钥':''} defaultValue={f.kind==='secret'?'':f.value}/>
     </label>)}
     <div className="wtrow"><button disabled={!!busy} className="wtprimary" type="submit">保存到本机</button>
     {configured&&<button type="button" disabled={!!busy} onClick={()=>void run('更新授权…',async()=>{
       await call('clientApi:setEnabled',{provider:p.id,enabled:!p.enabled});tested({});setEdit('');await refresh();
     })}>{p.enabled?'停用此服务':'启用此服务'}</button>}</div>
    </form>}
   </div>;
 }
 return createPortal(<dialog className="worktools" ref={modal} aria-label="工作助手" onCancel={e=>{e.preventDefault();dismiss()}}>
   <div className="wtrow"><h2>工作助手</h2><small>{!info?'读取中':info.offline?'离线运行':'本机运行 · 可连接云端'}</small>
   <button className="wtclose" aria-label="关闭工作助手" onClick={dismiss}>×</button></div>
   <div className="wtpages">{pages.map(p=><button key={p} aria-pressed={page===p} onClick={()=>{select(p);setEdit('');show('')}}>{p}</button>)}</div>
   <div className="wtbody">
   {page==='本机助手'&&<>
    <strong>创作助手如何分工</strong>
    <p>Hermes 根据拆镜结果和商品要求编排动作与机位。Pi 在交给剪映前清点镜头和授权。到「分镜」审核剧情，到「作品」导出素材包并打开剪辑软件。</p>
    <strong>想解决什么问题？</strong><p>本机问答不扣费。在项目中可试排三镜，输入如 0–3秒、3–8秒、8–12秒及各段动作，可锁定时长和动作，由 Hermes 建议机位。</p>
    <form onSubmit={e=>{e.preventDefault();if(!question.trim())return;void run('助手正在回答…',async()=>{
      display(null);reply(undefined);reply(await call<Result<'companion:ask'>>('companion:ask',{question:question.trim(),projectId,lang:'zh'}));
    })}}>
     <label><input aria-label="问本机助手" value={question} onChange={e=>ask(e.target.value)} maxLength={1000} placeholder="例如，如何给我的作品加字幕？"/></label>
     <div className="wtrow"><button type="submit" className="wtprimary" disabled={!question.trim()||!!busy}>发送问题</button>{projectId&&<button type="button" disabled={!question.trim()||!!busy||agent?.adapter!=='HERMES_CLI'} onClick={()=>void run('Hermes 正在本机起草分镜…',preview)}>本地三镜试排</button>}</div>
    </form>
    {answer&&<div className="wtbox"><small>{labels[answer.source]}{answer.source==='llm'?' · 草稿需核对事实':''}</small><p>{answer.answer||'本机模型没有返回答案，请检查运行状态。'}</p></div>}
    {projectId&&<button disabled={!!busy} onClick={()=>void run('读取项目记录…',async()=>{
      const r=await call<Result<'hermes:query'>>('hermes:query',{projectId});
      if(r)display(r);else show('此项目还没有导演任务。');
    })}>查看最近的导演任务</button>}
    {draft&&<div className="wtbox"><strong>Hermes · {draft.state==='SUCCEEDED'?'草案待核对':draft.state==='RUNNING'?'执行中':'未取得可用结果'}</strong>
    <p>{draft.modelRoute?.mode==='LOCAL_PREVIEW'?'本机试排 · 未提交视频生成':'项目方案 · 采用前核对真实动作和手部接触'}</p>
    <p style={{whiteSpace:"pre-wrap",overflowWrap:"anywhere",lineHeight:1.7}}>{draftText(draft.resultText)||(draft.state==='FAILED'?'无法确认有效分镜，请核对时段与动作后再试。':'请检查本机模型和可用内存。')}</p></div>}
   </>}
   {page==='模型服务'&&<>
    <p>素材分析与初排在本机完成。文案可选 DeepSeek Flash，复杂审阅优先评估 Lazu GPT-6.3 Astra。外发授权或结算不明时，云端任务保持暂停。</p>
    <p>查询只读取账户模型目录和可用计费项。实际生成和结算需在项目中核验。新电脑需单独授权。</p>
    {info?.offline&&<p>离线模式已阻止外部请求。需要联网时，用 START_LIONOS.cmd 正常启动。</p>}
    {!admin&&<p>仅管理员可以管理授权。</p>}
    {accounts.filter(p=>Object.hasOwn(providers,p.id)).map(renderAccount)}
    <details><summary>其他已接入的配置项</summary><p>保存配置不会自动启用生产能力。</p>
    {accounts.filter(p=>!Object.hasOwn(providers,p.id)).map(renderAccount)}</details>
   </>}
   {page==='项目费用'&&<>
    <div className="wtbox"><strong>本地积分 · {credits?.balance??'—'}</strong><p>本机记录 {credits?.entryCount??'—'} 笔。自有 API 账户的实际消费以服务商结算为准。</p></div>
    {!projectId?<p>打开项目后可查看该项目的授权与费用。</p>:budget&&<>
     <div className="wtbox"><strong>{budget.independentRound?'本轮独立预算':'当前项目'} · {budget.approvedAt?money(budget.authorizedCny):'尚未授权'}</strong>
      <p>已结算 {money(budget.spentCny)}　已预留 {money(budget.reservedCny)}　可用 {money(budget.remainingCny)}</p>
      <p>待结 {budget.pendingCount} 笔 · 原图{budget.cloudProductPhotosAuthorized?'已允许发送至已授权视频服务':'仅限本地'}</p>
      {budget.independentRound&&<p>历史待结 {budget.earlierPending} 笔，保留原始账目。本轮仅记录新增消费，不会自动充值。</p>}
      {budget.unbounded&&<p>有任务无法确定费用上界，暂不提交新请求。</p>}
     </div>
     {admin&&!budget.independentRound&&!budget.unsettled&&<details><summary>设置本项目预算</summary>
      <form onSubmit={e=>{e.preventDefault();const f=new FormData(e.currentTarget);void run('等待本机确认…',async()=>{
       await call('commercial:authorize',{projectId,amountCny:f.get('amount'),cloudProductPhotosAuthorized:f.has('cloud'),originalWithoutExactReferenceAuthorized:f.has('original')});await refresh();
      })}}>
       <label>预算总额（人民币）<input name="amount" required inputMode="decimal" placeholder="以系统确认窗口为准"/></label>
       <label><input type="checkbox" name="cloud" defaultChecked={budget.cloudProductPhotosAuthorized}/>允许已授权的视频服务处理本品原图</label>
       <label><input type="checkbox" name="original" defaultChecked={budget.originalWithoutExactReferenceAuthorized}/>缺少对标原片时允许替代参考</label>
       <button disabled={!!busy}>核对授权</button>
      </form>
     </details>}
    </>}
   </>}
   {page==='运行与备份'&&<>
    {admin&&<div className="wtbox"><strong>更新雷达</strong>
      <div className="wtrow"><button disabled={!!busy} onClick={()=>void run('检查版本…',async()=>showRadar(await call<Result<'app:agentRadar'>>('app:agentRadar',{})))}>{info?.offline?'查看本机版本与缓存':'检查 Hermes 和 Pi 更新'}</button>
      {radar&&!radar.offline&&radar.agents.some(a=>a.status==='有更新')&&<button disabled={!!busy} onClick={()=>void run('核对发行版本…',async()=>showRadar(await call<Result<'app:agentRadar'>>('app:agentRadar',{prepare:true})))}>准备 OTA 审核单</button>}</div>
      {radar?.agents.map(a=><p key={a.name}>{a.name}　{a.current??'未知'}　{a.status}　{a.target??''}</p>)}
      <small>{radar&&(radar.offline?'离线缓存 ':'查询时间 ')}{radar?.checkedAt}　{radar?.prepared?'已存本机审核单。':''}仅检查版本，不自动安装或推送客户。</small>
    </div>}
    <div className="wtbox"><strong>LION OS {info?.appVersion}</strong>
     <p>媒体服务 · {worker?(worker.alive?'运行中':'未启动'):'未获取'}　Hermes · {agent?.adapter==='HERMES_CLI'?'本机入口已检测':agent?.availability==='REACHABLE'?'服务可达':'未检测到'}</p>
     <div className="wtrow"><button disabled={!!busy} onClick={()=>void run('检测本机工具…',async()=>setApps(await call<Result<'creative:desktopApps'>>('creative:desktopApps')))}>检测剪辑工具</button>
     {admin&&<><button disabled={!!busy} onClick={()=>void run('检查作品库…',async()=>{const d=await call<Result<'works:integrity'>>('works:integrity');show(d.ok?'作品库完整性检查通过。':'检查异常，请保留原库及备份。')})}>检查作品库</button>
     <button disabled={!!busy} onClick={()=>void run('创建数据库备份…',async()=>{const d=await call<Result<'works:backup'>>('works:backup');show('作品数据库已备份至 '+d.path)})}>备份数据库</button></>}</div>
     {apps&&<p>{apps.apps.map(a=>a.label+(a.installed?' 已找到':' 未检测到')).join('　')}<br/>硬件编码实测 · {apps.ffmpeg.usable.join('、')||'未通过，使用 CPU'}</p>}
     {projectId&&<button disabled={!!busy} onClick={()=>void run('Pi 正在核对当前项目…',async()=>{
       inventoryResult(undefined);
       inventoryResult(await call<Result<'creative:piPreflight'>>('creative:piPreflight',{projectId}));
     })}>让 Pi 检查剪辑素材</button>}
     {inventory&&<p>剪映 / CapCut {inventory.installed?'已找到':'未检测到'} · 参考镜头 {inventory.expected} 个 · 已授权本机剪辑 {inventory.licensed} 段 · 合格生成候选 {inventory.videos} 段。本次只核对素材，未自动剪辑。</p>}
    </div>
    <p>数据库备份不包含素材。迁移完整项目请使用目录内的 BACKUP_LIONOS.cmd。分享空白应用时，请使用独立的干净发行目录。</p>
   </>}
   </div>
   <div className="wtrow wtstatus"><span role="status">{busy||message}</span><button disabled={!!busy} onClick={()=>void run('正在刷新…',refresh)}>刷新状态</button></div>
 </dialog>,document.body);
}
