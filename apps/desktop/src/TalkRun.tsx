import {useEffect,useRef,useState} from 'react';
import {call} from './api.ts';
import {SignalOrb} from './SignalOrb.tsx';
import './talk.css';

type Line={text:string;a:number;b:number;review:boolean};
type Result={id:string;stage:string;pct:number;roles:string[];movie?:string;clean?:string;selected:number;count:number;plan?:{lines:Line[];seconds:number;removed:unknown[];draft?:Record<string,number>}};
export const interview=(projectId:string,op:string,params:Record<string,unknown>={})=>call<Result|null>('works:interview',{projectId,op,...params});
const states:Record<string,string>={inspect:'读取音画',listen:'识别原声',cut:'剪除重复与停顿',titles:'排版字幕',draft:'整理可编辑工程',verify:'检查音画',verified:'保存到作品',paused:'已暂停',pausing:'等待当前步骤停靠',stopping:'停止中',cancelled:'已停止',working:'继续处理',failed:'处理未完成，请检查视频音轨与剩余空间',interrupted:'上次处理已中断',done:'口播作品'};
const jobs:[string,string][]=[['listen','听写'],['cut','剪辑'],['titles','字幕'],['draft','工程'],['verify','审片']];
const url=(s:string)=>encodeURI('file:///'+s.replaceAll('\\','/')).replaceAll('#','%23').replaceAll('?','%3F');
export function TalkRun({project,signal}:{project:string;signal:{tick:number;index?:number}}){
 const [v,set]=useState<Result|null>(null),[i,choose]=useState(-1),[text,edit]=useState(''),[clean,swap]=useState(false),[error,warn]=useState(''),[info,label]=useState(''),[replay,reveal]=useState(-1);
 const [motion,toggle]=useState(()=>localStorage.getItem('lion.motion')!=='off'&&!matchMedia('(prefers-reduced-motion:reduce)').matches);
 const movie=useRef<HTMLVideoElement>(null),input=useRef<HTMLInputElement>(null);
 const key='lion.play.'+project;
 const [rev,tick]=useState(0);
 useEffect(()=>{
  let live=true,t=0;
  async function poll(){
   try{
    const a=await interview(project,'status');if(!live||!a)return;
    set(a);
    if(!['done','cancelled','failed','interrupted'].includes(a.stage))t=window.setTimeout(poll,420);
   }catch{if(live)warn('无法读取作品，请重新打开最近创作。')}
  }
  void poll();return()=>{live=false;clearTimeout(t)}
 },[project,signal.tick,rev]);
 useEffect(()=>{if(replay>=0){const t=setTimeout(()=>reveal(replay===2?-1:replay+1),1400);return()=>clearTimeout(t)}},[replay]);
 function focus(n:number){
   const x=v?.plan?.lines[n];if(!x)return;
   choose(n);edit(x.text);
   if(movie.current){movie.current.pause();movie.current.currentTime=x.a}
   setTimeout(()=>{input.current?.focus();input.current?.select()},80)
 }
 useEffect(()=>{if(signal.index!=null&&v?.stage==='done')focus(signal.index)},[signal.tick]);
 async function cmd(op:string){
  try{
   warn('');const a=await interview(project,op,{index:i,text});set(a);tick(x=>x+1);
   if(op!=='folder'){choose(-1);reveal(-1)}
  }catch{warn('未能保存。请确认本机空间充足后重试。')}
 }
 if(!v)return null;
 const done=v.stage==='done',p=v.plan,active=jobs.findIndex(j=>j[0]===v.stage);
 return <section className="voiceCut">
  <header><strong>{states[v.stage]}{done?'　v'+(v.selected+1):'　'+v.pct+'%'}</strong>
   <button onClick={()=>{localStorage.setItem('lion.motion',motion?'off':'on');toggle(!motion);reveal(-1)}}>{motion?'关闭动效':'开启动效'}</button></header>
  {!done&&<><progress max={100} value={v.pct}/>
  <div className={motion?'orbit':'still'}>{jobs.filter(([id])=>v.roles.includes(id)).map(([id,title])=><button key={id} onClick={()=>label(title+' · '+(v.stage===id?'正在处理':v.roles.indexOf(id)<v.roles.length-1?'已完成':'请查看任务状态'))}>
  {motion&&<SignalOrb small phase={jobs[active]?.[0]===id?'thinking':'done'}/>}{title}</button>)}</div>
  <small>{info}</small>
  {['paused','failed','cancelled','interrupted'].includes(v.stage)?<button onClick={()=>cmd('resume')}>继续处理</button>:<button onClick={()=>cmd('pause')}>暂停</button>}
  <button onClick={()=>cmd('cancel')}>停止</button></>}
  {done&&p&&<div className="take"><div className={replay===0?'shine':''}>
   {replay===0&&<b>↖ 画面</b>}
   <video ref={movie} controls playsInline key={v.movie+String(clean)} src={url((clean?v.clean:v.movie)!)}
    onLoadedMetadata={e=>{const a=e.currentTarget;const at=Number(localStorage.getItem(key))||0;a.currentTime=at>=a.duration-.15?0:at}}
    onTimeUpdate={e=>localStorage.setItem(key,String(e.currentTarget.currentTime))}/>
   <button onClick={()=>swap(!clean)}>{clean?'字幕版':'无字幕版'}</button>
   <button onClick={()=>cmd('folder')}>查看文件</button>
  </div><div>
   <div className={replay===1?'shine':''}>{replay===1&&<b>↖ 时间线</b>}
   <strong>{p.seconds.toFixed(1)} 秒　原声</strong><p>{p.removed.length?'精剪 '+p.removed.length+' 处':'未发现需要自动移除的长停顿或重复'} · {p.lines.length} 条字幕</p>
   <p>{p.draft?'已生成多轨草稿，桌面兼容性待确认。':'桌面草稿未生成。'}可用剪辑工程与字幕文件已保存。</p>
   {motion&&<button onClick={()=>reveal(replay<0?0:-1)}>{replay>=0?'跳过成果回放':'成果回放'}</button>}
   <button disabled={!v.selected} onClick={()=>cmd('undo')}>撤销</button><button disabled={v.selected+1>=v.count} onClick={()=>cmd('redo')}>恢复</button></div>
   <div className={replay===2?'shine':''}>{replay===2&&<b>↖ 字幕</b>}
   <p>点击字幕重听并修改　<small>◆ 请核对专名与读音</small></p>
   {i>=0&&p.lines[i]&&<div className="fixLine"><label>第 {i+1} 句<input aria-label="修改字幕" ref={input} value={text} maxLength={42} onChange={e=>edit(e.target.value)}/></label>
    <button disabled={!text.trim()||text.trim()===p.lines[i].text} onClick={()=>cmd('edit')}>仅改这一句</button><button onClick={()=>choose(-1)}>取消</button></div>}
   <div className="lines">{p.lines.map((x,n)=><button key={n} aria-pressed={n===i} onClick={()=>focus(n)}><small>{x.a.toFixed(1)}s {x.review?'◆':''}</small>{x.text}</button>)}</div></div>
  </div></div>}
  {error&&<p role="alert">{error}</p>}
 </section>
}

