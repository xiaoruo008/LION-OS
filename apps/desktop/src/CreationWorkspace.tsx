import {TalkRun,interview} from './TalkRun.tsx';
import {CatalogRun,runCatalog} from './CatalogRun.tsx';
import {NativeBoard,getBoard,type Board} from './NativeBoard.tsx';
import {StoryPanel} from './StoryPanel.tsx';
import type {Story} from '../../../packages/core/src/ipc/story.ts';
import { useEffect, useRef, useState } from 'react';
import {bridge,call,type AnalysisRow,type AssetRow,type ProductTruthRow,type ProjectRow,type ReferenceRow} from './api.ts';
import {directorDictation,directorCommand,selectedFilm} from './director-commands.ts';
import {useLocalDictation} from './use-local-dictation.ts';
import {SignalOrb,type Phase} from './SignalOrb.tsx';
import {WorkTools} from './WorkTools.tsx';

type FileRole='demo'|'product'|'benchmark'|'own'|'music'|'notes';
type Attachment={path:string;kind:string;role:FileRole};
type Edit={contact?:boolean;assetId:string;inMs:number;durationMs:number;text:string;lock?:boolean;order?:number;shotId?:string};
type Media=AssetRow & {src:string};
function TrimPreview({src,cut}:{src:string;cut:Edit}) {
 const ref=useRef<HTMLVideoElement>(null);
 const first=cut.inMs/1000,last=first+cut.durationMs/1000;
 useEffect(()=>{
  const v=ref.current;
  if(!v||!Number.isFinite(first)||!Number.isFinite(last))return;
  const seek=()=>{v.pause();v.currentTime=Math.max(0,Math.min(first,v.duration))};
  if(v.readyState>=1)seek();
  else v.addEventListener('loadedmetadata',seek,{once:true});
  let frame=0;
  const watch=()=>{
   if(v.currentTime>=last){v.pause();return}
   if(!v.paused)frame=requestAnimationFrame(watch);
  };
  const play=()=>{
   if(v.currentTime<first||v.currentTime>=last)v.currentTime=first;
   cancelAnimationFrame(frame);frame=requestAnimationFrame(watch);
  };
  v.addEventListener('play',play);
  return ()=>{cancelAnimationFrame(frame);v.removeEventListener('loadedmetadata',seek);v.removeEventListener('play',play);v.pause()};
 },[src,first,last]);
 return <video aria-label="预览所选区间" ref={ref} controls preload="metadata" src={src}/>;
}
type Session={workspaceId:string;userId:string};
type Evidence={fact:string;assetId:string;angle:string;hash:string;version:number};
type Inspection={photos:{assetId:string;sha256:string;text:string[]}[];comparison:{assetIds:string[];observation:string|null}[]};
const fileUrl=(path:string)=>encodeURI('file:///'+path.replaceAll('\\','/')).replaceAll('#','%23').replaceAll('?','%3F');
const sec=(ms:number)=>+(ms/1000).toFixed(2);
const leaf=(path:string)=>path.split(/[\\/]/).pop()!;
function attachment(path:string):Attachment{
  if(/\.(jpe?g|png|webp|bmp|tiff?)$/i.test(path))return {path,kind:'image',role:'product'};
  if(/\.(mp4|mov|mkv|webm|avi|m4v)$/i.test(path))return {path,kind:'video',role:'benchmark'};
  if(/\.(mp3|wav|aac|m4a|flac|ogg)$/i.test(path))return {path,kind:'audio',role:'music'};
  return {path,kind:/\.(txt|md|csv)$/i.test(path)?'text':'document',role:'notes'};
}
const icons={
  add:'M12 4v16M4 12h16',send:'M12 20V4m-7 7 7-7 7 7',close:'M6 6l12 12M6 18 18 6',recent:'M3 11a9 9 0 1 1 2.2 7M3 5v6h6M12 7v6l4 2',
  mic:'M9 6a3 3 0 0 1 6 0v6a3 3 0 0 1-6 0zM5 11v1a7 7 0 0 0 14 0v-1M12 19v3',
  sound:'M4 9h4l5-4v14l-5-4H4zM16 9q3 3 0 6M19 6q6 6 0 12',stop:'M6 6h12v12H6z',coin:'M12 2l9 10-9 10L3 12zM7 12h10',
};
function Icon({name}:{name:keyof typeof icons}){return <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={icons[name]}/></svg>}
const angles=['正面','背面','左侧','右侧','顶部','底部','左前 45°','右前 45°','部件特写','整体','待核对'];
function friendly(e:unknown){
 const m=String(e);
 if(/派生片段|请换镜头|限制素材|复核原镜头/.test(m))return '这段画面与受限素材重合，已停在导出前。请核对来源并换用其他镜头。';
 if(/声|音频|配音|旁白/.test(m))return '音频没有准备好。请缩短配音，或换一段可播放的音频。';
 if(/文件|上传|素材|路径|允许/.test(m))return '有文件无法使用。请用加号重新选取原文件，剪辑请使用自有 MP4。';
 if(/时长|镜头范围/.test(m))return '镜头越界或总时长不在 5 至 60 秒内，请调整后再试。';
 if(/权限|会话|授权/.test(m))return '当前账号没有这项权限，请联系管理员开通。';
 return '这一步没有完成，已保存的资料仍在。请重新打开最近创作查看。';
}
function describe(value:unknown){
 const s=String(value??'').trim();
 return !s || /^(unknown|null|none)|[{}]|<think>|\.tsx|[A-Z]:\\|(?:api|provider|token|dashboard)\b/i.test(s)?'待核对':s.slice(0,320);
}
function structure(index:number,count:number){
 const i=index===0?0:index===count-1?4:Math.min(3,1+Math.floor((index-1)*3/Math.max(1,count-2)));
 return [
   ['建立需求','Start with an everyday problem in an original setting','Show the need before introducing the product'],
   ['亮出商品','Reveal the actual item in context','Keep the whole silhouette in frame as a person brings it into view'],
   ['演示用途','Demonstrate one confirmed use','Follow the operator through one continuous, physically plausible action'],
   ['验证细节','Move close to the selected feature','Hold focus on its texture and real connections, then return to the full object'],
   ['呈现结果','Finish with the outcome','End on the product in its actual setting with space for a call to action'],
 ][i]!;
}
type Review={rank?:undefined|{order:{id:string;score:number}[]};inherited?:{id:string;from:string;kind:string;text:string;detail?:{hash:string;angle:string}}[];licensed?:string[];rules:{digest:string;state:string;reason:string;fromMs:number;toMs:number}[];
 versions:{id:string;exportId:string;timelineId:string;version:number;digest:string;clips:{assetId:string;digest:string;startMs:number;durationMs:number;inMs:number}[]}[];
 turns:{role:string;content:string}[];notes:{id:string;from:string;kind:string;text:string;detail?:{hash:string;angle:string}}[]};
type Direction={shotId:string;guideTimes?:number[];role:string;action:string;original:string;assetId:string;hash:string;camera:string;needs:string;durationMs:number;caption:string};
type Memory={directorPlan?:{shots:Direction[];refId:string;analysisId:string;skuId:string;projectId:string;reference:string};
 motionReviews?:{source:string;sha256:string;why:string;check:number;verdict:string}[];
 memoryOrigin?:{notes:Review['notes']};productConstraints?:{approved?:string[];notes:string;demo:string;evidence:{id:string;timeMs:number}[]}};
const blankReview:Review={rules:[],versions:[],turns:[],notes:[]};
const editable=(r:Review,a:Media)=>a.role==='MOTION_GRAPHIC'||a.role==='OWN_FOOTAGE'||(a.role==='MOTION_REFERENCE'&&r.licensed?.includes(a.assetId));
const blocked=(r:Review,a:Media,c?:Edit)=>r.rules.some(x=>x.digest===a.digest.replace(/^sha256-/,'')&&
  (!c||c.inMs<x.toMs&&c.inMs+c.durationMs>x.fromMs));
