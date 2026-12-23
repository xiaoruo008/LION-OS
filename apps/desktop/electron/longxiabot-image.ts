import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {downloadLongXiaVideo} from './longxiabot-video.ts';
import {ProviderRejectedError, SubmissionUnknownError, type LongXiaTransport} from './longxiabot-video.ts';

/** Image tasks must be called only after the order's authorization, quote and budget are reserved. */
export interface ReferenceImageInput {
  readonly endpoint?:string;
  readonly model:string;
  readonly prompt:string;
  readonly images:readonly string[];
  readonly size:string;
}
const idPattern=/^[a-zA-Z0-9_-]{1,160}$/;
const imagePattern=/^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/]+=*$/;

export async function submitReferenceImage(input:ReferenceImageInput, transport:LongXiaTransport):Promise<string> {
  if (!/^[a-zA-Z0-9_.-]{1,100}$/.test(input.model) || !input.prompt.trim() || input.prompt.length>10000 ||
      !/^\d{3,4}x\d{3,4}$/.test(input.size) || !Array.isArray(input.images) || input.images.length<1 || input.images.length>3 ||
      input.images.some(image=>!imagePattern.test(image) || image.length>12000000)) throw Error('参考图生成参数无效。');
  let response:Response;
  try {
    response=await transport.request('/images/generations/tasks',{method:'POST',body:{
      model:input.model,prompt:input.prompt,images:[...input.images],size:input.size,n:1,response_format:'url',
    }});
  } catch {throw new SubmissionUnknownError();}
  if(!response.ok) {
    if(response.status>=400 && response.status<500 && response.status!==408 && response.status!==429) throw new ProviderRejectedError(response.status);
    throw new SubmissionUnknownError();
  }
  const body=await response.json().catch(()=>null) as {id?:unknown}|null;
  if(typeof body?.id!=='string'||!idPattern.test(body.id))throw new SubmissionUnknownError();
  return body.id;
}

export async function queryReferenceImage(id:string,transport:LongXiaTransport) {
  if(!idPattern.test(id))throw Error('图片任务编号无效。');
  const response=await transport.request('/images/generations/tasks/'+encodeURIComponent(id),{method:'GET'});
  if(!response.ok)throw new ProviderRejectedError(response.status);
  const body=await response.json() as {id?:unknown;status?:unknown;data?:unknown;billing?:unknown};
  if(body.id!==id)throw Error('图片服务返回的任务编号不匹配。');
  const state=body.status==='succeeded'?'SUCCEEDED':body.status==='failed'?'FAILED':
    body.status==='submitted'?'QUEUED':body.status==='running'?'RUNNING':'UNKNOWN';
  // The provider's expiring URL is deliberately returned to the caller, never written to logs.
  const first=Array.isArray(body.data)?body.data[0] as {url?:unknown}|undefined:undefined;
  const bill=body.billing && typeof body.billing==='object'?body.billing as Record<string,unknown>:{};
  const actualCostCny=bill.settled===true && bill.currency==='CNY' && typeof bill.amount==='number' && Number.isFinite(bill.amount) && bill.amount>=0 ? bill.amount : null;
  return {id,state,resultUrl:typeof first?.url==='string'?first.url:null,actualCostCny};
}

// Synchronous image edits are not generation tasks. Never turn a lost response into a retry.
export async function editReferenceImage(input:ReferenceImageInput,transport:LongXiaTransport){
  if(!/^[a-zA-Z0-9_.-]{1,100}$/.test(input.model)||!input.prompt.trim()||input.prompt.length>6000||
     !/^\d{3,4}x\d{3,4}$/.test(input.size)||!input.images.length||input.images.length>3||
     input.images.some(v=>v.length>12000000||!imagePattern.test(v)))throw Error('编辑输入无效。');
  let res:Response;
  try{
    const multi=input.endpoint==='/images/generations';
    res=await transport.request(multi?'/images/generations':'/images/edits',{method:'POST',body:multi?{
      model:input.model,prompt:input.prompt,images:[...input.images],size:input.size,n:1,response_format:'url'
    }:{
      model:input.model,prompt:input.prompt,images:input.images.map(image_url=>({image_url})),
      input_fidelity:'high',size:input.size,n:1,output_format:'png',response_format:'b64_json'
    }});
  }catch{throw new SubmissionUnknownError()}
  if(!res.ok){
    if([400,401,402,403,404,422].includes(res.status)){
      const r=await res.json().catch(()=>({})) as {error?:{code?:unknown;message?:unknown};message?:unknown};
      const hint=String(r.error?.message??r.message??'').replace(/data:image\S+|https?:\S+|[A-Za-z0-9_\-+/=]{20,}|sk-\S+|Bearer\s+\S+/ig,'…');
      const error=new ProviderRejectedError(res.status);
      error.message='图片请求被拒绝 HTTP '+res.status+' '+hint.slice(0,210);
      throw error;
    }
    throw new SubmissionUnknownError();
  }
  const r=await res.json() as {id?:unknown;data?:{b64_json?:unknown;url?:unknown}[]};
  const data=Array.isArray(r.data)&&r.data.length===1?r.data[0]?.b64_json:null;
  const url=Array.isArray(r.data)&&r.data.length===1?r.data[0]?.url:null;
  let png:Buffer;
  if(typeof data==='string'&&data.length<=36000000&&/^[A-Za-z0-9+/]+=*$/.test(data))png=Buffer.from(data,'base64');
  else if(typeof url==='string'&&url.startsWith('https://')){
    const dir=await mkdtemp(join(tmpdir(),'lion-image-')),file=join(dir,'still');
    try{
      const received=await downloadLongXiaVideo(url,file);
      if(received.bytes>32000000)throw new SubmissionUnknownError();
      png=await readFile(file);
    }finally{await rm(dir,{recursive:true,force:true})}
  }else throw new SubmissionUnknownError();
  const request=res.headers.get('x-request-id');
  return {png,taskId:typeof r.id==='string'&&idPattern.test(r.id)?r.id:null,
    upstreamRequest:request&&idPattern.test(request)?request:null};
}
