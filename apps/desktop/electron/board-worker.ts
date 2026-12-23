import {createHash,randomUUID} from 'node:crypto';
function wanGraph(...args:unknown[]):never{throw Error('Private workflow unavailable')}
import {nativeImage} from 'electron';
export const digest=(v:Buffer|string)=>createHash('sha256').update(v).digest('hex');
export const sig=(v:unknown)=>digest(JSON.stringify(v));
const host='http://127.0.0.1:8190';
export function validPng(bytes:Buffer){
 if(bytes.length>64e6||bytes.length<57||bytes.toString('hex',0,8)!=='89504e470d0a1a0a'||bytes.readUInt32BE(16)*bytes.readUInt32BE(20)>4e7)throw Error('PNG');
 const im=nativeImage.createFromBuffer(bytes);
 if(im.isEmpty()||im.getSize().width!==bytes.readUInt32BE(16)||im.getSize().height!==bytes.readUInt32BE(20)||im.toBitmap().length!==im.getSize().width*im.getSize().height*4)throw Error('DECODE');
 return im;
}
export function graph(prompt:string,seed:number,refs:string[],size={width:1536,height:864}){
 const nodes:Record<string,{class_type:string,inputs:Record<string,unknown>}>={};
 function add(type:string,inputs:Record<string,unknown>){const k=String(Object.keys(nodes).length+1);nodes[k]={class_type:type,inputs};return [k,0]}
 const model=add('UNETLoader',{unet_name:'flux-2-klein-4b.safetensors',weight_dtype:'default'});
 const clip=add('CLIPLoader',{clip_name:'qwen_3_4b.safetensors',type:'flux2',device:'default'});
 const vae=add('VAELoader',{vae_name:'flux2-vae.safetensors'});
 let positive=add('CLIPTextEncode',{clip,text:prompt});
 for(const name of refs){
  const pixels=add('LoadImage',{image:name});
  const latent=add('VAEEncode',{pixels,vae});
  positive=add('ReferenceLatent',{conditioning:positive,latent});
 }
 const noise=add('RandomNoise',{noise_seed:seed});
 const guider=add('BasicGuider',{model,conditioning:positive});
 const sampler=add('KSamplerSelect',{sampler_name:'euler'});
 const sigmas=add('Flux2Scheduler',{...size,steps:4});
 const latent_image=add('EmptyFlux2LatentImage',{...size,batch_size:1});
 const samples=add('SamplerCustomAdvanced',{noise,guider,sampler,sigmas,latent_image});
 const images=add('VAEDecode',{samples,vae});
 const save=add('SaveImage',{images,filename_prefix:'lion_'+sig(nodes).slice(0,24)});
 return {nodes,key:String(save[0])};
}
type Access=(route:string,init?:RequestInit)=>Promise<Response>;
const request:Access=async(route,init={})=>{
 const r=await fetch(host+route,{...init,redirect:'error',signal:AbortSignal.timeout(30000)});
 if(!r.ok)throw Error('WORKER_HTTP_'+r.status);
 return r;
};
const query=async(p:string)=>await(await request(p)).json() as any;
export type Ticket={client:string;id?:string;sent?:boolean;graphHash?:string;files?:string[];since:number};
export async function generate(t:Ticket,prompt:string,seed:number,inputs:Buffer[],save:(what:string,payload?:unknown)=>void,guard:()=>void,size?:{width:number,height:number},motion?:{shot:string;variant:number}){
 const ws=new WebSocket(host.replace('http:','ws:')+'/ws?clientId='+t.client);
 ws.onerror=()=>{};let progress=0;
 ws.onmessage=e=>{if(typeof e.data==='string'){const ev=JSON.parse(e.data);if(ev.type==='progress'&&ev.data?.prompt_id===t.id)progress++}};
 try{
  if(!t.files){
   const q=await query('/queue');
   if(q.queue_running.length||q.queue_pending.length)throw Error('BUSY');
   const names:string[]=[];
   for(const buf of inputs){
    guard();validPng(buf);const data=new FormData(),name='lion_'+digest(buf)+'_'+randomUUID()+'.png';
    data.set('image',new Blob([new Uint8Array(buf)],{type:'image/png'}),name);
    const r=await(await request('/upload/image',{method:'POST',body:data})).json()as any;
    if(r.name!==name||r.subfolder||r.type!=='input')throw Error('UPLOAD');
    const copy=Buffer.from(await(await request('/view?type=input&filename='+name)).arrayBuffer());
    if(digest(copy)!==digest(buf))throw Error('INPUT_HASH');
    names.push(name)
   }
   t.files=names;
  }
  const {nodes,key}=motion?motionGraph(motion.shot,t.files[0]!,seed,motion.variant,t.files[1]):graph(prompt,seed,t.files,size);
  if(t.sent&&t.graphHash!==sig(nodes))throw Error('GRAPH_CHANGED');
  if(!t.sent){
   guard();t.sent=true;t.graphHash=sig(nodes);save('SUBMIT',nodes);
   const reply=await(await request('/prompt',{method:'POST',body:JSON.stringify({client_id:t.client,prompt:nodes}),headers:{'content-type':'application/json'}})).json() as any;
   if(!/^[a-zA-Z0-9_-]+$/.test(reply.prompt_id))throw Error('REQUEST_ID');
   t.id=reply.prompt_id;save('ACCEPTED');
  }
  if(!t.id){
   const [q,h]=await Promise.all([query('/queue'),query('/history?max_items=100')]);
   const own=[...q.queue_running,...q.queue_pending,...Object.values(h).map((v:any)=>v.prompt)].filter(v=>v?.[3]?.client_id===t.client&&sig(v[2])===t.graphHash);
   if(own.length!==1)throw Error('UNKNOWN_SUBMISSION');
   t.id=own[0][1];save('RECONCILED');
  }
  const end=Date.now()+900000;
  while(Date.now()<end){
   const h=(await query('/history/'+t.id))[t.id!];
   if(!h){await new Promise(r=>setTimeout(r,1500));continue}
   if(h.prompt[1]!==t.id||h.prompt[3].client_id!==t.client||sig(h.prompt[2])!==t.graphHash)throw Error('HISTORY_BINDING');
   if(!h.status.completed||h.status.status_str!=='success'){save('MODEL_ERROR',h.status.status_str);throw Error('MODEL_ERROR')}
   if(motion){
    const video=Object.values(h.outputs[key]).flat().filter((o:any)=>o?.type==='output'&&!o.subfolder&&new RegExp('^lion10_'+motion.shot+'_'+seed+'_\\d+_?\\.mp4$').test(o.filename)) as {filename:string}[];
    if(video.length!==1)throw Error('OUTPUT');
    const filename=video[0]!.filename;
    const raw=Buffer.from(await(await request('/view?type=output&filename='+filename)).arrayBuffer());
    if(raw.length<4096||raw.toString('ascii',4,8)!=='ftyp')throw Error('VIDEO');
    save('RECEIVED',{progress,filename,history:sig(h),hash:digest(raw)});return raw
   }
   const o=h.outputs[key]?.images?.[0];
   if(o?.type!=='output'||o.subfolder||!/^lion_[a-f0-9]+_\d+_?\.png$/.test(o.filename))throw Error('OUTPUT');
   const bytes=Buffer.from(await(await request('/view?type=output&filename='+o.filename)).arrayBuffer());
   const im=validPng(bytes);save('DECODED',{progress,filename:o.filename,history:sig(h),size:im.getSize(),hash:digest(bytes)});
   return bytes;
  }
  throw Error('TIMEOUT');
 }finally{ws.close()}
}
function motionGraph(shot:string,file:string,seed:number,variant:number,end?:string){
 if(!/^lion_[0-9a-f]{64}_[a-f0-9-]{36}\.png$/.test(file)||![1,2,3,4,5].includes(variant))throw Error('SOURCE');
 const key=shot==='S04'?'GROUND':shot==='S02'?'S04':shot==='S08'?'S08':shot==='S06'?'S09':'';
 if(!key)throw Error('SCOPE');
 const nodes=wanGraph(key,'lion09_'+file.slice(5,69)+'.png',seed,variant===2?8:5,end?'lion09_'+end.slice(5,69)+'.png':undefined);
 if(end&&'13' in nodes)nodes[13].inputs.image=end;
 if(variant>=4){
  if(shot==='S04'){
   nodes[7].inputs.length=141;
   nodes[5].inputs.text='One dog climbs the entire ramp into the trunk, moving diagonally up and right. He immediately steps onto the low end and continues at a steady pace until BOTH back feet disappear inside the dark open hatch at upper right. The ramp is empty. Uncut side profile showing all steps. Rigid static ramp. Camera completely still.';
  }
 }
 nodes[4].inputs.image=file;
 nodes[12].inputs.filename_prefix='lion10_'+shot+'_'+seed;
 if(shot==='S04'&&variant===3)nodes[5].inputs.text='The dog runs up the ramp and directly into the back of the car. All four paws land deep inside the cargo area. The empty ramp and dark car stay perfectly still. Side view. Continuous shot.';
 if(shot==='S08')nodes[5].inputs.text='Both hands firmly gripping the outer edges fold the left and right halves upward about the central vertical hinge like closing a book. Rigid black panels. The central soft strap and hook are still attached. Static overhead view.';
 if(shot==='S06')nodes[5].inputs.text='The owner gently scratches the golden retriever behind the ear. Seated inside the open trunk the dog softly leans into her palm. Camera still. Natural sunlight.';
 if(variant===4&&shot==='S08')nodes[5].inputs.text='She lifts both short outer edges towards each other with her hands and folds the object exactly in half like closing a book, pivoting along the vertical center line on the ground. Overhead camera stays fixed over the rigid panels.';
 if(variant===4&&shot==='S02')nodes[5].inputs.text='Holding the straight rigid ramp still, she slowly removes her hand from it. Her fingers move away from the metal. The parked car, black ramp and camera do not move.';
 return {nodes,key:'12'}
}
export function mergeBackground(base:Buffer,edit:Buffer){
 const a=validPng(base),b=validPng(edit),{width,height}=a.getSize();
 if(b.getSize().width!==width||b.getSize().height!==height)throw Error('SIZE');
 const p=a.toBitmap(),q=Buffer.from(p),patch=b.resize({width:240,height:136,quality:'best'}).toBitmap(),mask=Buffer.alloc(p.length);
 for(let y=0;y<136;y++)patch.copy(q,4*((y+30)*width+1),y*960,y*960+960);
 let changed=0;
 for(let y=0;y<height;y++)for(let x=0;x<width;x++){
  const k=4*(y*width+x),alpha=Math.max(0,Math.min(1,(1-Math.hypot((x/width-.079)/.071,(y/height-.114)/.077))*5));
  mask[k+3]=255;mask.fill(Math.round(255*alpha),k,k+3);
  if(mask[k]){if(!p.subarray(k,k+3).equals(q.subarray(k,k+3)))changed++;
   for(let c=k;c<k+3;c++)p[c]=Math.round(p[c]!*(1-alpha)+q[c]!*alpha)}
 }
 const png=(data:Buffer)=>nativeImage.createFromBitmap(data,{width,height}).toPNG();
 const result=png(p),check=validPng(result).toBitmap(),orig=a.toBitmap();
 for(let i=0;i<orig.length;i+=4)if(!mask[i]&&orig.readUInt32LE(i)!==check.readUInt32LE(i))throw Error('MASK_LEAK');
 if(!changed)throw Error('NO_EDIT');
 return {result,mask:png(mask),changed,outside:0,feather:true};
}
export function compose(images:Buffer[]){
 if(images.length!==9)throw Error('COUNT');
 const width=2304,height=1296,tile=768*4,all=Buffer.alloc(width*height*4);
 images.forEach((bytes,i)=>{
  const im=validPng(bytes).resize({width:768,height:432,quality:'best'}).toBitmap();
  for(let y=0;y<432;y++)im.copy(all,((Math.floor(i/3)*432+y)*width+i%3*768)*4,y*tile,(y+1)*tile)
 });
 return nativeImage.createFromBitmap(all,{width,height}).toPNG();
}