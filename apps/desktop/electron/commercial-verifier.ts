import {createHash} from 'node:crypto';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {ffmpegBin} from './paths.ts';

interface RequiredAction {
  id:string; startMs:number; durationMs:number; action:string;
  // Only observations by the verifier, never the renderer plan or caption.
  observation?:{action:string; complete:boolean; evidence:string; startMs:number; endMs:number; samples?:readonly {frame:number;sha256:string;description:string}[]};
}

export async function auditCommercialMotion(file:string, beats:RequiredAction[]) {
  if (!beats.length || beats.some((b,i)=>!b.id || !b.action?.trim() || !Number.isSafeInteger(b.startMs) ||
      b.startMs<0 || !Number.isSafeInteger(b.durationMs) || b.durationMs<400 ||
      (i>0 && b.startMs < beats[i-1]!.startMs+beats[i-1]!.durationMs)) ||
      new Set(beats.map(b=>b.id)).size!==beats.length) throw Error('剧情镜头缺失、重复或时间范围错误。');
  // Ignore caption margins. Pixel motion is negative evidence only: a zoom, a cut or an unrelated
  // moving subject cannot establish that the specified action actually occurred.
  const {stdout}=await promisify(execFile)(process.env.LION_FFMPEG || ffmpegBin(),[
    '-v','error','-xerror','-i',file,'-map','0:v:0','-an','-vf',
    'fps=12,scale=96:96:flags=area,crop=88:62:4:8,format=gray','-f','rawvideo','pipe:1'
  ],{encoding:'buffer',maxBuffer:12*1024*1024,timeout:120000,windowsHide:true});
  const size=88*62, frames=Math.floor(stdout.length/size);
  const shots=beats.map(b=>{
    const first=Math.ceil(b.startMs*.012), last=Math.floor((b.startMs+b.durationMs)*.012);
    let active=0, longestHold=0, held=0;
    for(let i=first+1;i<Math.min(last,frames);i++){
      let changes=0;
      for(let j=i*size;j<(i+1)*size;j++) if(Math.abs(stdout[j]!-stdout[j-size]!)>8) changes++;
      if(changes>size*.009){active++;held=0;} else longestHold=Math.max(longestHold,++held);
    }
    // Bind independent observations to ordered temporal thirds of this decoded clip.
    const sample=(frame:number)=>({frame,sha256:createHash('sha256').update(stdout.subarray(frame*size,(frame+1)*size)).digest('hex')});
    const samples=last<=frames && last-first>=3 ? [first,Math.floor((first+last)/2),last-1].map(sample) : [];
    const seen=b.observation;
    const observed=seen?.samples;
    const anchored=observed?.length===3 && new Set(observed.map(x=>x.description.trim())).size===3 &&
      observed.every((x,j)=>Number.isSafeInteger(x.frame) && x.frame>=first && x.frame<Math.min(last,frames) &&
        Math.floor((x.frame-first)*3/(last-first))===j && x.sha256===sample(x.frame).sha256 && x.description.trim().length>0);

    const status=last>frames+1?'MISSING':active<Math.max(2,(last-first)*.08)?'STATIC':
      !seen || !seen.evidence.trim() || seen.startMs<b.startMs || seen.endMs>b.startMs+b.durationMs ||
      !(seen.endMs>seen.startMs)?'NEEDS_REVIEW':
      !seen.complete || seen.action!==b.action?'MISMATCH':!anchored || longestHold>=(last-first)*.6?'NEEDS_REVIEW':'MATCH';
    return {id:b.id,action:b.action,startMs:b.startMs,durationMs:b.durationMs,activeTransitions:active,
      samples, longestHoldMs:Math.round(longestHold*1000/12),status};
  });
  const failed=shots.filter(s=>['MISSING','STATIC','MISMATCH'].includes(s.status));
  const matched=shots.filter(s=>s.status==='MATCH').length;
  return {gate:'CREATIVE_FIDELITY',status:failed.length?'FAIL':matched===shots.length?'PASS':'NEEDS_REVIEW',
    confirmedCoveragePct:100*matched/shots.length,missing:failed.map(s=>s.id),shots};
}
