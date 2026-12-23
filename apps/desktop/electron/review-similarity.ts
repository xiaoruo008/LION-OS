import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
const invoke=promisify(execFile);
// Same framing after a transcode or retiming. A match is a hold, never a product verdict.
const pixels=18*32;
export async function framesForReview(ffmpeg:string,file:string,inMs:number,durationMs:number){
  const {stdout}=await invoke(ffmpeg,['-v','error','-nostdin','-ss',String(inMs/1000),'-i',file,'-t',String(Math.min(durationMs,60000)/1000),'-an','-vf','fps=6,scale=18:32:flags=area,format=gray','-f','rawvideo','pipe:1'],
    {windowsHide:true,encoding:'buffer',timeout:45000,maxBuffer:512*1024});
  if(stdout.length<pixels)throw Error('无法核对片段的画面，请检查原片。');
  return Array.from({length:Math.floor(stdout.length/pixels)},(_,i)=>stdout.subarray(i*pixels,(i+1)*pixels));
}
function alike(a:Buffer,b:Buffer){
  let diff=0;
  for(let j=0;j<pixels;j++){
    diff+=Math.abs(a[j]!-b[j]!);
    if(diff>pixels*5)return false;
  }
  return true;
}
export function overlappingSequence(clip:Buffer[],reference:Buffer[]){
  const required=Math.min(4,clip.length,reference.length);
  if(required<2)return false;
  for(let i=0;i<=clip.length-required;i++)for(let j=0;j<reference.length;j++){
    if(!alike(clip[i]!,reference[j]!))continue;
    for(const rate of [1,.5,2,-1]){
      let n=1;
      for(;n<required;n++){
        const f=reference[j+Math.round(n*rate)];
        if(!f||!alike(clip[i+n]!,f))break;
      }
      if(n===required)return true;
    }
  }
  return false;
}