const localKey=(id:string)=>'lion.v5.selected.'+id;
const reviewStyle=`.projects{position:fixed!important;top:72px!important;left:24px!important;right:auto!important;max-height:calc(100vh - 106px);overflow:auto;width:min(330px,88vw);padding:18px!important}.projects input{padding:10px;width:100%;border:1px solid #dce3eb;border-radius:13px}.projects article,.notes article{border-bottom:1px solid #e6ebf1;padding:8px 0}.projects article button:not(:first-child){display:inline-flex;width:auto;font-size:12px}.resume{margin:12px auto;display:flex!important;max-width:82%;text-align:left}.steps{display:flex;flex-wrap:wrap;gap:6px}.steps button{padding:3px;width:79px;display:block;font-size:11px}.steps img{width:76px;display:block;height:38px;object-fit:contain}.notes,.check{line-height:1.7;font-size:14px;text-align:left}.notes{max-width:720px;margin:auto}.check p{margin:9px 0}.check button,.notes button,.resume{background:#f2f6fb;border-radius:14px;padding:8px 14px;margin-right:5px}.check button[aria-pressed=true]{color:white;background:#233e59}.check .steps button{padding:2px;margin:0}.check button,.notes button,button.resume{background:#1a2736;color:#e0eef8;border:1px solid #344354}.check button[aria-pressed=true]{background:#32516f;border-color:#629ac6}.projects input{background:#121d28;color:white;border-color:#334a62}.panel .check>button{display:inline-flex;margin-bottom:6px}.check .steps button{border-radius:8px;overflow:hidden}.split:has(.check)>video{max-height:53vh;height:53vh;object-fit:contain}.hero+.resume{margin:12px auto;justify-content:center}.check>p{font-size:14px}.notes button{margin:5px 0}.check>.steps{gap:3px}`;
export function CreationWorkspace(){
 const [talk,setTalk]=useState(false),[signal,ping]=useState<{tick:number;index?:number}>({tick:0});
 const [wake,showWake]=useState(false),[key,bind]=useState(localStorage.getItem('lion.wake')||'Control+Alt+L'),[hint,guide]=useState('仅操作当前 LION 窗口。语音在本机识别，需允许使用麦克风。');
 const [terms,glossary]=useState(''),held=useRef(false),sendSpoken=useRef(false);
 const [account,setAccount]=useState<Session>(),[points,setPoints]=useState<number>(),[recent,setRecent]=useState<ProjectRow[]>([]);
 const [tools,openTools]=useState(false);
 const [list,setList]=useState(false), [project,setProject]=useState<ProjectRow>(),[truth,setTruth]=useState<ProductTruthRow>();
 const [text,setText]=useState(''),[answer,setAnswer]=useState(''),[phase,setPhase]=useState<Phase>('idle');
 const [files,setFiles]=useState<Attachment[]>([]),[media,setMedia]=useState<Media[]>([]),[refs,setRefs]=useState<ReferenceRow[]>([]);
 const [analysis,setAnalysis]=useState<AnalysisRow>(),[index,setIndex]=useState(0),[selected,select]=useState(0);
 const [fact,setFact]=useState(''),[name,setName]=useState(''),[angle,setAngle]=useState('待核对');
 const [inspection,inspect]=useState<Inspection>();
 const [tab,setTab]=useState(''),[folder,setFolder]=useState(''),[clip,setClip]=useState(''),[speaking,speak]=useState(false);
 const [edits,setEdits]=useState<Edit[]>([]),[past,undo]=useState<Edit[][]>([]),[future,redo]=useState<Edit[][]>([]);
 const [overhead,setOverhead]=useState(false);
 const [caption,setCaption]=useState(false),[voice,setVoice]=useState(''),[music,setMusic]=useState(''),[words,setWords]=useState('');
 const [align,setAlign]=useState(false),[spoken,setSpoken]=useState<{startMs:number;endMs:number;text:string}[]>([]);
 const [busy,setBusy]=useState(false);
 const [making,setMaking]=useState(false);
 const [work,setWork]=useState({state:'idle',completed:0});
 const control=async(command:string)=>{
    if(!project)return;
    setWork(await call<typeof work>('works:studyControl',{projectId:project.projectId,command}));
 };
 useEffect(()=>{
   if(!making)return;
   const id=setInterval(()=>void control('query').catch(()=>{}),700);
   return ()=>clearInterval(id);
 },[making,project?.projectId]);
 const lock=useRef(false), picker=useRef<HTMLInputElement>(null), player=useRef<HTMLVideoElement>(null), message=useRef<HTMLTextAreaElement>(null);
 const [review,setReview]=useState<Review>(blankReview),[query,setQuery]=useState(''),[alias,setAlias]=useState(''),[editing,setEditing]=useState('');
 const [sample,setSample]=useState(''),[archived,setArchived]=useState(false),[mode,setMode]=useState('混合补镜');
 const [silent,setSilent]=useState(localStorage.getItem('lion.mute')==='1');
 const lastAnswer=useRef(''), draftRef=useRef<HTMLVideoElement>(null), motionRef=useRef<HTMLVideoElement>(null), currentProject=useRef('');
 const track=tab==='动作'?motionRef:draftRef;
 useEffect(()=>{
   for(const vid of document.querySelectorAll<HTMLVideoElement>('.panel video'))if(!vid.offsetWidth)vid.pause();
   const panel=document.querySelector<HTMLElement>('.studio .panel');
   if(panel&&!window.matchMedia('(prefers-reduced-motion: reduce)').matches){
     panel.getAnimations().forEach(a=>a.cancel());
     panel.animate([{opacity:.65,transform:'translateY(5px)'},{opacity:1,transform:'none'}],{duration:205,easing:'ease-out'});
   }
   if(tab==='动作'&&project&&account&&cache.motionReviews?.length&&cache.productConstraints?.notes?.includes("P4"))
     localStorage.setItem('lion.fold.'+account.userId,project.projectId);
 },[tab,project?.projectId]);
 useEffect(()=>{
   document.querySelector('.strip [aria-pressed="true"]')?.scrollIntoView({block:'nearest',inline:'center'});
 },[tab,index,analysis]);
 const cache=(truth?.attributes??{}) as Memory;
 const motion=media.filter(a=>a.role==='MOTION_REFERENCE'||a.role==='AI_SHOT');
 const preview=motion.find(a=>a.assetId===sample)??motion.find(a=>a.role==='MOTION_REFERENCE')??motion[0];
 const opinion=cache.motionReviews?.find(a=>a.source===sample&&a.sha256===preview?.digest);
 const notes=[...review.notes,...(review.inherited??[])];
 const required=[...new Set(notes.filter(x=>['PRODUCT_RULE','PRODUCT_CONSTRAINT'].includes(x.kind)&&['UI','CEO_EXTERNAL_CONVERSATION','OWNER_DIRECTIVE'].includes(x.from)).map(x=>x.text))];
 const resume=recent.find(p=>p.status==='ACTIVE'&&p.projectId===localStorage.getItem('lion.last.'+account?.userId))??(recent.filter(p=>p.status==='ACTIVE').length===1?recent.find(p=>p.status==='ACTIVE'):undefined);
 const [batchTick,showBatch]=useState(0);
 const [memoryQuery,findMemory]=useState('');
 const ranked=review.rank?.order??[];
 const matches=ranked.length?ranked.slice(0,3).map(r=>notes.find(n=>n.id===r.id)!).filter(Boolean):notes.filter(n=>n.text.includes(memoryQuery));
 const activeRead=useRef<SpeechSynthesisUtterance|null>(null);
 function stopVoice(){activeRead.current=null;speechSynthesis.cancel();speak(false)}
 function greet(){
   if(currentProject.current||localStorage.getItem('lion.mute')==='1'||speechSynthesis.speaking||document.hidden||lock.current)return;
   const key='lion.greeted.'+account?.userId;
   const last=localStorage.getItem('lion.fold.'+account?.userId);
   const phrase=localStorage.getItem(key)?(resume?.projectId===last&&!!last?'我在。上次的创作已经保存。':resume?'可以从最近创作打开上次的项目。':'今天，想让我帮你完成什么？'):'今天，想让我帮你完成什么？';
   const utter=new SpeechSynthesisUtterance(phrase);utter.lang='zh-CN';
   utter.onstart=()=>{localStorage.setItem(key,'1');speak(true);if(phrase!=='今天，想让我帮你完成什么？')notify(phrase)};
   utter.onend=()=>speak(false);utter.onerror=()=>speak(false);speechSynthesis.speak(utter);
 }
 useEffect(()=>{if(!account)return;const timer=setTimeout(greet,900);return()=>{clearTimeout(timer);speechSynthesis.cancel()}},[account?.userId,!!recent.length]);
 useEffect(()=>{if(project&&clip)localStorage.setItem(localKey(project.projectId),clip)},[clip,project?.projectId]);
 function showMotion(a:Media){track.current?.pause();setSample(a.assetId);setTab('动作')}
 async function tell(){
   const input=text.trim()||'添加资料 · '+files.length+' 项';
   lastAnswer.current='';
   try{await submit()}catch(e){notify(friendly(e),'error')}
   const projectId=currentProject.current;
   if(!projectId)return;
   const answer=lastAnswer.current;
   await call('works:rememberTurn',{projectId,input,answer});
   setReview(await call<Review>('works:creationReview',{projectId}));
 }
 async function changeName(p:ProjectRow){
   const q=await call<ProjectRow>('works:renameProject',{projectId:p.projectId,name:alias});
   setEditing('');if(project?.projectId===p.projectId)setProject(q);await history(account!);
 }
 const voiceInput=useLocalDictation('zh',str=>{if(sendSpoken.current){setText(directorDictation(str));setTimeout(()=>{if(sendSpoken.current&&document.hasFocus()){sendSpoken.current=false;message.current?.form?.requestSubmit()}},180)}else setText(v=>v+directorDictation(str))},()=>{sendSpoken.current=false;held.current=false;notify('未能听清，请检查麦克风权限，或直接输入文字。','error')});
 const listening=voiceInput.state!=='idle';
 useEffect(()=>{
    if(account)void call<boolean>('app:wakeKey',{key}).then(ok=>{if(ok)localStorage.setItem('lion.wake',key);else guide('快捷键已被占用，请换一个组合键。')}).catch(()=>guide('快捷键暂不可用，请点屏幕助手。'));
 },[key,account?.userId]);
 useEffect(()=>bridge().onAppEvent('lion:wake',()=>showWake(true)),[]);
 function takeOver(){
   held.current=false;sendSpoken.current=false;voiceInput.cancel();stopVoice();
   document.querySelectorAll('.lionFocus').forEach(x=>x.classList.remove('lionFocus'));
   document.querySelectorAll<HTMLVideoElement>('.voiceCut video').forEach(x=>x.pause());
   showWake(false)
 }
 useEffect(()=>{
   const esc=(e:KeyboardEvent)=>{if(e.key==='Escape')takeOver()};
   const blur=()=>{if(held.current||sendSpoken.current)takeOver()};
   window.addEventListener('keydown',esc);window.addEventListener('blur',blur);
   return()=>{window.removeEventListener('keydown',esc);window.removeEventListener('blur',blur)}
 });
 useEffect(()=>{if(!held.current&&sendSpoken.current&&voiceInput.state==='recording')void voiceInput.record()},[voiceInput.state]);
 const stage=listening?voiceInput.state==='recording'?'listening':'thinking':phase;
 const progress=useRef('');
 useEffect(()=>{document.querySelector('.center')?.scrollTo(0,0)},[tab,project?.projectId]);
 const photos=media.filter(a=>a.kind==='image' && a.role==='PRODUCT_REFERENCE');
 const sources=media.filter(a=>editable(review,a)&&a.kind==='video'&&
   (!blocked(review,a)||edits.some(c=>c.assetId===a.assetId&&!blocked(review,a,c))));
 const versions=media.filter(a=>a.role==='review_draft');
 const rules=(truth?.attributes?.confirmedDetails??[]) as Evidence[];
 const current=photos[selected];
 const evidence=inspection?.photos.find(a=>a.assetId===current?.assetId&&a.sha256===current?.digest);
 const total=edits.reduce((s,c)=>s+c.durationMs,0);
 const narration=media.find(a=>a.assetId===voice);
 const tooLong=!!voice&&(!narration?.durationMs||narration.durationMs>total);
 const outOfBounds=edits.some(c=>media.some(a=>a.assetId===c.assetId&&blocked(review,a,c))||c.inMs<0||c.durationMs<250||c.inMs+c.durationMs>(sources.find(a=>a.assetId===c.assetId)?.durationMs??0));
 const ref=refs.find(r=>r.refId===analysis?.refId);
 const refVideo=media.find(a=>a.assetId===ref?.localAssetId);
 const shot=analysis?.shots[index];
 const isRamp=cache.productConstraints?.notes?.includes('P4')&&cache.productConstraints.notes.includes('行走面');
 const faces=isRamp?<div className="face-note"><div><b>使用 · 灰色踏面向上</b>狗爪接触灰色丝圈面。黑色支撑在下方。</div><div><b>收纳 · 翻到黑色背面向上</b>朝踏面的反面折。两端背贴背，再合中间。</div></div>:null;
 const roleKey='lion.source.'+project?.projectId+'.'+truth?.skuId+'.'+current?.digest;
 const [types,assignType]=useState<Record<string,string>>({});
 const guess=(evidence?.text?.join(' ').trim().length??0)>=18?'详情图':'待核对';
 const inferred=types[roleKey]??localStorage.getItem(roleKey)??guess;
 const active=versions.find(a=>a.assetId===clip)??versions.findLast(a=>!blocked(review,a))??versions.at(-1);
 const draftInfo=review.versions.find(v=>v.id===active?.assetId&&v.digest===active.digest);
 const [showLegacy,toggleLegacy]=useState(false);
 const [orderStatus,showOrder]=useState<import('../../../packages/core/src/ipc/contract.ts').IpcMap['works:orderStatus']['res']>(null);
 const [focusShot,focusOnly]=useState(0);
 const [filmVersion,selectFilm]=useState(0);
 const [board,setBoard]=useState<Board|null>(null),[assistant,setAssistant]=useState(false);
 useEffect(()=>{selectFilm(0)},[project?.projectId,board?.runId,board?.cuts?.length]);
 useEffect(()=>{
  const id=project?.projectId;if(!id){setBoard(null);return}
  let active=true;let timer:number|undefined;
  const load=async()=>{try{const v=await getBoard(id);if(active){setBoard(v);if(v)timer=window.setTimeout(load,2300)}}catch{if(active){setAssistant(false);setBoard(null)}}};
  void load();return()=>{active=false;clearTimeout(timer)}
 },[project?.projectId,tab]);
 const [trialIndex,setTrialIndex]=useState(0);
 const reviewSrc=orderStatus?.clips?.[trialIndex]?.url??orderStatus?.partial;
 useEffect(()=>{
   const projectId=project?.projectId;
   showOrder(null);
   if(!projectId||tab!=='作品')return;
   let stopped=false;
   const refresh=()=>void call<typeof orderStatus>('works:orderStatus',{projectId}).then(s=>{if(!stopped)showOrder(s)}).catch(()=>{});
   refresh();const timer=setInterval(refresh,4000);
   return ()=>{stopped=true;clearInterval(timer)};
 },[project?.projectId,tab]);
 const panels=[['拆镜',refs.length],['商品',photos.length],['分镜',analysis && photos.length],['动作',motion.length],['记忆',1],['剪辑',sources.length],['作品',versions.length]] as const;
 function notify(s:string,p:Phase='done'){lastAnswer.current=s;setPhase(p);setAnswer(s)}
 function reset(){setTalk(false);glossary('');
  inspect(undefined);setReview(blankReview);setSample('');currentProject.current='';findMemory('');setMode('混合补镜');setGap(undefined);setSupply('');
  setList(false);setProject(undefined);setTruth(undefined);setName('');setFact('');setFiles([]);setMedia([]);setRefs([]);setAnalysis(undefined);
  focusOnly(0);setIndex(0);select(0);setAngle('待核对');setTab('');setFolder('');setText('');setClip('');setEdits([]);undo([]);redo([]);setOverhead(false);setCaption(false);setVoice('');setAlign(false);setSpoken([]);setMusic('');setWords('');notify('','idle');
  stopVoice();message.current?.focus();
 }
 async function run(action:()=>Promise<void>){
  if(lock.current)return;
  lock.current=true;setBusy(true);setPhase('thinking');
  try{await action();setPhase(p=>['thinking','analysis','render'].includes(p)?'done':p)}
  catch(e){notify(friendly(e),'error')}
  finally{progress.current='';lock.current=false;setBusy(false)}
 }
 async function history(me:Session){
   const allowed=await call<{customerId:string}[]>('customer:list');
   const projects=await call<ProjectRow[]>('works:listProjects',{workspaceId:me.workspaceId});
   setRecent(projects.filter(p=>allowed.some(c=>c.customerId===p.customerId)&&p.customerId!=='cus_internal_legacy'));
 }
 useEffect(()=>{
   void call<Session>('auth:session').then(async me=>{if(!me)throw Error();setAccount({workspaceId:me.workspaceId,userId:me.userId});await history(me)}).catch(()=>notify('无法打开工作空间，请重新启动。','error'));
   void call<{balance:number}>('credits:status').then(r=>setPoints(r.balance)).catch(()=>{});
   const off=bridge().onSelectedFiles(paths=>{if(!lock.current)setFiles(old=>[...new Set([...old.map(f=>f.path),...paths])].slice(0,24).map(p=>old.find(f=>f.path===p)??attachment(p)))});
   const un=bridge().onWorkerEvent(raw=>{
     const e=raw as {kind:string;refId:string;step:string};
     if(e.kind==='analysis_progress'&&e.refId===progress.current&&progress.current){
       const label:Record<string,string>={probe:'读取画面与声音',scene:'定位镜头切点',extract:'提取关键画面和声音',ocr:'识别画面文字',asr:'转写口播',vlm:'对比每个镜头的前、中、后画面',llm:'整理分镜'};
       notify(label[e.step.split('_')[0]!]??'整理参考片','analysis');
     }
   });
   const esc=(e:KeyboardEvent)=>{if(e.key==='Escape')setList(false)};
   window.addEventListener('keydown',esc);
   return ()=>{off();un();window.removeEventListener('keydown',esc)};
 },[]);
 async function create(goal:string,shortName=''){
   if(!account)throw Error('会话');
   const {workspaceId,userId}=account;
   const key='lion.personal.'+workspaceId+'.'+userId;
   const owners=await call<{customerId:string}[]>('customer:list');
   let customerId=owners.find(c=>c.customerId===localStorage.getItem(key))?.customerId;
   if(!customerId){
     customerId=(await call<{customerId:string}>('customer:create',{name:'个人创作空间',market:null})).customerId;
     localStorage.setItem(key,customerId);
   }
   const p=await call<ProjectRow>('works:createProject',{workspaceId,customerId,name:shortName||goal.replace(/https?:\/\/\S+/g,'').trim().slice(0,32)||'新创作',objective:goal});
   currentProject.current=p.projectId;localStorage.setItem('lion.last.'+account.userId,p.projectId);setProject(p);await history(account);return p;
 }
 async function hydrate(p:ProjectRow){
   const projectId=p.projectId;
   const list=await call<{skuId:string}[]>('works:listProductSkus',{projectId});
   if(list.length>1)throw Error('多商品需要先指定单品');
   const saved=await call<ProductTruthRow|null>('works:getProductTruth',{projectId});
   const items=await call<AssetRow[]>('works:listAssets',{projectId});
   const context=await call<Review>('works:creationReview',{projectId});setReview(context);currentProject.current=projectId;localStorage.setItem('lion.last.'+account?.userId,projectId);
   const assets=await Promise.all(items.filter(a=>['PRODUCT_REFERENCE','BENCHMARK','OWN_FOOTAGE','MOTION_GRAPHIC','review_draft','AI_SHOT','MOTION_GUIDE','MOTION_REFERENCE','LOCAL_EDIT_SOURCE','voiceover'].includes(a.role??'')&&
     (!a.skuId||a.skuId===saved?.skuId)).sort((a,b)=>a.createdAt.localeCompare(b.createdAt)).map(async a=>({
     ...a,src:fileUrl((await call<{absPath:string}>('asset:abs',{assetId:a.assetId})).absPath)})));
   const references=await call<ReferenceRow[]>('competitor:listRefs',{projectId});
   setProject(p);setTruth(saved??undefined);setName(saved?.name??'');setMedia(assets);setRefs(references);
   if(saved)inspect((await call<Inspection|null>('commercial:productReview',{projectId}))??undefined);
   return {assets,references,saved,context};
 }
 const resumedReview=useRef(false);
 useEffect(()=>{
   if(!project&&resume&&account&&!resumedReview.current&&new URLSearchParams(location.search).get('review')==='resume'){
     resumedReview.current=true;void open(resume);
   }
 },[resume?.projectId,account?.userId]);
 async function open(p:ProjectRow){
   reset();
   const v=await interview(p.projectId,'status');
   if(v){setProject(p);setTalk(true);currentProject.current=p.projectId;localStorage.setItem('lion.last.'+account?.userId,p.projectId);ping(x=>({tick:x.tick+1}));notify(v.stage==='done'?'已恢复口播和字幕版本。':'已恢复口播进度。');return}
   const {assets,references,saved,context}=await hydrate(p);
   const dna=(saved?.attributes??{}) as Memory;
   const specific=dna.directorPlan;
   const last=specific?references.find(r=>r.refId===specific.refId):references.length===1?references[0]:undefined;
   const trial=assets.find(a=>a.assetId===dna.motionReviews?.[0]?.source&&a.digest===dna.motionReviews?.[0]?.sha256);
   const demo=assets.find(a=>a.role==='MOTION_REFERENCE');
   if(demo||trial)setSample((demo??trial)!.assetId);
   const restored=last?await call<AnalysisRow|null>('analysis:get',{refId:last.refId}):null;
   if(restored)setAnalysis(restored);
   const plot=restored&&saved&&assets.some(a=>a.role==='PRODUCT_REFERENCE')?
      await call<Story>('works:story',{action:'get',projectId:p.projectId,skuId:saved.skuId,analysisId:restored.analysisId}).catch(()=>null):null;
   const imported=assets.filter(a=>!blocked(context,a)&&editable(context,a)&&a.kind==='video');
   const pick=localStorage.getItem(localKey(p.projectId));
   const ver=context.versions.find(v=>v.id===pick)??context.versions[0];
   const previous=assets.find(a=>a.assetId===ver?.id&&a.digest===ver.digest&&a.role==='review_draft');
   const restore=localStorage.getItem('lion.cut.'+p.projectId);
   if(restore){
     const cut=JSON.parse(restore);
     if(cut.sku===saved?.skuId&&cut.clips.every((c:Edit)=>assets.some(a=>a.assetId===c.assetId&&editable(context,a)&&a.kind==='video'&&!blocked(context,a,c)))){
       setEdits(cut.clips);setOverhead(cut.overhead===true);setCaption(cut.caption);setMusic(cut.music);setVoice(cut.voice);setWords(cut.words);
       setAlign(cut.align===true);setSpoken(Array.isArray(cut.spoken)?cut.spoken:[]);
     }
   } else setEdits(auto(imported.filter(a=>a.role!=='MOTION_GRAPHIC')));
   setClip(previous?.assetId??'');
   const native=await getBoard(p.projectId).catch(()=>null);
   if(native?.cuts?.some(v=>v.edit)){setBoard(native);setTab('作品');notify('已打开最新剪辑，可切换版本或继续修改。');return}
   if(plot&&!plot.human&&plot.cells.some(c=>c.image)){
     setTab('分镜');notify('已找回原创剧情。'+(plot.ai?.passed?(plot.auto?'AI 已审，可继续制作候选稿。':'AI 已审，请你确认故事顺序。'):'可逐格修改，再交给 AI 审查。'));return;
   }
   if(native){setBoard(native);setTab('作品');notify('已找回本单分镜和作品，可播放视频或查看商品细节。');return}
   setTab(previous&&!blocked(context,previous)?'作品':trial?'动作':previous?'作品':saved?.attributes.confirmedDetails||assets.some(a=>a.role==='PRODUCT_REFERENCE')?'商品':last?'拆镜':imported.length?'剪辑':'商品');
   notify(previous&&!blocked(context,previous)?'已找回审阅稿和时间线。播放后可继续改剪。':trial?'动作样片待修。作品里保留了被否决的旧稿，分镜中可查看缺口。':saved?.attributes.confirmedDetails?'已找回这个商品的核对记录。后续分镜会沿用已确认的细节。':'已打开上次的创作。');
 }
 function auto(assets:Media[]){
    let left=60000;
    return assets.slice(0,12).flatMap((a,i)=>{
      const durationMs=Math.min(left,a.durationMs??0,6000);
      if(durationMs<250)return [];
      left-=durationMs;return [{assetId:a.assetId,inMs:0,durationMs,text:''}];
    });
 }
 const [gap,setGap]=useState<Direction>(),[supply,setSupply]=useState('');
 const autoPrompt=useRef('');
 function switchShot(n:number){
   if(n!==index){setGap(undefined);setSupply('');if(autoPrompt.current&&text===autoPrompt.current)setText('');autoPrompt.current=''}
   setIndex(n);
 }
 const pendingShot=sources.find(a=>a.assetId===supply);
 function targetShot(link:Direction,route:string){
   if(orderStatus?.site){setTab('作品');return}
   setMode(route);setGap(link);setSupply('');
   if(route==='AI 生成'){
     autoPrompt.current='补拍第 '+(index+1)+' 镜，'+link.action+'。'+link.camera+'，需要 '+sec(link.durationMs)+' 秒。';
     setText(autoPrompt.current);
     notify('已选中这一镜。先确认剧情，再单独做首帧。','waiting');
   }else notify('请从加号添加这一镜的自有视频。建议多留两秒，审核前不加入剪辑。','waiting');
 }
 async function acceptSupply(){
   if(!project||!truth||!analysis||!pendingShot||!gap)return;
   const n=analysis.shots.findIndex(s=>s.shotId===gap.shotId);
   if(n<0||!pendingShot.durationMs||pendingShot.durationMs<gap.durationMs||pendingShot.skuId!==truth.skuId)return;
   if(edits.length>=12)return notify('当前剪辑段已经有 12 镜，请先分段整理。','waiting');
   const next={assetId:pendingShot.assetId,inMs:0,durationMs:gap.durationMs,text:gap.caption,lock:true,order:n,shotId:gap.shotId};
   if(edits.some(c=>c.shotId===gap.shotId&&c.lock))return notify('这一镜已锁定，先解锁再替换。','waiting');
   await call('works:addCorrection',{projectId:project.projectId,targetKind:'SHOT_BINDING',targetId:pendingShot.assetId,
     reason:'用户将实拍绑定到第 '+(n+1)+' 镜，待整片复核。',before:edits.find(c=>c.shotId===gap.shotId)??null,
     after:{...next,sha256:pendingShot.digest,analysisId:analysis.analysisId,referenceHash:gap.hash,mode}});
   const kept=edits.filter(c=>c.shotId!==gap.shotId);
   const insertAt=kept.findIndex(c=>c.order!==undefined&&c.order>n);
   kept.splice(insertAt<0?kept.length:insertAt,0,next);change(kept);
   setSupply('');setGap(undefined);setTab('剪辑');notify('已将实拍放入对应镜头并锁定，其他镜头保留。');
 }
 function change(next:Edit[]){
   undo(s=>[...s.slice(-19),edits]);redo([]);setEdits(next);
 }
 useEffect(()=>{
  if(project&&truth&&edits.length)localStorage.setItem('lion.cut.'+project.projectId,JSON.stringify({clips:edits,sku:truth.skuId,caption,overhead,voice,music,words,align,spoken}));
 },[project,truth,edits,caption,overhead,voice,music,words,folder,align,spoken]);
 async function analyse(r:ReferenceRow){
  setTab('拆镜');setIndex(0);setAnalysis(undefined);
  const refId=r.refId;
  let result=await call<AnalysisRow|null>('analysis:get',{refId});
  if(!result || !result.summary.registeredVideoVerified){
    progress.current=refId;notify('正在完整解码参考视频…','analysis');
    const out=await call<{ok:boolean;analysis:AnalysisRow|null}>('analysis:run',{refId});
    result=out.analysis;
    if(!out.ok||!result) return notify('视频未能完整拆解，请换一份可播放的本地原片。','error');
  }
  setAnalysis(result);
  const missing=(result.summary.analysisSteps as {ok:boolean}[]|undefined)?.some(s=>!s.ok)||result.shots.some(s=>describe(s.visualDesc)==='待核对');
  notify('已定位 '+result.shotCount+' 个镜头。'+(missing?'部分画面或声音未识别，请逐镜核对。':'可点击画面查看对应片段。'));
 }

 async function submit(){
  const goal=text.trim()||'整理商品创作资料';
  if(!files.length&&resume&&/打开(刚才|上次|最近)/.test(goal)){await open(resume);return}
  if(talk&&project&&!files.length){
   const op=/撤销|上一个版本/.test(goal)?'undo':/恢复|重做/.test(goal)?'redo':/暂停|停一下/.test(goal)?'pause':/继续/.test(goal)?'resume':/停止|取消任务/.test(goal)?'cancel':'';
   if(op){await interview(project.projectId,op);ping(x=>({tick:x.tick+1}));setText('');return notify('已提交操作，当前进度和版本见作品。')}
   const match=goal.match(/第\s*(\d+|一|二|三|四|五|六|七|八|九|十)\s*句/);
   if(match){
     const index=(Number(match[1])||'零一二三四五六七八九十'.indexOf(match[1]??''))-1;
     const line=goal.match(/(?:改成|换成|改为)[「“]?(.+?)[」”]?$/)?.[1];
     const v=await interview(project.projectId,'status');
     if(!v?.plan?.lines[index])return notify('还没有这句字幕，请核对句号或等待生成。');
     setText('');
     if(line){await interview(project.projectId,'edit',{text:line,index});ping(x=>({tick:x.tick+1}));return notify('只更新第 '+(index+1)+' 句，保留原声、镜头和时间线。')}
     ping(x=>({tick:x.tick+1,index}));return notify('已定位第 '+(index+1)+' 句。请填入新字幕，其他内容保持不变。')
   }
   return notify('可以说「只改第二句」「撤销」或「继续」。')
  }
  if(/口播|访谈|讲话视频/.test(goal)&&/剪|字幕|停顿|短视频/.test(goal)){
   if(files.length!==1||files[0]?.kind!=='video')return notify('请从加号选择一段获准剪辑的口播视频。','waiting');
   const f=files[0];if(f.role!=='own')return notify('请把视频用途选为「自有素材 · 可剪辑」，仅供学习的内容不会剪入作品。','waiting');
   const p=await create(goal);
   const a=await call<AssetRow>('works:importAsset',{projectId:p.projectId,sourcePath:f.path,kind:'video',role:'OWN_FOOTAGE'});
   await interview(p.projectId,'start',{asset:a.assetId,text:terms.trim()});
   setFiles([]);setTalk(true);setText('');ping(x=>({tick:x.tick+1}));setTab('作品');
   return notify('保留原声，检查停顿和重复。完成后可逐句校对，作品仅保存到本机。','waiting')
  }
  if(!files.length&&text.trim()&&/(?:整理|归类|批量|去重|分类|批处理)/.test(goal)&&/(?:商品图|图像|图片|主图|张图|商品目录|素材目录)/.test(goal)){
    const context=project??await create(goal,'商品图片整理与上架草稿');
    notify('选择一份本机商品图片文件夹。将核对重复项、整理分类和生成本地草稿，不会对外上传。','waiting');
    const r=await runCatalog(context.projectId,'start',goal);
    if(!r)return notify('已取消选择，没有读取商品图片。','idle');
    showBatch(x=>x+1);setText('');setTab('作品');return notify('本次只读原图，草稿保存在当前项目。')
  }
  if(project&&!files.length&&/^(?:暂停整理|继续整理|停止整理|打开本地草稿|批处理进度|刚才那个任务做到哪里了)[？?。]?$/.test(goal)){
    const op=goal.startsWith('暂停')?'pause':goal.startsWith('继续')?'resume':goal.startsWith('停止')?'cancel':goal.startsWith('打开')?'open':'status';
    const r=await runCatalog(project.projectId,op);if(!r)return notify('当前项目还没有商品批次。');
    showBatch(x=>x+1);setText('');return notify('当前已处理 '+r.done+' / '+r.total+'，请查看批次详情。');
  }
  if(project&&board?.runId&&!files.length&&/^(?:保存商品纠正[，,：: ]|撤销商品纠正$|删除商品纠正$)/.test(goal)){
    const updated=await getBoard(project.projectId,'direct_cut',{revision:board.revision,note:goal});
    if(!updated)return notify('尚未保存纠正。','waiting');
    setTab('作品');setBoard(updated);setText('');return notify('已更新本商品的结构规则。历史作品保留原版。')
  }
  if(project&&board?.runId&&!files.length&&/^(?:请|帮我)?(?:按|根据).*(?:纠正|修正|要求).*保留.*登车.*(?:重剪|精剪|剪辑).*?(?:广告|短版|版本|V23)/.test(goal)){
    setTab('作品');notify('复核商品约束与登车片段，重排旁白和剪辑。','render');
    try{
      const next=await getBoard(project.projectId,'direct_cut',{revision:board.revision,note:goal});
      if(!next?.finishing||!next.cuts?.at(-1)?.files.some(f=>f.variant==='SHORT'))throw Error();
      setBoard(next);setText('');selectFilm(next.finishing.version);
      return notify('已保存 V'+next.finishing.version+' 与短版。未采用错误的提取、折叠与收纳画面，不能据此确认折叠操作。')
    }catch{return notify('本项目缺少与当前纠正匹配的审核剪辑方案，或本机未完成导出。原版保留。','waiting')}
  }
  if(project&&board?.finishing&&!files.length&&goal==='从上版剪映工程复现当前精剪，核对四版成片。'){
   setTab('作品');notify('正在从素材复导。保留作品库中的原版。','waiting');
   const v=await getBoard(project.projectId,'direct_cut',{revision:board.revision,note:goal}).catch(()=>null);
   if(!v?.proof)return notify('复核未完成，原版本已保留。','waiting');
   setBoard(v);setText('');return notify('复导完成，共 '+v.proof.matches+' / '+v.proof.total+' 份文件与作品库一致。');
  }
  if(!files.length&&project&&/^(?:请|帮我)?(?:把这条广告改成适合不同海外平台的版本[，, ]*准备文案和发布计划|打开本地商品页[，, ]*播放广告并修改询盘按钮)[。！]?$/.test(goal)){
    const review=goal.includes('询盘');
    if(board?.cuts?.length&&filmVersion&&filmVersion!==board.cuts.at(-1)?.versionNo)return notify('请切换到最新版。','waiting');
    const assetId=media.filter(m=>m.role==='review_draft'&&m.kind==='video').at(-1)?.assetId;
    if(!board&&!assetId)return notify('请先在本项目导出审阅稿。','waiting');
    notify(review?'仅在本地预览中播放和修改按钮，可双击 Esc 停止。':'从作品库制作方形和竖屏草稿，不上传或发布。','waiting');
    try{
     const result=board?await getBoard(project.projectId,'direct_cut',{revision:board.revision,note:goal}):
      await call<{id:string;ok?:boolean}>('works:nativeBoard',{op:'deliver_local',projectId:project.projectId,note:goal,assetId});
     if(!result)throw Error();
     if('runId' in result)setBoard(result);
     if(review&&!(('runId' in result)?result.inspection?.ok:result.ok))return notify('预览操作已中断，未发布。','waiting');
     setText('');setTab('作品');return notify(review?'已回读播放进度和新文案 Get details，未发布。':'已保存 TikTok 和 Instagram 本地草稿，未连接发布账号。');
    }catch{return notify('未完成，检查源作品、磁盘与当前窗口状态。','waiting')}
  }
  if(project&&board?.runId&&!files.length&&/^(?:帮我)?打开当前广告的剪映工程[，, ]*检查字幕和声音[，, ]*把有问题的镜头修正[，, ]*导出新的审阅版本[。！]?$/.test(goal)){
    setTab('作品');const before=board.cuts?.at(-1)?.versionNo;
    if(filmVersion&&filmVersion!==before)return notify('正在预览旧版。请切换到最新作品。','waiting');
    notify('在副本上复核字幕、配音与镜长。保留当前版本。','waiting');
    try{
     const updated=await getBoard(project.projectId,'direct_cut',{revision:board.revision,note:goal});
     if(!updated?.finishing)throw Error();
     setBoard(updated);setText('');return notify('已打开 V'+updated.finishing.version+'。请复核折叠动作与品牌读音。');
    }catch{return notify('未完成精剪，请检查当前剪映工程与本机声音组件。原版保留。','waiting')}
  }
  const intent=!files.length?directorCommand(goal):undefined;
  if(project&&board?.runId&&intent){
    const versions=(board.cuts??[]).filter(v=>v.edit&&v.files.some(f=>f.url)).map(v=>v.versionNo).reverse();
    if(intent==='draft'){
      const version=selectedFilm(versions,filmVersion);
      if(!version)return notify('还没有可交接的剪辑。请先完成首版。','waiting');
      const result=await call<{opened:boolean;version:number}|null>('works:nativeBoard',{projectId:project.projectId,op:'draft_folder',version,revision:board.revision}).catch(()=>null);
      if(!result?.opened)return notify('没有打开草稿。请检查所选版本的文件是否完整。','waiting');
      setText('');return notify('已打开 V'+result.version+' 的 CapCut 草稿文件夹。字幕和三条声轨已分开，尚未在编辑器内导出。');
    }
    if(intent==='previous'&&tab==='作品'){
      const older=selectedFilm(versions,filmVersion,true);
      if(!older)return notify('没有更早的广告版本。当前作品已保留。','waiting');
      selectFilm(older);setText('');return notify('已切回 V'+older+' 预览。新版仍保留，说“继续刚才的工作”可查看最新版。');
    }
    if(intent==='evidence'){
      setText('');setTab('作品');
      return notify(board.memory?'本单已保存商品结构。新的纠正请说清部件和变化，当前记录未改动。':'请说明要记住的具体结构。当前没有新增记录。');
    }
  }
  if(intent==='latest'){
    selectFilm(0);
    if(project&&board?.cuts?.some(v=>v.edit)){setTab('作品');setText('');return notify('已打开本项目广告，可以播放或切换版本。')}
    if(!project&&resume){await open(resume);return}
    return notify('本项目还没有广告成片。请从最近创作打开对应项目。','waiting');
  }
  if(project&&board?.cuts?.some(v=>v.edit)&&!files.length&&/^把第[三3]镜缩短(半|0\.5)秒[。！]?$/.test(goal)){
    const prior=board.cuts.at(-1)?.versionNo;
    if(filmVersion&&filmVersion!==prior)return notify('当前预览的是旧版。请切到最新版再剪，避免改错版本。','waiting');
    setTab('作品');notify('正在缩短第三镜，保留原版并重新对齐声音和字幕。','waiting');
    const updated=await getBoard(project.projectId,'direct_cut',{revision:board.revision,note:goal});
    if(!updated||updated.cuts?.at(-1)?.versionNo===prior)return notify('未创建新版本。请检查剩余镜长和已有版本。','waiting');
    setBoard(updated);setText('');return notify('第三镜已缩短半秒。请播放 V'+updated.cuts?.at(-1)?.versionNo+'，可切换回原版对比。');
  }
  if(project&&board?.runId&&!files.length){
   if(/^只(修改|改)第[八8]镜[。！]?$/.test(goal)){focusOnly(Date.now());setText('');setTab('作品');return notify('选中第八镜。请说明要改的部位，尚未扣费。')}
   if(/^停止[。！]?$/.test(goal)){stopVoice();setAssistant(false);setText('');return notify('已停止朗读和引导。已提交的云端任务请在对应镜头查看。')}
   if(/^(查询商品|商品依据|查一下|翻到|收起来之前|背面|灰绒)/.test(goal)&&goal.length<=250&&!/修改|重做|重绘/.test(goal)){
     const result=await getBoard(project.projectId,'recall',{revision:board.revision,note:goal});
     if(!result?.recall)return notify('未查到本单的商品证据。','waiting');
     setBoard(result);setText('');setTab('作品');return notify(result.recall.constraints.split('。')[0]+'。可展开本品依据查看原图。');
   }
  }
  if(project&&board?.runId&&!files.length&&/修|重绘|重做|改/.test(goal)){
   const match=goal.match(/第\s*([一二三四五六七八九1-9])\s*[格镜]|S0([1-9])/i);
   if(match){
    const shot='S0'+(match[2]||Number(match[1])||'一二三四五六七八九'.indexOf(match[1]!)+1);
    const result=await getBoard(project.projectId,'command',{shot,revision:board.revision,note:goal});
    const checked=result?.checks?.find(c=>c.id===shot);
    setBoard(result);setText('');setTab('作品');
    return notify(shot+' 仅本镜返修，其他八张保留。'+(checked?.state==='REVIEW'?'已返回候选，请审图。':(checked?.issues.join('，')||'未提交')+'。请检查本镜记录。'),'waiting')
   }
  }
  if(project&&!files.length&&board&&/九宫格|九张母图|九镜/.test(goal)){
   if(!board.runId&&!goal.includes('极速预览'))return notify('商业九图需先核实本单目录、余额与授权。可明确选择极速预览。','waiting');
   const result=await getBoard(project.projectId,board.runId?'start':'preview_start',{brief:goal});
   setBoard(result);setText('');setTab('作品');
   return notify(board.runId?'已找回本单分镜，未重复提交。':'先核商品结构，再检查三张关键构图。','waiting')
  }
  const viewing=goal.match(/^(?:(?:我)?想|请|帮我|让我|给我|我要|我想要|请帮我)?(?:打开|播放|查?看(?:一下|看)?|预览|找回|找出)?(?:我|我的|当前|项目|最新|上次|已经导出|刚才|已导出|最后|这个|本项目|的|全部|所有| ){0,6}(?:作品|成片|审阅稿|视频作品)(?:[，, ]*(?:第|版本)\s*(\d+)\s*版?)?[。！!？?]*$/);
   if(!files.length&&viewing){
     setText('');
     if(!project){
       if(!resume||recent.filter(r=>r.status==='ACTIVE').length>1){
         setList(recent.length>0);
         return notify(recent.length?'请在最近创作中选择项目，即可查看各版作品。':'还没有作品。先用加号导入自有视频，剪辑后可导出审阅稿。','waiting');
       }
       const name=resume.projectId;
       await open(resume);
       const ctx=await call<Review>('works:creationReview',{projectId:name});
       const match=ctx.versions.find(r=>!viewing[1]||r.version===Number(viewing[1]));
       if(!match)return notify(ctx.versions.length?'这个版本不存在，请在作品中查看已保存版本。':'当前项目尚未导出。请选择自有片段，剪辑后导出审阅稿。','waiting');
       setClip(match.id);setTab('作品');return notify(ctx.rules.some(r=>r.digest===match.digest)?'此版本已受限，仅供对照。':'已打开版本 '+match.version+'，点画面播放。');
     }
     if(!versions.length){
       if(edits.length)setTab('剪辑');
       return notify(edits.length?'已有剪辑，尚未导出。请选择「导出审阅稿」。':'当前项目还没有作品。请用加号导入自有视频，再剪辑导出。','waiting');
     }
     const target=viewing[1]?review.versions.find(v=>v.version===Number(viewing[1])):undefined;
     const picked=viewing[1]?versions.find(v=>target&&v.assetId===target.id&&v.digest===target.digest):/最新|最后|刚才/.test(goal)?versions.at(-1):active;
     setTab('作品');setFolder('');
     if(!picked)return notify('未找到该版本，请从作品中选择已有版本。','waiting');
     setClip(picked.assetId);
     return notify(blocked(review,picked)?'此版本已否决，仅供对照。':'已打开作品。点击画面播放，或在右侧选择其他版本。');
   }
  const p=project??await create(goal.replace(/https?:\/\/\S+/g,'公开视频参考'));
  const projectId=p.projectId;
  setText('');
  if(files.length){
    notify('正在保存你的资料…','thinking');
    const skuId=truth?.skuId??'sku_'+projectId;
    if(!truth)await call('works:saveProductTruth',{skuId,projectId,skuCode:skuId,name:'我的商品',category:'',market:'',language:'zh',attributes:{},coreSellingPoints:[],forbiddenClaims:[],dimensionNote:null,materialNote:null,provenance:'UPLOAD',verified:false});
    let reference:ReferenceRow|undefined;
    const filling=!!gap&&tab==='分镜'&&shot?.shotId===gap.shotId&&mode!=='AI 生成';
    if(filling&&files.filter(f=>f.kind==='video').length!==1)return notify('请只选择当前镜头的一段自有视频。','waiting');
    let takeId='';
    for(const f of files){
      const a=await call<AssetRow>('works:importAsset',{projectId,sourcePath:f.path,kind:f.kind,
        ...((!filling&&f.role==='benchmark')?{}:{skuId}),role:(!filling&&f.role==='benchmark')?'BENCHMARK':f.role==='demo'?'MOTION_REFERENCE':f.role==='product'?'PRODUCT_REFERENCE':f.role==='notes'?'NOTES':'OWN_FOOTAGE'});
      if(filling&&a.kind==='video')takeId=a.assetId;
      setFiles(old=>old.filter(item=>item.path!==f.path));
      if(!filling&&f.role==='benchmark')reference=await call<ReferenceRow>('competitor:registerLocal',{projectId,assetId:a.assetId});
    }
    const {assets,context}=await hydrate(p);
    if(filling){
      const take=assets.find(a=>a.assetId===takeId&&a.role==='OWN_FOOTAGE'&&a.skuId===skuId);
      if(!take||blocked(context,take))return notify('此片段来自参考或已否决素材，未加入剪辑。请换用自有实拍。','waiting');
      setSupply(takeId);return notify('已核对商品归属、文件和时长。请播放实拍核对动作，再决定是否锁定。','waiting');
    }
    const own=assets.filter(a=>!blocked(context,a)&&editable(context,a)&&a.kind==='video');
    if(own.length && files.some(f=>f.role==='own')){
      const add=auto(own.filter(a=>!edits.some(c=>c.assetId===a.assetId)));
      change([...edits,...add].slice(0,12));
    }
    if(files.some(f=>f.role==='music'))setMusic(assets.filter(a=>a.role==='OWN_FOOTAGE'&&a.kind==='audio').at(-1)?.assetId??'');
    if(reference)return analyse(reference);
    if(files.some(f=>f.role==='demo')){
      const demo=assets.findLast(a=>a.role==='MOTION_REFERENCE');
      if(demo){showMotion(demo);notify('已将操作实拍用于动作核对。未经单独授权，原片不会进入剪辑。');return}
    }
    const product=files.some(f=>f.role==='product');
    setTab(product?'商品':own.length?'剪辑':'');
    notify(product?'请点选原图，确认商品最不能改变的细节。':own.length?'已根据素材排好初剪。可改时长、字幕与配音。':'资料已保存。可以继续添加视频。','waiting');return;
  }
  const url=goal.match(/https:\/\/[^\s，。]+/i)?.[0];
  if(url){
    const u=new URL(url);
    if(u.username||u.password||u.port||!/(^|\.)(tiktok\.com|instagram\.com|youtube\.com|youtu\.be)$/.test(u.hostname))return notify('请提供公开视频平台链接或上传授权视频文件。','waiting');
    await call('competitor:importUrl',{projectId,url:u.href});
    await hydrate(p);setTab('拆镜');notify('链接已存为参考。还没有可分析的画面，请上传有权使用的原片。','waiting');return;
  }
  if(/九宫格|四宫格|六宫格|剧情图|故事板|剧本走向/.test(goal)){
    if(!analysis||!photos.length)return notify(!analysis?'请先添加参考视频，提取节奏。':'请先添加商品资料图。','waiting');
    setTab('分镜');return notify('在分镜里选画面数量，整版或单格都能更换。');
  }
  if(/无字幕|导出.*不带字幕/.test(goal)){
    if(!truth||!project||!edits.length||tooLong||outOfBounds){setTab('剪辑');return notify('请先选择可用镜头并核对配音和时长。','waiting')}
    setCaption(false);return render(false);
  }
  if(/以后.*按照这张|以后.*按这张/.test(goal)){setTab('商品');return notify(photos.length?'请点选具体的原图，写下要保留的细节后确认。':'请先上传本品原图。','waiting')}
  if(/参考.*视频.*卖/.test(goal)&&analysis){setTab('分镜');return notify('已打开原创剧情。请检查动作顺序与商品是否一致。')}
  if(/先看.*商品图|先看.*产品图/.test(goal)){setTab('商品');return notify(photos.length?'已打开本品原图，请点选要核对的部位。':'请先上传商品图。',photos.length?'done':'waiting')}
  if(/镜头.*换掉/.test(goal)){setTab('剪辑');return notify('请指定要替换的镜头和替代素材，已锁定片段会保留。','waiting')}
  if(/补.*开头.*结尾/.test(goal)){setTab('分镜');return notify('请补充开头和结尾的可用实拍，或先取得有明确价格上限的补镜授权。','waiting')}
  if(truth&&/方向反|折反|叠影|不要再用|动作错|自动折叠|多出.*板/.test(goal)){
    const timeMs=Math.floor(1000*(track.current?.currentTime??0));
    const draft=review.versions.find(v=>v.id===active?.assetId&&v.digest===active.digest);
    const hit=tab==='作品'?draft?.clips.find(c=>c.startMs<=timeMs&&c.startMs+c.durationMs>timeMs):undefined;
    const sampleAsset=tab==='动作'&&preview?.role==='AI_SHOT'?preview:null;
    const src=hit?media.find(a=>a.assetId===hit.assetId):sampleAsset;
    if(!src)return notify('请在作品或动作样片中暂停到要纠正的位置。','waiting');
    const after={sha256:src.digest,fromMs:hit?.inMs??0,toMs:hit?hit.inMs+hit.durationMs:src.durationMs,timeMs,verdict:'REJECTED',exportId:hit?draft?.exportId:null,timelineId:hit?draft?.timelineId:null,analysisId:analysis?.analysisId,skuId:truth.skuId};
    await call('works:addCorrection',{projectId,targetKind:'SHOT_REVIEW',targetId:src.assetId,before:{timeMs},after,reason:goal});
    const refreshed=await call<Review>('works:creationReview',{projectId});
    if(!blocked(refreshed,src))throw Error('未能确认镜头限制');
    setReview(refreshed);change(edits.filter(c=>!media.some(a=>a.assetId===c.assetId&&blocked(refreshed,a,c))));
    return notify('已标记 '+sec(timeMs)+' 秒所在的镜头，自动剪辑将跳过它。原版本保留供对照。');
  }
  if(truth&&/不能弯|边边|是布|黑铁|结构必须|实物没有|产品不能|必须保持/.test(goal)){
    await call('works:addCorrection',{projectId,targetKind:'PRODUCT_RULE',targetId:truth.skuId,before:required,after:{scope:'SKU',evidence:photos.map(a=>a.digest),analysisId:analysis?.analysisId},reason:goal});
    const r=await call<Review>('works:creationReview',{projectId});setReview(r);setTab('记忆');
    return notify(r.notes.some(x=>x.text===goal)?'已在本品的分镜约束中记下。可在记忆中撤销。':'纠正仅作为待核记录保留，未启用。');
  }
  if(/记住|纠正记录|记忆/.test(goal)){setTab('记忆');return notify('当前可查到 '+notes.length+' 条商品及项目记录。')}
  if(/不要背景音乐|去掉配乐|取消配乐/.test(goal)){
    setMusic('');setTab('剪辑');
    const captions=/字幕/.test(goal),male=/男声/.test(goal);
    if(captions){setCaption(true);setAlign(true)}
    return notify('已关闭背景音乐。'+(captions?'制作配音后将按实际句长对齐，请逐句核对。':'')+
      (male?'暂未核实美式男声，原配音保持不变。可导入授权录音。':'原片内的声音保留。'),male?'waiting':'done');
  }
  if(/撤销|回退一步/.test(goal)&&past.length){redo([edits,...future]);setEdits(past[past.length-1]!);undo(past.slice(0,-1));setTab('剪辑');return notify('已恢复上一步的剪辑。')}
  if(/满意的版本/.test(goal)){setTab('作品');return notify('请指定你要查看的版本，目前没有可核实的采用记录。','waiting')}
  if(/中间五秒|中间5秒/.test(goal)){
    const own=sources.filter(a=>(a.durationMs??0)>=5000);
    if(own.length!==1)return notify('请指定哪一段实拍要保留中间五秒。','waiting');
    const a=own[0]!,n=edits.findIndex(c=>c.assetId===a.assetId);
    if(n<0||edits[n]!.lock)return notify('请先把这段实拍放入时间线并解锁。','waiting');
    change(edits.map((c,i)=>i!==n?c:{...c,inMs:Math.floor((a.durationMs!-5000)/2),durationMs:5000,lock:true}));
    setTab('剪辑');return notify('已取中间五秒并锁定。相邻镜头保留，请预览衔接。');
  }
  if(/字幕.*参考/.test(goal)){setCaption(true);setTab('剪辑');return notify('已启用安全区字幕。参考片的字体与布局还需复核。')}
  if(/美国男|男声/.test(goal)){setTab('剪辑');return notify('当前还没有核实的美国男声，原配音保留。可先试听现有英语声音。','waiting')}
  if((board||orderStatus?.site)&&/补拍|重做|生成|补镜|导出/.test(goal)){setTab('作品');return notify('本次只使用新生成的写实镜头。请在作品中查看当前进度。','waiting')}
  if(/重做|重新生成|补镜|补拍/.test(goal)&&cache.directorPlan){if(mode==='AI 生成'&&cache.motionReviews?.length){setTab('动作');return notify('已定位补镜，但动作样片尚未通过，未再次提交或扣费。','waiting')}setTab('分镜');return notify('请按当前分镜补充实拍，或先通过动作样片审核。未产生新费用。','waiting')}
  const edit=goal.match(/第\s*([一二三四五六七八九十]|\d+)\s*个?镜头?.*?(缩短|不要字幕|去掉字幕)\s*(半|[\d.]*)/);
  if(edit){
    const n=(Number(edit[1])||'零一二三四五六七八九十'.indexOf(edit[1]!))-1;
    const e=edits[n];if(!e||e.lock)return notify('请先选择已有且未锁定的镜头。','waiting');
    const ms=edit[3]==='半'?500:Math.round(Number(edit[3])*1000);
    if(edit[2]==='缩短'&&(!ms||ms<0||e.durationMs-ms<250))return notify('请给出缩短的秒数，镜头至少保留 0.25 秒。','waiting');
    change(edits.map((c,i)=>i!==n?c:edit[2]==='缩短'?{...c,durationMs:e.durationMs-ms,contact:false}:{...c,text:''}));setTab('剪辑');
    notify('仅调整了第 '+(n+1)+' 个镜头，其他镜头保持原样。');return;
  }
  if(/不要口播|不要配音/.test(goal)){setVoice('');setWords('');notify('已取消配音。');return}
  if(/分镜|脚本/.test(goal)&&analysis&&photos.length){setTab('分镜');notify('先看剧情走向。可单独改一格，确认后再做首帧。');return}
  if(/纠错|纠正|改正|不对/.test(goal)&&photos.length){setTab('商品');setFact(goal);notify('请选择对应细节的原图，再确认保存。','waiting');return}
  if(/生成.*(视频|关键帧|场景图|商品图)|制作.*成片/.test(goal)&&truth&&photos.length){
    return produce(goal);
  }
  if(/视频|复刻|广告|镜头|商品图|怎么用/.test(goal)){
    notify(!refs.length?'点加号，发一段想参考的视频。':!photos.length?'请发一张商品正面照片。':!rules.length?'请核对商品细节。':'可以继续查看分镜或添加自己的实拍片段。','waiting');return;
  }
  if(/(?:怎么|如何|怎样|哪里).*(?:用这个软件|使用软件|创作|开始|第一步)|新手|我想开始/.test(goal)){
    const guide=!refs.length&&!photos.length?'先点加号，选一段想参考的视频。点发送后就能逐镜查看。':
      !refs.length?'商品资料已保存。请加一段想参考的视频，我会按镜头拆解。':
      !analysis?'我还缺可播放的参考原片，请用加号上传。':
      !photos.length?'参考视频已经拆好。接下来请加一张本品整体照片。':
      !rules.length?'打开「商品」，选一张原图，写下最不能画错的细节并确认。':
      active?'打开「作品」看上次的审阅稿。要改某一段，可以告诉我镜头编号和要缩短的秒数。':
      sources.length?'打开「剪辑」，可以调整镜头顺序和时长，再试听配音。':'打开「分镜」，生成并审核原创剧情图。';
    notify(guide,'waiting');return;
  }
  const r=await call<{answer:string;source:string}>('companion:ask',{projectId,question:goal,lang:'zh'});
  const answer=describe(r.answer);
  notify((r.source==='llm'||r.source==='guide')&&answer!=='待核对'&&!/专业模式|供应商|左侧|Dashboard|工作台上方|API|网关/i.test(answer)?answer:'我可以帮你拆解视频、核对商品和剪辑。先点加号上传视频或商品图。');
 }
 async function compare(){
   notify('正在逐图检查可见细节和图片标注…','analysis');
   const result=await call<Inspection>('commercial:inspectProduct',{projectId:project!.projectId,skuId:truth!.skuId});
   inspect(result);
   notify(result.comparison.some(c=>c.observation)?'已完成多图比对。观察仅供核对，请以原图和你确认的细节为准。':'尚不能可靠识别结构，请对照原图核对细节。','waiting');
 }
 async function produce(goal:string){
   const projectId=project!.projectId;
   if(analysis&&truth&&mode!=='实拍'){
     const b=await call<Story>('works:story',{action:'get',projectId,skuId:truth.skuId,analysisId:analysis.analysisId});
     if(!b.human||!b.ai?.passed||b.pending){setTab('分镜');return notify('请先让 AI 审查剧情，再亲自确认这版。尚未提交视频。','waiting')}
   }
   if(!rules.length){setTab('商品');notify('生成前，请先确认商品不能改变的细节。','waiting');return}
   notify('正在核对制作条件…','thinking');
   try{
     if(mode==='实拍'){setTab('剪辑');return notify('实拍路线只剪辑你选择的片段，不会发起在线生成。')}
     if(cache.motionReviews?.length&&!cache.productConstraints?.approved?.length){setTab('动作');return notify('样片尚未通过动作审核，未发起整片生成。请先补齐缺失动作。','waiting')}
     const objective=[goal,mode,...required,'本品已核对的要求',...confirmed.map(r=>r.fact)].join('\n');
     const result=await call<{state:string}>('commercial:hermesProduce',{projectId,objective,...(analysis?{referenceId:analysis.refId}:{})});
     const {assets}=await hydrate(project!);
     if(result.state==='SUCCEEDED'&&assets.some(a=>a.role==='review_draft'&&!versions.some(v=>v.assetId===a.assetId))){
       setTab('作品');setClip('');notify('新增的审阅稿已保存，请核对商品与动作。');
     }else notify('暂时没有新的作品可供预览。可以继续整理分镜或剪辑自有素材。','waiting');
   }catch(e){
     if(/授权|离线|服务|密钥|开通|配置|额度|预算|计费|价格|账户|费用/.test(String(e))){
       notify(/离线/.test(String(e))?'正在离线运行，未提交云端制作。':'请在工作助手里核对模型、预算和未结任务。','waiting');openTools(true);
     }
     else throw e;
   }
 }
 async function save(){
   if(!truth||!current||!fact.trim())return;
   const next:Evidence={assetId:current.assetId,hash:current.digest,fact:fact.trim(),version:rules.length+1,angle};
   const attributes={...truth.attributes,confirmedDetails:[...rules,next],visual_reference_asset_ids:JSON.stringify(photos.map(a=>a.assetId))};
   const result=await call<ProductTruthRow>('works:saveProductTruth',{...truth,attributes,name:name.trim()||truth.name});
   setTruth(result);
   await call('works:addCorrection',{projectId:truth.projectId,targetId:current.assetId,targetKind:'PRODUCT_DETAIL',before:rules.filter(r=>r.assetId===current.assetId).at(-1)??null,after:next,reason:next.fact});
   const latest=await call<Review>('works:creationReview',{projectId:truth.projectId});setReview(latest);
   if(!latest.notes.some(n=>n.from==='UI'&&n.detail?.hash===next.hash.replace(/^sha256-/,'')&&n.detail.angle===angle&&n.text===next.fact)){
     notify('本次修改已记录。尚未关联有效商品和确认人，不会用于后续分镜。','waiting');return;
   }
   setFact('');notify('已保存这条纠正。相同商品的后续分镜将引用这张原图和最新要求。');
 }
 // Cached attributes are editable history. Only live, evidence-backed observations can direct a shot.
 const confirmed=notes.flatMap(n=>{
   if(!n.detail||!['UI','CEO_EXTERNAL_CONVERSATION','OWNER_DIRECTIVE'].includes(n.from))return [];
   const a=photos.find(p=>p.digest.replace(/^sha256-/,'')===n.detail!.hash);
   return a?[{assetId:a.assetId,hash:a.digest,angle:n.detail.angle,fact:n.text,version:n.id}]:[];
 });
 const plan=analysis?.shots.map((s,i)=>{
    const book=cache.directorPlan;
    const link=book?.analysisId===analysis.analysisId&&book.projectId===project?.projectId&&book.skuId===truth?.skuId&&book.reference===refVideo?.digest?book.shots.find(d=>d.shotId===s.shotId):undefined;
    const [basis,scene,movement]=structure(i,analysis.shotCount);
    const role=link?.role??basis,setup=link?.camera??scene,action=link?.action??movement;
    const photo=photos.find(a=>a.assetId===link?.assetId&&a.digest===link.hash)??photos.find(a=>a.assetId===confirmed.find(r=>r.angle===(role==='验证细节'?'部件特写':'整体'))?.assetId)??photos[0];
    const limits=[...new Set([...required,...confirmed.map(a=>a.fact)])].join(' / ');
    const framing=s.shotType==='wide'?'Wide environmental view':s.shotType==='closeup'?'Tight detail view with context':'Medium view with clear working space';
    const motion=s.shotType==='wide'?'Hold the horizon steady and follow the subject only when it moves':s.shotType==='closeup'?'Lock the camera on the selected detail without hiding the point of contact':'Keep both the operator and contact points in view';
    const cut=i===0?'Open on a clearly readable situation':i===analysis.shotCount-1?'Finish on a steady hero frame':'Match screen direction to the previous shot and settle before the cut';
    const image=framing+'. '+setup+'. Rebuild the lighting and setting for '+(truth?.name??'the subject')+'. Action: '+action+'. Match only the product. Create an original still without the source layout. No added parts, no unsupported claims, logos or overlays. '+limits;
    const video=cut+'. '+motion+'. '+action+'. '+sec(link?.durationMs??(s.endMs-s.startMs))+' seconds. '+'Keep the same subject throughout. Require visible external force for motion. No warping, hovering or autonomous movement. '+limits;
    return {link,image,video,role,referenceId:photo?.assetId??''};
 })??[];
 async function exportPlan(){
   const r=await call<{folder:string}>('works:exportStoryboard',{projectId:project!.projectId,skuId:truth!.skuId,refId:analysis!.refId,shots:plan});
   setFolder(r.folder);notify('已保存逐镜要求。原图仅供核对，不能用作视频首帧。');
 }
 async function dubbing(){
   notify('正在制作本地配音…','render');
   const r=await call<{ok:boolean;asset:AssetRow;speechCues?:typeof spoken}>('voice:generate',{projectId:project!.projectId,text:words,alignSentences:align,lang:/[\u4e00-\u9fff]/.test(words)?'zh':'en'});
   if(!r.ok||!r.asset)throw Error('配音');
   await hydrate(project!);setVoice(r.asset.assetId);setAlign(align);setSpoken(r.speechCues??[]);notify(align&&!r.speechCues?'此音色没有提供分句时间，请手动核对。':'配音已就绪，请试听。');
 }
 async function render(withText=caption){
   notify('正在合成并检查整条视频…','render');
   const r=await call<{folder:string;assetId:string}>('timeline:renderSelection',{projectId:project!.projectId,skuId:truth!.skuId,clips:edits,voiceId:voice||undefined,musicId:music||undefined,burn:withText,...(edits.every(c=>review.licensed?.includes(c.assetId))?{overhead,liveIndices:edits.flatMap((c,i)=>c.contact?[i]:[])}:{}),...(voice&&align&&spoken.length?{speechCues:spoken}:{})});
   setClip(r.assetId);setFolder(r.folder);await hydrate(project!);setTab('作品');notify('已导出竖屏审阅稿。请检查动作、商品细节和音画同步。');
 }
 const speakText=()=>{
   if(speaking){stopVoice();return}
   const utter=new SpeechSynthesisUtterance(answer);utter.lang='zh-CN';
   activeRead.current=utter;
   utter.onend=()=>{if(activeRead.current===utter){activeRead.current=null;speak(false)}};
   utter.onerror=e=>{
     if(activeRead.current!==utter)return;
     activeRead.current=null;speak(false);
     if(e.error!=='canceled'&&e.error!=='interrupted')notify('当前设备无法朗读，请检查语音设置。','error');
   };
   speak(true);speechSynthesis.speak(utter);
 };
 const home=!project;
 const showPanel=tab==='拆镜';
 const planned=plan[index];
 return <main data-lion-attach-zone="" onDragOver={e=>e.preventDefault()} className={home?'home':'studio'}>
   <style>{reviewStyle}</style>
   <style>{`
    .split[hidden]{display:none!important}
    main header{background:linear-gradient(180deg,#0a0c10,transparent);padding-right:158px;-webkit-app-region:drag}
    main header .tools,main header button,main header input{-webkit-app-region:no-drag}
    main.studio .panel{background:radial-gradient(ellipse at 14% 0%,#22314366,transparent 54%),linear-gradient(135deg,#131a23,#0c1016);
      border:1px solid #b2d8ff1f;border-radius:20px;box-shadow:inset 0 1px #d0edff09,0 9px 30px #0003;isolation:isolate}
    .studio .panel video{background:#090c10;border-radius:14px}
    .studio .strip{scroll-padding-inline:16px;scrollbar-width:thin;padding-block:5px}
    .studio .strip{display:grid;grid-template-columns:repeat(auto-fit,minmax(79px,1fr));gap:6px;overflow:visible}
    .studio .strip button{width:100%;min-width:0}
    .studio .strip img{height:40px}
    .studio .strip span{font-variant-numeric:tabular-nums;font-size:11px}
    .studio .strip button[aria-pressed=true]{border-color:#b7def5;box-shadow:0 0 0 2px #9adfff22}
    .studio .panel :focus-visible,header :focus-visible,nav :focus-visible{outline:2px solid #90daf8;outline-offset:2px}
    @media (max-width:1150px){main header{padding-left:15px;padding-right:147px}.studio .tools{gap:4px}}
    @media(prefers-reduced-motion:reduce){.studio *{animation:none!important;transition:none!important}}
   `}</style>
   <header>
     <div className="logo"><svg width="30" height="30" viewBox="0 0 36 36" fill="currentColor"><path d="M3 26 15 5h5L8 26zm9 0L24 5h5L17 26zm9 0 6-11 6 11z"/></svg>LION <b>OS</b></div>
     <div className="tools"><span aria-label="本地积分余额" className="balance"><Icon name="coin"/>{points??'—'} 本地积分</span>
       <button onClick={()=>showWake(!wake)}>屏幕助手</button>
       <button disabled={busy} onClick={()=>{setList(false);openTools(true)}}>工作助手</button>
       {tools&&<WorkTools {...(project?{projectId:project.projectId}:{})} dismiss={()=>openTools(false)}/>} 
       <button aria-label="自动问候" aria-pressed={!silent} onClick={()=>{stopVoice();localStorage.setItem("lion.mute",silent?"0":"1");setSilent(!silent)}}>{silent?"开启问候":"关闭问候"}</button>
       {!home&&<button disabled={busy} onClick={reset}><Icon name="add"/>新创作</button>}
       <button disabled={busy} aria-expanded={list} onClick={()=>setList(!list)}><Icon name="recent"/>最近创作</button>
     </div>
     {list&&<aside className="projects"><strong>创作空间</strong><button className="exit" aria-label="关闭" onClick={()=>setList(false)}>×</button>
       <button onClick={reset}>＋ 新建创作</button>
       <input aria-label="搜索项目" placeholder="搜索项目" value={query} onChange={e=>setQuery(e.target.value)}/>
       <button onClick={()=>setArchived(!archived)}>{archived?'最近项目':'查看归档'}</button>
       {recent.filter(p=>(p.status==='ACTIVE')!==archived&&p.name.includes(query)).map(p=><article key={p.projectId}>
       {editing===p.projectId?<><input aria-label="修改名称" value={alias} onChange={e=>setAlias(e.target.value)}/><button disabled={busy||!alias.trim()} onClick={()=>void run(()=>changeName(p))}>保存名称</button></>:<>
       <button disabled={busy||archived} onClick={()=>void run(()=>open(p))}>{p.name}</button>
       <button onClick={()=>{setEditing(p.projectId);setAlias(p.name)}}>改名</button>
       <button disabled={busy} onClick={()=>void run(async()=>{await call('works:archiveProject',{projectId:p.projectId,archived:!archived});if(project?.projectId===p.projectId)reset();await history(account!)})}>{archived?'恢复':'归档'}</button></>}</article>)}
       {!home&&['商品','作品','记忆'].map(t=><button key={t} onClick={()=>{setTab(t);setList(false)}}>我的{t}</button>)}
     </aside>}

   </header>
   <section className="center">
     <div className="hero"><SignalOrb small={!home} phase={stage} level={voiceInput.level}/>
     {!home&&board&&<button className="mini" aria-pressed={assistant} onClick={()=>{setTab('作品');setAssistant(!assistant)}}>屏幕助手</button>}
       {home?<h1>今天，想让我帮你完成什么？</h1>:<div className="goal"><h2>{project.name}</h2><small>{truth?.name}</small></div>}
     </div>
     {home&&resume&&<button className="resume" disabled={busy} onClick={()=>void run(()=>open(resume))}>继续创作　{resume.name}　→</button>}
     {(answer||listening)&&<div className={'reply '+stage} role="status">{listening?(stage==='listening'?'正在听，点击结束…':'正在识别语音…'):answer}
       {!busy&&!listening&&answer&&<button aria-label={speaking?'停止朗读':'朗读'} onClick={speakText}><Icon name={speaking?'stop':'sound'}/></button>}
     </div>}
     {!home&&talk&&<TalkRun key={project.projectId} project={project.projectId} signal={signal}/>}
     {!home&&!talk&&<CatalogRun project={project.projectId} tick={batchTick}/>}
     {!home&&!talk&&<><nav>{panels.map(([title,on])=>!!on&&<button aria-pressed={tab===title} key={title} onClick={()=>{setAssistant(false);setTab(title);setFolder('');
        if(title!=='分镜'&&autoPrompt.current&&text===autoPrompt.current)setText('');
        if(title==='分镜')notify('先看剧情，再做独立首帧。改动后需要重新审核。');
        if(title==='商品')notify('只提取商品特征。详情页、随手拍和操作演示都留作核对。');
        if(title==='动作')notify('对照实拍检查方向、受力和先后顺序。');
        if(title==='拆镜')notify('只参考原片的节奏、机位和镜头作用。');
        if(title==='作品'&&board)notify('本机母图按镜保存，视频仍需通过动作核对。');else if(title==='作品')notify('可选择审阅稿，交给剪映或 CapCut 精剪。');
        if(title==='剪辑')notify('在这里初剪，导出后可按镜交给剪映或 CapCut。');}}>{title}</button>)}</nav>
     <div className="panel">
     {board&&['分镜','作品','动作','剪辑'].includes(tab)?<><NativeBoard selectedCut={filmVersion} compare={selectFilm} focusShot={focusShot} key={project.projectId+tab} b={board} refresh={setBoard} projectId={project.projectId} assist={assistant} onStop={()=>setAssistant(false)}/>
     {tab==='剪辑'&&<p>商品动作须独立复核，技术导出不代表商业采用。</p>}</>:<>
     {tab==='作品'&&orderStatus?.site&&<section style={{padding:'18px 22px',borderBottom:'1px solid #344353'}}>
       <strong>美国独立站 · AI 产品情景演示　/　{orderStatus.state==='GENERATING'?'本机生成中':orderStatus.state==='REWORK'?'退修中':orderStatus.missing.length?'关键帧待复核':'内部审片'}</strong>
       <p>{orderStatus.reason||'本次仅使用新生成的写实场景。历史素材独立保留。'}</p>
       {!!orderStatus.clips?.length&&<div style={{display:'flex',gap:8,marginBottom:12,flexWrap:'wrap'}}>{orderStatus.clips.map((c,i)=><button key={c.url} aria-pressed={trialIndex===i} style={trialIndex===i?{background:'#32516d',color:'white'}:undefined} onClick={()=>setTrialIndex(i)}>{c.label}</button>)}</div>}
       {reviewSrc&&<div><video style={{width:'100%',maxHeight:'43vh'}} controls key={reviewSrc} src={reviewSrc} /><small>动态样段 · 未通过商业审片</small></div>}
       {orderStatus.grid&&<img style={{width:'100%',maxHeight:'52vh',objectFit:'contain'}} src={orderStatus.grid} alt="写实分镜审阅图"/>}
       <p><small>LOOP 09 · 未批准 · 未发布　</small><button onClick={()=>toggleLegacy(x=>!x)}>{showLegacy?'收起历史':'查看历史版本'}</button></p>
     </section>}
     {tab==='作品'&&orderStatus&&!orderStatus.site&&<section style={{padding:'14px 18px',borderBottom:'1px solid #344353'}}>
       <strong>实拍核验 · 第 {orderStatus.revision} 次 {orderStatus.state==='RUNNING'?'检查中':orderStatus.state==='BLOCKED_MISSING_FOOTAGE'?'缺少上车实拍':orderStatus.state==='BLOCKED_RIGHTS'?'需核实授权':'待复核'}</strong>
       <p>{orderStatus.folded?'已核对收纳片段。':''} {orderStatus.missing.join(' → ')}。</p>
       <small>{orderStatus.task} · 以下为历史版本</small>
       {orderStatus.folded&&<button onClick={()=>setTab('动作')}>回看操作实拍</button>}
     </section>}
     {orderStatus?.site&&tab==='动作'&&<p>独立站版本按四折结构复核，教学片仅供本机学习。<button onClick={()=>setTab('作品')}>查看写实分镜与样段</button></p>}
     {!orderStatus?.site&&motion.length>0&&<div className="split" hidden={tab!=='动作'}>
       {preview&&<video key={preview.assetId} controls preload="metadata" ref={motionRef} src={preview.src} onLoadedMetadata={e=>{e.currentTarget.currentTime=preview.role==='MOTION_REFERENCE'&&preview.assetId===cache.productConstraints?.demo?24:0}}/>}
       <div className="check"><h3>{preview?.role==='MOTION_REFERENCE'?(editable(review,preview)?'手动操作实拍 · 已授权本地剪辑':'手动操作实拍 · 仅供学习'):'动作核对 · 暂不入片'}</h3>
        {motion.map((a,i)=><button key={a.assetId} aria-pressed={preview?.assetId===a.assetId} onClick={()=>showMotion(a)}>{a.role==='MOTION_REFERENCE'?'操作实拍':'样片 '+motion.slice(0,i+1).filter(m=>m.role==='AI_SHOT').length}</button>)}
        {opinion&&<p>{opinion.why} <button onClick={()=>{track.current?.pause();if(track.current)track.current.currentTime=opinion.check/1000}}>查看问题位置</button></p>}
        {faces}
        {cache.productConstraints?.notes&&<details><summary>板件、铰链和折叠路径</summary><p>{cache.productConstraints.notes}</p></details>}
        {cache.productConstraints?.notes?.includes("P4")&&!!cache.motionReviews?.length&&<details><summary>怎样补拍正确的折叠动作？</summary>
          <p>拍一段约 12 秒的连续俯拍。整件翻到底面朝上，双手和两端留在画面里，边缘各留一掌。把两端分别折向相邻板底，再合拢中间。不要剪掉手接触板件的过程。</p>
          <p>{review.licensed?.includes(cache.productConstraints.demo)?'此段实拍已获本机剪辑许可。':'此段实拍仅供动作对照。'}请逐帧确认手掌与踏板的接触，不能只看动作的首尾。</p>
        </details>}
        <div className="steps">{cache.productConstraints?.evidence.filter(g=>g.timeMs>=24000).map(g=><button key={g.id} onClick={()=>{const a=motion.find(x=>x.assetId===cache.productConstraints?.demo);if(a){showMotion(a);setTimeout(()=>{if(track.current){track.current.pause();track.current.currentTime=g.timeMs/1000}},160)}}}><img src={media.find(a=>a.assetId===g.id)?.src}/>{sec(g.timeMs)}s</button>)}</div>
        <p>当前路线　<select value={mode} onChange={e=>setMode(e.target.value)}>{['混合补镜','实拍','AI 生成'].map(m=><option key={m}>{m}</option>)}</select></p>
        <small>{mode==='实拍'?'从加号选择视频，指定为自有素材。':mode==='混合补镜'?'保留已锁定的实拍，只补缺失动作。':'先检查单镜，再决定是否扩展。'}</small>
        <button onClick={()=>{switchShot(Math.max(0,cache.directorPlan?.shots.findIndex(s=>s.guideTimes?.length)??0));setTab('分镜')}}>查看动作分镜</button>
       </div></div>}
     {tab==='记忆'&&<div className="notes"><h3>{truth?.name??project.name}</h3>
       {truth&&photos.length>0&&<button disabled={busy} onClick={()=>void run(async()=>{const p=await call<ProjectRow>('works:continueProduct',{projectId:project.projectId,skuId:truth.skuId});await history(account!);await open(p);setTab('记忆')})}>用这个商品新建创作</button>}
       <input aria-label="检索记忆" value={memoryQuery} placeholder="搜索本品事实、纠正和对话" onChange={e=>{findMemory(e.target.value);setReview({...review,rank:undefined})}} disabled={busy}/>
       <button disabled={busy||!memoryQuery.trim()} onClick={()=>void run(async()=>{
         const result=await call<Review>('works:creationReview',{projectId:project.projectId,query:memoryQuery});
         setReview(result);notify(result.rank?.order.length?'找到一条相关纠正，请核对来源。':result.rank?'没有足够把握的匹配，仅显示原文命中。':'未取得语义索引，按原文查找。')
       })}>按含义查找</button>
       {matches.map(n=><article key={n.id}><small>{n.kind==='EXPORT_DECISION'?'版本决定':n.from==='CEO_EXTERNAL_CONVERSATION'?'负责人纠正':'本地记录'}{!review.notes.includes(n)?' · 同商品带入':''}</small><p>{n.text}</p>
       {['UI','TEST_SIMULATED'].includes(n.from)&&['PRODUCT_RULE','PRODUCT_DETAIL','SHOT_REVIEW'].includes(n.kind)&&review.notes.includes(n)&&<button onClick={()=>void run(async()=>{await call('works:setCorrectionActive',{projectId:project.projectId,correctionId:n.id,active:false});await hydrate(project);notify('已撤销本条纠正，原有的审核限制仍保留。')})}>撤销这条规则</button>}</article>)}
       {faces}<h3>镜头限制</h3>{review.rules.filter(x=>x.reason!=='需单独审核动作与商品').map((r,i)=><p key={i}>{r.state==='REJECTED'?'已否决':r.state==='REFERENCE'?'参考':'待复核'}　{r.reason}</p>)}
       <h3>最近对话</h3>{review.turns.filter(t=>t.content.includes(memoryQuery)).map((t,i)=><p key={i}><b>{t.role==='user'?'我':'LION'}</b>　{t.content}</p>)}</div>}
     {showPanel&&<>
       {tab==='拆镜'&&refs.map((r,i)=>r.localAssetId?<button className="mini" key={r.refId} disabled={busy} onClick={()=>void run(()=>analyse(r))}>参考 {i+1} · {sec(r.durationMs??0)} 秒</button>:<p key={r.refId}>已记录平台链接，等待原片</p>)}
       {analysis&&<><div className="strip">{analysis.shots.map((s,i)=><button key={s.shotId} aria-pressed={index===i} onClick={()=>{switchShot(i);if(player.current){player.current.pause();player.current.currentTime=sec(s.startMs)}}}>{s.frameRef&&<img src={fileUrl(s.frameRef)}/>}<span>{String(i+1).padStart(2,'0')} · {sec(s.endMs-s.startMs)}s</span></button>)}</div>
       {shot&&planned&&<div className="split">
         <video key={shot.shotId} src={refVideo?.src} onLoadedMetadata={e=>{e.currentTarget.currentTime=shot.startMs/1000}} onPlay={e=>{if(e.currentTarget.currentTime>=shot.endMs/1000-.06||e.currentTarget.currentTime<shot.startMs/1000-.01)e.currentTarget.currentTime=shot.startMs/1000}} controls ref={player} onTimeUpdate={e=>{if(e.currentTarget.currentTime>=shot.endMs/1000){e.currentTarget.pause();e.currentTarget.currentTime=Math.max(shot.startMs,shot.endMs-50)/1000}}}/>
         <div><h3>镜头 {index+1} / {analysis.shotCount}　{sec(shot.startMs)} – {sec(shot.endMs)} 秒</h3>

             <p>画面　{describe(shot.visualDesc)}</p><p>动作　{describe(shot.creatorAction||shot.productAction)}</p>
             <p>运镜　{describe(shot.cameraMotion)}</p><p>文字　{describe(shot.onScreenText)}</p><p>口播　{describe(shot.spokenDialogue)}</p>
             <small>参考片仅供分析，不进入成片</small>

         </div>
       </div>}</>}
     </>}
     {tab==='分镜'&&analysis&&truth&&current&&<StoryPanel key={project.projectId+analysis.analysisId+truth.skuId}
       projectId={project.projectId} skuId={truth.skuId} analysis={analysis} photoId={current.assetId}
       index={index} select={switchShot} onFolder={setFolder} busy={busy} onProduct={()=>setTab('商品')}
       study={isRamp&&review.licensed?.length?<details className="study-control">
        <summary>插画预剪 · 搭配收纳实拍</summary>
        <p>美式户外插画，九镜约 23 秒。展开用收纳倒放示意。制作后可在剪辑页撤销替换，实拍原片不变。</p>
        <form onSubmit={e=>{
          e.preventDefault();
          const values=new FormData(e.currentTarget);
          const time=(key:string)=>Math.round(Number(values.get(key))*1000);
          const sourceId=String(values.get('capture'));
          const body={projectId:project.projectId,skuId:truth.skuId,refId:analysis.refId,sourceId,startMs:time('flip'),backMs:time('back'),endMs:time('fold')};
          if(body.startMs>=body.backMs||body.backMs>=body.endMs||body.endMs>(media.find(a=>a.assetId===sourceId)?.durationMs??0)||body.endMs-body.startMs>30000)
            return notify('请按时间顺序选取 30 秒以内的收纳过程。','waiting');
          void run(async()=>{
            setMaking(true);setWork({state:'idle',completed:0});
            notify('Pi 正在检查许可，随后在本机绘制九镜。','render');
            try{
             const a=await call<{clips:Edit[];folder:string}>('works:illustrate',body);
             await hydrate(project);change(a.clips);setFolder(a.folder);setTab('剪辑');
             notify('已放入九段插画与实拍示意。请检查时间线、配音和字幕，导出后仍需终审。');
            }catch{notify('未完成预剪。请核对本机实拍、AI 审查与授权。重试可复用已完成镜头。','waiting')}
            finally{setMaking(false)}
          });
        }}>
          <select aria-label="操作实拍来源" name="capture" disabled={busy}>{review.licensed.map((id,i)=><option key={id} value={id}>操作实拍 {i+1} · {sec(media.find(a=>a.assetId===id)?.durationMs??0)} 秒</option>)}</select>
          <div className="study-range">{[['flip','翻面开始'],['back','黑背朝上'],['fold','收纳完成']].map(([key,label])=><label key={key}>{label}（秒）<input disabled={busy} type="number" step=".01" min="0" name={key} required/></label>)}</div>
          <div className="story-actions">
          {!making?<button disabled={busy} className="primary">生成九镜预剪</button>:<>
           <span role="status">{work.state==='idle'?'检查中':work.state==='paused'?'已暂停':work.state==='stop'?'停止中':'本机绘制'} · {work.completed}/9</span>
           {['running','paused'].includes(work.state)&&<>
            <button type="button" onClick={()=>void control(work.state==='paused'?'continue':'pause')}>{work.state==='paused'?'继续':'暂停'}</button>
            <button type="button" onClick={()=>void control('stop')}>停止</button></>}
          </>}
          </div>
        </form>
       </details>:null}
       onMotion={motion.length?()=>showMotion(motion.find(a=>a.role==='MOTION_REFERENCE')??motion[0]!):undefined}>
       {planned&&shot&&<>
             {planned.link?<><p>{planned.link.action}</p><p>{planned.link.camera} · {sec(planned.link.durationMs)} 秒　{planned.link.caption}</p><p>待补　{planned.link.needs}</p><details><summary>查看画面与动作要求</summary><p>{planned.image}</p><p>{planned.video}</p></details></>:<><p>{planned.image}</p><p>{planned.video}</p></>}
             {planned.link&&<div className="check">
             {!orderStatus?.site&&<button onClick={()=>targetShot(planned.link!,'实拍')}>我来补拍</button>}
             <button onClick={()=>targetShot(planned.link!,'AI 生成')}>让 AI 补上</button>
             {!orderStatus?.site&&<button onClick={()=>targetShot(planned.link!,'混合补镜')}>保留我的实拍，帮我接顺</button>}
             {gap?.shotId===shot.shotId&&<><p>前一镜　{plan[index-1]?.link?.action??'开场'}</p>
             <p>下一镜　{plan[index+1]?.link?.action??'收尾'}</p>
             <small>保持相同机位、光线和人物衣着。动作前后各留一秒。核对手部接触、支撑点和画面方向。</small>
             {pendingShot&&<div><video src={pendingShot.src} controls style={{maxHeight:240}}/><p>实拍 {sec(pendingShot.durationMs??0)} 秒 · 计划 {sec(gap.durationMs)} 秒</p>
             {(pendingShot.durationMs??0)<gap.durationMs?<p>素材太短，暂不采用。</p>:<button disabled={busy} onClick={()=>void run(acceptSupply)}>已核对并锁定实拍</button>}</div>}</>}
             </div>}
             <button className="primary" disabled={busy} onClick={()=>void run(exportPlan)}>导出逐镜提示词</button>

       </>}
     </StoryPanel>}
     {tab==='商品'&&current&&<div className="split">
       <div><img className="focus" src={current.src}/><div className="grid">{photos.map((a,i)=><button key={a.assetId} aria-pressed={selected===i} aria-label={'原图 '+(i+1)} onClick={()=>{select(i);setAngle('待核对');setFact('')}}><img src={a.src}/></button>)}</div></div>
       <div><h3>商品资料 · {selected+1} / {photos.length}</h3>
         <p className="material-hint">只核对外观和使用方式。页面文案不自动变成卖点，原图不作为视频首帧。</p>
         <label>资料类型 · {guess==='详情图'?'识别到较多文字':'可手动标注'}<select value={inferred} onChange={e=>{const value=e.target.value;assignType({...types,[roleKey]:value});localStorage.setItem(roleKey,value)}}>
         {['待核对','详情图','商品主图','随手拍','结构细节'].map(t=><option key={t}>{t}</option>)}</select></label>
         {faces}
         {analysis&&<button className="primary" onClick={()=>{setTab('分镜');notify('已选本品资料 '+(selected+1)+'，只作生成参考。')}}>看原创剧情 →</button>}
         <label>商品名称<input value={name} onChange={e=>setName(e.target.value)} maxLength={80}/></label>
         <label>拍摄角度<select value={angle} onChange={e=>setAngle(e.target.value)}>{angles.map(a=><option key={a}>{a}</option>)}</select></label>
         <button disabled={busy} onClick={()=>void run(compare)}>多图核对</button>
         {evidence&&<details><summary>查看辅助观察</summary><p>图中文字　{describe(evidence.text.join(' · '))}</p><p>识别内容仅作线索，结构和使用面以实拍与人工确认为准。</p></details>}
         <label>必须保留的细节<textarea value={fact} onChange={e=>setFact(e.target.value)} maxLength={480} placeholder="写下正确的颜色、结构或使用方法"/></label>
         <button className="primary" disabled={!fact.trim()||busy} onClick={()=>void run(save)}>确认并记住</button>
         {confirmed.map(a=><p key={a.version}>原图 {photos.findIndex(f=>f.assetId===a.assetId)+1} · {a.angle}　{a.fact}</p>)}
       </div></div>}
     {tab==='剪辑'&&<>
       <div className="row"><h3>竖屏审阅稿 · {sec(total)} 秒</h3>
       <button disabled={!past.length||busy} onClick={()=>{redo([edits,...future]);setEdits(past.at(-1)!);undo(past.slice(0,-1))}}>撤销</button>
       <button disabled={!future.length||busy} onClick={()=>{undo([...past,edits]);setEdits(future[0]!);redo(future.slice(1))}}>恢复</button></div>
       <fieldset disabled={busy}>
       {edits.map((c,i)=>{
        const item=sources.find(a=>a.assetId===c.assetId)!;
        if(!item)return <p key={i} role="alert">镜头 {i+1} 需要替换。原素材缺失或已受限。</p>;
        const patch=(v:Partial<Edit>)=>change(edits.map((entry,k)=>i===k?{...entry,...v,...(v.assetId!==undefined||v.inMs!==undefined||v.durationMs!==undefined?{contact:false}:{})}:entry));
        return <div className="cut" key={i}>
         <TrimPreview src={item.src} cut={c}/>
         <label>镜头 {i+1}<select disabled={c.lock} value={c.assetId} onChange={e=>patch({assetId:e.target.value,inMs:0,durationMs:Math.min(c.durationMs,sources.find(a=>a.assetId===e.target.value)!.durationMs??0)})}>{sources.map((a,j)=><option key={a.assetId} value={a.assetId}>{a.role==='MOTION_GRAPHIC'?'插画示意':'素材'} {j+1}</option>)}</select></label>
         <label>起点（秒）<input disabled={c.lock} type="number" step=".1" min="0" value={sec(c.inMs)} onChange={e=>patch({inMs:Math.round(+e.target.value*1000)})}/></label>
         <label>时长（秒）<input disabled={c.lock} type="number" min=".25" step=".1" value={sec(c.durationMs)} onChange={e=>patch({durationMs:Math.round(+e.target.value*1000)})}/></label>
         <label>{align&&edits.every(v=>review.licensed?.includes(v.assetId))?'画面标题':'字幕'}<input disabled={c.lock} placeholder="可选" value={c.text} maxLength={90} onChange={e=>patch({text:e.target.value})}/></label>
         <button onClick={()=>patch({lock:!c.lock})}>{c.lock?'解锁':'锁定'}</button>
         <button disabled={!!c.lock||edits.length>=12||c.durationMs<500} onClick={()=>{const half=Math.floor(c.durationMs/2);change([...edits.slice(0,i),{...c,contact:false,durationMs:half},{...c,contact:false,text:'',inMs:c.inMs+half,durationMs:c.durationMs-half},...edits.slice(i+1)])}}>等分</button>
         <button disabled={c.lock||i===0||edits[i-1]?.lock} aria-label="上移" onClick={()=>{const a=edits.slice();a[i]=a[i-1]!;a[i-1]=c;change(a)}}>↑</button>
         <button disabled={c.lock||edits.length===1} aria-label="移除片段" onClick={()=>change(edits.filter((_,j)=>i!==j))}><Icon name="close"/></button>
        </div>
       })}
       <div className="row voice-copy"><input aria-label="配音文案" placeholder="输入配音文案，可选" value={words} maxLength={350} onChange={e=>{setWords(e.target.value);setVoice('');setSpoken([])}}/><button disabled={!words.trim()} onClick={()=>void run(dubbing)}>制作配音</button>
       {voice&&<audio controls src={media.find(a=>a.assetId===voice)?.src}/>}</div>
       {edits.length>0&&edits.every(c=>review.licensed?.includes(c.assetId))&&<div className="take-options">
        <label><input type="checkbox" checked={overhead} onChange={e=>setOverhead(e.target.checked)}/>俯拍转竖屏 · 顺时针 90°</label>
        <details><summary>保留现场声 · 已选 {edits.filter(c=>c.contact).length} 段</summary>
        <p>只勾选已试听、没有私密对话的片段。改动起点或时长后需重新选择。</p>
        {edits.map((c,i)=><label key={i}><input type="checkbox" disabled={!!c.lock} checked={!!c.contact} onChange={()=>change(edits.map((d,k)=>i===k?{...d,contact:!d.contact}:d))}/>第 {i+1} 段现场声</label>)}</details></div>}
       <label><input type="checkbox" checked={align} onChange={e=>setAlign(e.target.checked)}/>字幕跟随配音分句</label>
       {align&&voice&&!!spoken.length&&<details open><summary>逐句字幕 · 跟随实际配音</summary>
        {spoken.map((c,i)=><label className="row" key={c.startMs}>{sec(c.startMs)} – {sec(c.endMs)} 秒
          <input aria-label={'第 '+(i+1)+' 句字幕'} value={c.text} maxLength={90} onChange={ev=>setSpoken(spoken.map((v,j)=>j===i?{...v,text:ev.target.value}:v))}/></label>)}</details>}
       <div className="row">
        {tooLong&&<p role="alert">配音长 {sec(narration?.durationMs??0)} 秒，画面只有 {sec(total)} 秒。请缩短配音或延长有效片段。</p>}
        {outOfBounds&&<p role="alert">镜头超出了原片长度，请调整起点或时长。</p>}
        <select aria-label="背景音乐" value={music} onChange={e=>setMusic(e.target.value)}><option value="">不添加配乐</option>{media.filter(a=>a.role==='OWN_FOOTAGE'&&a.kind==='audio').map((a,i)=><option key={a.assetId} value={a.assetId}>配乐 {i+1}</option>)}</select>
        <label><input type="checkbox" checked={caption} onChange={e=>setCaption(e.target.checked)}/>将字幕嵌入画面</label>
        <button className="primary" disabled={!edits.length||busy||tooLong||outOfBounds||total<5000||total>60000||!!words.trim()&&!voice} onClick={()=>void run(render)}>导出审阅稿</button>
       </div><small>仅使用自有片段，建议 5 至 60 秒。默认另存字幕，音轨使用所选配音及配乐。</small>
       </fieldset></>}
     {active&&(!orderStatus?.site||showLegacy)&&<div className="split works-view" hidden={tab!=='作品'}>
       <video ref={draftRef} onError={()=>notify("这版作品暂时无法播放。请检查作品文件，或切换到保留的版本。","waiting")} preload="metadata" key={active.assetId} controls src={active.src} onPause={()=>setPhase('paused')} onPlay={()=>setPhase('idle')} onEnded={()=>setPhase('done')}/>
       <div><button onClick={()=>void run(async()=>{const target=decodeURIComponent(active.src.slice(8)).split('/').slice(0,-1).join('/');const r=await call<{ok:boolean}>('system:openPath',{target});if(!r.ok)throw Error('路径')})}>查看作品文件</button><h3>审阅稿 · {sec(active.durationMs??0)} 秒</h3><p>{review.rules.find(r=>r.digest===active.digest)?.reason??'请核对外观与动作，此版本尚未获得商业采用。'}</p>
         {draftInfo&&!blocked(review,active)&&<div className="story-actions">
           {[false,true].map(launch=><button key={String(launch)} className={launch?'primary':''} disabled={busy} onClick={()=>void run(async()=>{
            notify('Pi 正在核对素材，随后按时间线整理分段与字幕…','thinking');
            try{
             const result=await call<{folder:string;editor:string;opened:boolean;clips:number;subtitle:boolean}>('works:editorPackage',{projectId:project.projectId,assetId:active.assetId,launch});
             setFolder(result.folder);
             notify('已打包 '+result.clips+' 段素材、审阅稿和剪辑表'+(result.subtitle?'，含独立字幕。':'。')+(result.opened?'已启动 '+result.editor+'，按编号导入分段素材。':launch?'未能启动剪辑软件，可打开文件夹导入。':'可在剪映或 CapCut 中按编号导入。'));
             if(launch)await call('system:openPath',{target:result.folder});
            }catch{notify('无法交接这版。请核对素材授权、Pi 运行状态和导出的时间线。','waiting')}
           })}>{launch?'交给剪映 / CapCut':'生成剪辑包'}</button>)}
         </div>}
         {versions.map((a,i)=><button aria-pressed={a.assetId===active.assetId} key={a.assetId} onClick={()=>{setClip(a.assetId);setFolder('')}}>版本 {review.versions.find(v=>v.id===a.assetId)?.version??i+1}{blocked(review,a)?' · 已否决':''}</button>)}
         {draftInfo?.clips.map((c,i)=><button key={i} onClick={()=>{if(track.current){track.current.pause();track.current.currentTime=c.startMs/1000}}}>第 {i+1} 镜 · {sec(c.startMs)}s</button>)}
       </div></div>}
     {folder&&<button onClick={()=>void run(async()=>{const r=await call<{ok:boolean}>('system:openPath',{target:folder});if(!r.ok)throw Error('路径')})}>打开导出文件夹</button>}
     </>}
     </div></>}
   </section>
   {wake&&<aside className="lionWake"><strong>LION 屏幕助手　</strong>
    <select aria-label="唤醒快捷键" value={key} onChange={e=>bind(e.target.value)}>{['L','Y','K','J','O'].map(k=><option key={k} value={'Control+Alt+'+k}>Ctrl + Alt + {k}</option>)}</select>
    <p>{hint}</p>
    <button onClick={()=>guide(home?'当前是首页。可以用加号添加已授权视频。':talk?'这里可以播放和逐句校对。':'当前正在创作，可从最近创作切换项目。')}>只看</button>
    <button onClick={()=>{const el=document.querySelector(talk?'.voiceCut video':'[aria-label="添加素材"]');el?.classList.add('lionFocus');el?.scrollIntoView({block:'nearest'});guide(el?'已标出位置。按 Esc 结束。':'请等当前任务完成。')}}>带我做</button>
    <button disabled={busy} onClick={()=>{if(!document.hasFocus()||tools||list)return;
      const el=document.querySelector<HTMLVideoElement>('.voiceCut video');
      if(el)void el.play().then(()=>guide('口播正在播放。')).catch(()=>guide('请按视频播放键。'));
      else if(!talk)picker.current?.click()}}>帮我做 · {talk?'播放':'选素材'}</button>
    <p>仅限本窗口。按住说话，松开发送。按 Esc 立即接管。</p>
    <button disabled={busy} onPointerDown={e=>{if(!e.isPrimary||e.button!==0||listening||held.current||sendSpoken.current)return;e.currentTarget.setPointerCapture(e.pointerId);held.current=true;sendSpoken.current=true;stopVoice();void voiceInput.record(true)}} onPointerCancel={takeOver} onLostPointerCapture={()=>{if(held.current)takeOver()}} onPointerUp={e=>{if(!e.isPrimary||!held.current)return;held.current=false;if(voiceInput.state==='recording')void voiceInput.record();else{sendSpoken.current=false;voiceInput.cancel()}}}>{listening?'正在听…':'按住说话'}</button>
    <button onClick={takeOver}>停止并接管</button></aside>}
   <form className="composer" onSubmit={e=>{e.preventDefault();if(!busy&&!listening&&(text.trim()||files.length))void run(tell)}}>
     {!!files.length&&<div className="tray">{files.map(f=><div key={f.path}>
       {f.kind==='image'?<img src={fileUrl(f.path)}/>:f.kind==='video'?<video controls preload="metadata" src={fileUrl(f.path)}/>:f.kind==='audio'?<audio controls src={fileUrl(f.path)}/>:null}
       <span title={leaf(f.path)}>{leaf(f.path)}</span>
       {f.kind==='video'?gap&&tab==='分镜'&&gap.shotId===shot?.shotId&&mode!=='AI 生成'?<small>本镜实拍</small>:<select aria-label="视频用途" value={f.role} onChange={e=>setFiles(all=>all.map(a=>a===f?{...f,role:e.target.value as FileRole}:a))}><option value="benchmark">参考片</option><option value="demo">商品演示 · 仅学习</option><option value="own">自有素材 · 可剪辑</option></select>:<small>{f.kind==='image'?'商品资料':f.kind==='audio'?'配乐':'资料'}</small>}
       <button type="button" aria-label="移除附件" onClick={()=>setFiles(files.filter(a=>a!==f))}><Icon name="close"/></button>
     </div>)}</div>}
     {files.length===1&&files[0]?.kind==='video'&&files[0].role==='own'&&<input aria-label="口播专名" style={{background:'transparent',border:'none',color:'#bed6eb',width:'96%',margin:'4px 12px'}} placeholder="口播中的姓名、地名或品牌（选填）" maxLength={300} value={terms} onChange={e=>glossary(e.target.value)}/>}
     <input ref={picker} hidden type="file" multiple accept="image/*,video/*,audio/*,.md,.csv,.txt,.pdf,.docx,.xlsx,.pptx"/>
     <textarea ref={message} rows={2} value={text} placeholder={home?'描述你的想法，或拖入参考视频和商品图…':'继续补充，或说「把第三个镜头缩短 0.5 秒」'} onChange={e=>setText(e.target.value)}
       onKeyDown={e=>{if(e.key==='Enter'&&!e.shiftKey&&!e.nativeEvent.isComposing){e.preventDefault();e.currentTarget.form?.requestSubmit()}}}/>
     <div className="bar"><button type="button" title="添加素材" aria-label="添加素材" disabled={busy} onClick={()=>picker.current?.click()}><Icon name="add"/></button>
       <div/><button type="button" title="语音输入" aria-label="语音输入" disabled={busy} aria-pressed={listening} onClick={()=>{sendSpoken.current=false;stopVoice();void voiceInput.record()}}><Icon name={listening?'stop':'mic'}/></button>
       <button className="send" aria-label="发送" disabled={busy||listening||!account||(!text.trim()&&!files.length)}><Icon name="send"/></button></div>
   </form>
 </main>;
}
