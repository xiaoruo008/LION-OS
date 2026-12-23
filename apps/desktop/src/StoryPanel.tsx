import {useEffect,useState,type ReactNode} from 'react';
import {call,type AnalysisRow} from './api.ts';
import type {GridCount,Story,StoryRequest} from '../../../packages/core/src/ipc/story.ts';
import './story.css';

type PanelProps = {
 projectId:string;skuId:string;analysis:AnalysisRow;photoId:string;index:number;
 select:(index:number)=>void;onProduct:()=>void;onMotion:(()=>void)|undefined;
 onFolder:(folder:string)=>void;children:ReactNode;busy:boolean;study?:ReactNode;
};
const two=(n:number)=>String(n).padStart(2,'0');
export function StoryPanel(props:PanelProps){
 const {projectId,skuId,analysis}=props;
 const [board,set]=useState<Story>(),[message,say]=useState('正在读取分镜…'),[pending,wait]=useState(false);
 const [selected,choose]=useState(-1),[edit,write]=useState<string>(),[zoom,enlarge]=useState(false);
 const [ask,confirm]=useState(false);
 const [camera,showCamera]=useState<{rev:string;first:number;angles:string[]}>();
 
 const ids={projectId,skuId,analysisId:analysis.analysisId};
 const safe=(e:unknown)=>String(e).split('Error: ').at(-1)?.match(/^[\u4e00-\u9fff][\u4e00-\u9fff\sA-Za-z0-9。，“”、，。·]+$/)?.[0]??'暂时无法完成。请检查项目资料或本机服务。';
 useEffect(()=>{
   let live=true;
   call<Story>('works:story',{...ids,action:'get'}).then(b=>{if(live){set(b);say('')}}).catch(e=>{if(live)say(safe(e))});
   return ()=>{live=false};
 },[projectId,skuId,analysis.analysisId]);
 if(!board)return <p role="status">{message}</p>;
 const i=selected>=0?selected:Math.max(0,board.cells.findIndex(c=>props.index>=c.from&&props.index<=c.to));
 const current=board.cells[i]!;
 const first=Math.min(Math.floor(i/3)*3,board.count-3);
 const angle=camera?.rev===board.revision?camera.angles[i-camera.first]:undefined;
 const locked=pending||props.busy;
 const ready=board.cells.every(c=>c.image);
 const frozen=locked||board.pending;
 const fixed=frozen||!!current.locked;
 const currentShot=analysis.shots[props.index];
 const hint=board.auto?(board.ai?.passed?'可制作候选稿。商业采用仍需本人决定。':'图片齐备后自动送审，不自动扣费。'):board.pending?'已提交 1 张图，查询进度不会重新提交。':board.human?'剧情已确认。下一步按镜制作独立首帧，再核对商品和动作。':board.ai?.passed?'请从左到右看一遍，再确认这版剧情。':ready?'改好后请重新运行 AI 审查。':'先生成或导入一张等分的剧情图。';
 async function act(action:StoryRequest['action'],extra:Partial<StoryRequest>={}){
   if(!board||pending)return;
   wait(true);confirm(false);
   say(action==='local'?'正在本机重绘，完成后可恢复原图…':action==='review'?'本机视觉模型正在逐格对照剧本…':action==='generate'?'核对商品原图和图片报价…':'正在处理…');
   try{
     const next=await call<Story>('works:story',{...ids,photoId:props.photoId,revision:board.revision,action,...extra});
     set(next);write(undefined);say('');
     if(action==='layout'){choose(0);props.select(0)}
     if(next.folder){props.onFolder(next.folder);say('已导出剧情图和说明。')}
     if(action==='poll'&&!next.pending&&next.version===board.version)say('本次图片生成失败，已保留原图。');
   }catch(e){say(safe(e))}
   finally{wait(false)}
 }
 async function propose(){
   if(!board||pending)return;
   wait(true);showCamera(undefined);say('Hermes 正在本机试排第 '+(first+1)+' 至 '+(first+3)+' 格…');
   try{
     // Equal rehearsal slots lock actions; the source timing and the editing timeline stay intact.
     const query=board.cells.slice(first,first+3).map((c,k)=>k*3+'–'+(k*3+3)+'秒 '+c.direction).join(' ');
     const job=await call<{taskId:string}>('hermes:submit',{projectId,requestBody:query,planningMode:'LOCAL_PREVIEW',workflowType:'IMAGE',transport:'CLI_ONESHOT'});
     const receipt=await call<{state:string;resultText:string}>('hermes:query',{projectId,taskId:job.taskId});
     const result=JSON.parse(receipt.resultText);
     if(receipt.state!=='SUCCEEDED'||result.camera!=='hermes'||result.shots?.length!==3)throw Error();
     const names:Record<string,string>={CENTER:'居中构图',NARROW:'收紧取景，突出细节',FULL_FRAME:'全景，保留完整动作',WIDE:'广角全景',CLOSE_UP:'近景特写'};
     const angles=result.shots.map((a:{framing:string})=>names[a.framing]??a.framing);
     showCamera({rev:board.revision,first,angles});say('');
   }catch{say('Hermes 暂未给出完整机位建议，已保留当前剧情。')}
   finally{wait(false)}
 }
 const tile=(n:number)=>{
    const c=board.cells[n]!;
    return c.image?<img src={c.image} alt={c.title}/>:<span className="empty-beat">{c.title}</span>;
 };
 const chooseBeat=(n:number)=>{choose(n);props.select(board.cells[n]!.from);write(undefined);confirm(false);say('')};
 return <section className="story" aria-label="原创剧情分镜">
   <div className="story-top">
    <div><h3>剧情预览 <small>第 {board.version} 版</small></h3><small>参考片的 {analysis.shots.length} 镜节奏 · {board.count} 个故事画面</small></div>
    <div className="story-layout">{([4,6,9] as GridCount[]).map(n=><button disabled={frozen||edit!==undefined} key={n} aria-pressed={board.count===n} onClick={()=>void act('layout',{count:n})}>{n===4?'四':n===6?'六':'九'}宫格</button>)}</div>
    <button disabled={locked} onClick={()=>void act('export')}>导出剧情</button>
   </div>
   <div className="story-body">
    <div>
     <div className={'story-grid grid-'+board.count}>
      {board.cells.map((c,n)=><button key={n} aria-pressed={i===n} aria-label={'第 '+(n+1)+' 格 '+c.title} disabled={locked||edit!==undefined} onClick={()=>chooseBeat(n)}>
       {tile(n)}<span className="shot-tag">{two(n+1)}</span><span className="beat-title">{c.title}</span></button>)}
     </div>
     <div className="story-actions">
       {board.pending?<button className="primary" disabled={locked} onClick={()=>void act('poll')}>查询图片进度</button>:<>
        <button className={!ready?'primary':''} disabled={locked||edit!==undefined} onClick={()=>void act('generate')}>{ready?'重画整版':'生成剧情图'}</button>
        <button disabled={locked||edit!==undefined} onClick={()=>void act('import')}>导入整版</button>
        <button onClick={props.onProduct}>核对商品</button>
        {props.onMotion&&<button onClick={props.onMotion}>看实拍动作</button>}
       </>}
     </div>
     <details><summary>本机优化与整版生图要求</summary>
       <div className="story-actions"><button disabled={!ready||frozen||board.cells.some(c=>c.locked)} onClick={()=>void act('local')}>本机重绘整版</button>
       <button disabled={!current.image||fixed} onClick={()=>void act('local',{index:i})}>本机重绘这格</button></div>
       <small>使用本机 ComfyUI 低幅度重绘，保留原构图。需要已启动的本机服务。</small>
      <p>画面由本品资料和动作要求重新生成。整版导入请按 {board.count===4?2:3} 列 × {board.count===9?3:2} 行等分，不加边框。换版会保留其他格数的草案。</p>
      <button onClick={()=>void navigator.clipboard.writeText(board.prompt).then(()=>say('已复制整版要求。')).catch(()=>say('请选中下方文字复制。'))}>复制生图要求</button>
      <pre>{board.prompt}</pre>
     </details>
    </div>
    <div className="story-inspect">
     <div className="story-line"><b>{two(i+1)}　{current.title}</b>
      {current.image&&<button onClick={()=>enlarge(true)}>放大查看</button>}</div>
     {edit===undefined?<p>{current.direction}</p>:<textarea aria-label="这一格的剧情" value={edit} onChange={e=>write(e.target.value)} maxLength={400}/>}
     <div className="story-actions">{edit===undefined?<><button disabled={fixed} onClick={()=>write(current.direction)}>改剧情</button><button disabled={fixed} onClick={()=>void act('generate',{index:i})}>重画这格</button><button disabled={fixed} onClick={()=>void act('import',{index:i})}>替换图片</button></>:<><button disabled={frozen||!edit.trim()} onClick={()=>void act('edit',{index:i,text:edit})}>保存修改</button><button onClick={()=>write(undefined)}>取消</button></>}</div>
     <div className="story-actions stage-options">
       <button disabled={frozen||!current.image||edit!==undefined} onClick={()=>void act('lock',{index:i})}>{current.locked?'解锁这格':'锁定这格'}</button>
       {current.canRestore&&<button disabled={fixed||edit!==undefined} onClick={()=>void act('undo',{index:i})}>恢复这格</button>}
       <button disabled={frozen||edit!==undefined} aria-pressed={board.auto} onClick={()=>void act('mode',{auto:!board.auto})}>{board.auto?'自主候选':'人工协作'} ⇄</button>
     </div>
     <div className="story-audit">
      <div className="story-line"><b className={board.ai?.passed?'passed':''}>{board.ai?.passed?'✓ AI 已审剧情':board.ai?'AI 建议修改':'AI 待审'}</b><span>→</span><b className={board.human?'passed':''}>{board.human?'✓ 你已确认':board.auto?'候选 · 待终审':'等你确认'}</b></div>
      {board.ai&&<p>{board.ai.comment}<br/><small>审核来源 · {board.ai.source}</small></p>}
      <small>{hint}</small>
      <div className="story-actions">
       {!board.human&&<button disabled={!ready||frozen||edit!==undefined} onClick={()=>void act('review')}>{board.ai?'AI 复审':'AI 审查剧情'}</button>}
       {!board.human&&board.auto?null:board.human?<button disabled={frozen} onClick={()=>void act('return')}>撤回确认</button>:ask?<><button className="primary" disabled={frozen} onClick={()=>void act('approve')}>仅确认剧情，不扣费</button><button onClick={()=>confirm(false)}>取消</button></>:<button className="primary" disabled={!ready||!board.ai?.passed||frozen||edit!==undefined} onClick={()=>confirm(true)}>确认这版剧情</button>}
      </div>
     </div>
     {board.count===9&&board.ai?.passed&&(board.auto||board.human)&&!board.pending&&edit===undefined&&props.study}
     {message&&<p role="status"  className="story-message">{message}</p>}
     <details>
      <summary>Hermes 机位建议</summary>
      <small>试排第 {first+1} 至 {first+3} 格，仅建议机位，保留原节奏。</small>
      <div className="story-actions"><button disabled={frozen||edit!==undefined} onClick={()=>void propose()}>本机试排三格</button></div>
      {angle&&camera&&<>{camera.angles.map((a,k)=><p key={k}>{two(camera.first+k+1)}　{a}</p>)}
       <button disabled={frozen||edit!==undefined} onClick={()=>write((current.direction+' 机位建议 · '+angle).slice(0,400))}>应用到这格草稿</button></>}
     </details>
     <details><summary>逐镜操作 · 镜头 {current.from+1}{current.to!==current.from?' – '+(current.to+1):''}</summary>
      <div className="story-actions">{analysis.shots.map((s,n)=>n>=current.from&&n<=current.to?<button key={s.shotId} aria-pressed={currentShot===s} onClick={()=>props.select(n)}>镜头 {n+1}</button>:null)}</div>
      {props.children}
     </details>
    </div>
   </div>
   {zoom&&<dialog ref={d=>{if(d&&!d.open)d.showModal()}} onCancel={()=>enlarge(false)}><button onClick={()=>enlarge(false)}>关闭</button>{tile(i)}<p>{current.direction}</p></dialog>}
 </section>;
}
