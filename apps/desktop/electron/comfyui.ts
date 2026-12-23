/**
 * LION 原生图片生成 Adapter —— ComfyUI 工作流执行器。
 *
 * 职责边界：
 * - ComfyUI 只是独立运行的工作流执行服务，不是 LION UI。
 * - 所有业务记账、幂等、资产入库由 LION 主进程负责。
 * - 只走官方 HTTP API；不读取 ComfyUI 内部 Python 对象。
 * - 零 API 费用（本地推理）；任何收费模型必须显式换 Provider。
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { appDataRoot } from './paths.ts';

export const COMFYUI_BASE = process.env.LION_COMFYUI_URL ?? 'http://127.0.0.1:8188';
export const COMFYUI_IMAGE_MODEL = 'v1-5-pruned-emaonly.safetensors';
export const COMFYUI_WORKFLOW_VERSION = 'loop26.1-ugc-txt2img-v1';
export const COMFYUI_MODEL_LICENSE = 'CreativeML OpenRAIL-M';
export const LOCAL_COST_CNY = 0;

// 工作流文件随交付物放工程内；生产部署时可由环境变量覆盖到应用数据目录。
const WORKFLOW_PATH = process.env.LION_COMFYUI_WORKFLOW ??
  path.join(appDataRoot(), 'workflows', 'ugc_txt2img_916.json');

/** 与 moyu.ts 的 generationIntentKey 同构：同一生成意图只有一个有效请求。 */
export function imageIntentKey(input: {
  projectId: string; prompt: string; ratio: string; seed: number | null;
  workflowVersion: string; creativeDirection?: string | undefined;
}): string {
  const norm = (s: string) => s.trim().replace(/\s+/g, ' ');
  const raw = [
    norm(input.projectId), norm(input.prompt), input.ratio,
    input.seed ?? 'auto', input.workflowVersion, norm(input.creativeDirection ?? ''),
  ].join('|');
  return crypto.createHash('sha256').update(raw).digest('hex').slice(0, 32);
}

async function httpJson<T = any>(urlPath: string, init?: RequestInit, timeoutMs = 30000): Promise<T> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(COMFYUI_BASE + urlPath, { ...init, redirect: "error", signal: ctrl.signal });
    if (!res.ok) {
      const body = await res.text().catch(() => '');
      throw new Error(`ComfyUI HTTP ${res.status}: ${body.slice(0, 300)}`);
    }
    return (await res.json()) as T;
  } finally {
    clearTimeout(timer);
  }
}

export interface ComfyHealth {
  ok: boolean;
  version: string | null;
  models: string[];
  gpu: string | null;
  vramTotalMiB: number | null;
  error: string | null;
}

export async function healthCheck(): Promise<ComfyHealth> {
  try {
    const stats = await httpJson<any>('/system_stats', undefined, 8000);
    const info = await httpJson<any>('/object_info/CheckpointLoaderSimple', undefined, 8000);
    const models: string[] = (info?.CheckpointLoaderSimple?.input?.required?.ckpt_name?.[0]) ?? [];
    const devices = stats?.devices ?? [];
    const d0 = devices[0] ?? {};
    return {
      ok: true,
      version: stats?.system?.comfyui_version ?? null,
      models,
      gpu: d0.name ?? null,
      vramTotalMiB: typeof d0.vram_total === 'number'
        ? Math.round(d0.vram_total / 1024 / 1024) : null,
      error: null,
    };
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    return { ok: false, version: null, models: [], gpu: null, vramTotalMiB: null, error: msg };
  }
}

export interface ImageJob {
  promptId: string;
  nodeErrors: Record<string, unknown>;
}

export async function submitImageGeneration(input: {
  prompt: string; negativePrompt?: string | undefined; ratio: '9:16' | '16:9' | '1:1'; seed: number;
}): Promise<ImageJob> {
  const raw = JSON.parse(fs.readFileSync(WORKFLOW_PATH, 'utf8'));
  const NEG = input.negativePrompt ?? 'lowres, bad anatomy, bad hands, text, error, missing fingers, extra digit, cropped, worst quality, low quality, jpeg artifacts, signature, watermark, username, blurry';
  const dims = input.ratio === '9:16' ? [576, 1024] : input.ratio === '16:9' ? [1024, 576] : [768, 768];
  raw['2'].inputs.text = input.prompt;
  raw['3'].inputs.text = NEG;
  raw['4'].inputs.width = dims[0];
  raw['4'].inputs.height = dims[1];
  raw['5'].inputs.seed = input.seed;
  const res = await httpJson<{ prompt_id: string; node_errors?: Record<string, unknown> }>(
    '/prompt',
    { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ prompt: raw, client_id: `lion_${crypto.randomUUID()}` }) },
    60000,
  );
  return { promptId: res.prompt_id, nodeErrors: res.node_errors ?? {} };
}

export async function getJobStatus(promptId: string): Promise<{ completed: boolean; status: string }> {
  const hist = await httpJson<Record<string, any>>(`/history/${encodeURIComponent(promptId)}`, undefined, 30000);
  const h = hist?.[promptId];
  if (!h) return { completed: false, status: 'queued' };
  const st = h?.status ?? {};
  return { completed: !!st.completed, status: String(st.status_str ?? 'unknown') };
}

export interface GeneratedImage {
  filename: string;
  subfolder: string;
  type: string;
  width: number | null;
  height: number | null;
}

export async function getJobResult(promptId: string): Promise<GeneratedImage[]> {
  const hist = await httpJson<Record<string, any>>(`/history/${encodeURIComponent(promptId)}`, undefined, 30000);
  const h = hist?.[promptId];
  if (!h) return [];
  const out: GeneratedImage[] = [];
  for (const node of Object.values(h.outputs ?? {}) as any[]) {
    for (const im of (node?.images ?? []) as any[]) {
      out.push({
        filename: im.filename, subfolder: im.subfolder ?? '', type: im.type ?? 'output',
        width: im.metadata?.width ?? null, height: im.metadata?.height ?? null,
      });
    }
  }
  return out;
}

export async function collectGeneratedAssets(outDir: string, images: GeneratedImage[]): Promise<{
  absPath: string; bytes: number; sha256: string;
}[]> {
  fs.mkdirSync(outDir, { recursive: true });
  const saved: { absPath: string; bytes: number; sha256: string }[] = [];
  for (const im of images) {
    const qs = new URLSearchParams({ filename: im.filename, subfolder: im.subfolder, type: im.type });
    const res = await fetch(`${COMFYUI_BASE}/view?${qs.toString()}`, { signal: AbortSignal.timeout(60000) });
    if (!res.ok) throw new Error(`下载图片失败 HTTP ${res.status}`);
    const buf = Buffer.from(await res.arrayBuffer());
    const absPath = path.join(outDir, im.filename);
    fs.writeFileSync(absPath, buf);
    saved.push({
      absPath, bytes: buf.length,
      sha256: crypto.createHash('sha256').update(buf).digest('hex'),
    });
  }
  return saved;
}

export async function waitForJob(promptId: string, timeoutMs = 300000, onTick?: (s: string) => void): Promise<void> {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    const s = await getJobStatus(promptId);
    onTick?.(s.status);
    if (s.completed) return;
    if (s.status === 'error') throw new Error('ComfyUI 任务失败');
    await new Promise((r) => setTimeout(r, 2000));
  }
  throw new Error(`ComfyUI 任务超时（${timeoutMs}ms）`);
}

// Product photos stay on disk in this profile. Comfy only receives a random local filename.
export function boundPhoto(row:{projectId:string;skuId:string|null;assetId:string;kind:string;role:string|null},
    project:string,sku:string,refs:readonly string[]) {
  return !!sku && row.projectId===project && row.kind.toLowerCase()==='image' &&
    ((row.skuId===sku && row.role==='PRODUCT_REFERENCE') ||
     ((!row.skuId || row.skuId===sku) && row.role==='workbench_attachment' && refs.includes(row.assetId)));
}
export function referenceIds(value:unknown):string[]{
  try {const list=typeof value==='string'?JSON.parse(value):value;
    return Array.isArray(list)?list.filter((x):x is string=>typeof x==='string'):[];}catch{return [];}
}
const fingerprint=(b:Buffer|string)=>crypto.createHash('sha256').update(b).digest('hex');
export async function productMask(input:{projectId:string;skuId:string;assetId:string;source:string;digest:string;force?:boolean}){
  if(COMFYUI_BASE!=='http://127.0.0.1:8188')throw Error('商品原图只允许使用本机图片服务。');
  const data=appDataRoot(), model='birefnet.safetensors';
  const weights=path.join(data,'..','runtime','comfyui','app','models','background_removal',model);
  const source=fs.readFileSync(input.source), sourceHash=fingerprint(source);
  if(!input.skuId || !input.assetId || !input.projectId || sourceHash!==input.digest.replace(/^sha256:/,''))throw Error('商品原图指纹不符，请重新选择。');
  if(!fs.existsSync(weights))throw Error('本机没有安装 BiRefNet，请校验运行目录。');
  const hash=crypto.createHash('sha256');
  for await(const chunk of fs.createReadStream(weights))hash.update(chunk);
  const modelHash=hash.digest('hex');
  const spec={projectId:input.projectId,skuId:input.skuId,assetId:input.assetId,sourceHash,model,modelHash,revision:1};
  const key=fingerprint(JSON.stringify(spec)), cache=path.join(data,'cache','product-masks',key);
  const manifest=path.join(cache,'current.json');
  if(!input.force && fs.existsSync(manifest)){
    try{
      const stored=JSON.parse(fs.readFileSync(manifest,'utf8'));
      const mask=path.join(cache,stored.maskHash+'.png');
      if(/^[a-f0-9]{64}$/.test(stored.maskHash) && JSON.stringify(stored.spec)===JSON.stringify(spec) &&
        fingerprint(fs.readFileSync(mask))===stored.maskHash)return {spec,key,mask,maskHash:String(stored.maskHash),promptId:String(stored.promptId),hit:true};
    }catch{/* failed integrity check, recompute */}
  }
  const info=await httpJson('/object_info/LoadBackgroundRemovalModel',undefined,8000);
  if(!JSON.stringify(info?.LoadBackgroundRemovalModel?.input?.required?.bg_removal_name??[]).includes('"'+model+'"'))
    throw Error('本机图片服务无法加载 BiRefNet，已停止生成。');
  const dir=path.join(data,'comfyui','input'),ext=path.extname(input.source).toLowerCase();
  if(!/^\.(webp|png|jpe?g)$/.test(ext))throw Error('请使用 JPG、PNG 或 WebP 原图。');
  const id=crypto.randomUUID(),filename='sku_'+id+ext;
  fs.mkdirSync(dir,{recursive:true});
  fs.writeFileSync(path.join(dir,filename),source,{flag:'wx'});
  const prompt={
    1:{class_type:'LoadImage',inputs:{image:filename}},
    2:{class_type:'LoadBackgroundRemovalModel',inputs:{bg_removal_name:model}},
    3:{class_type:'RemoveBackground',inputs:{image:['1',0],bg_removal_model:['2',0]}},
    4:{class_type:'MaskToImage',inputs:{mask:['3',0]}},
    5:{class_type:'SaveImage',inputs:{images:['4',0],filename_prefix:'mask_'+id}}
  };
  const job=await httpJson<{prompt_id:string}>('/prompt',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({prompt,client_id:id})});
  if(!job.prompt_id)throw Error('抠图任务未返回编号。');
  await waitForJob(job.prompt_id);
  const [im]=await getJobResult(job.prompt_id);
  if(!im || im.type!=='output'||im.subfolder||!im.filename.startsWith('mask_'+id)||path.basename(im.filename)!==im.filename)throw Error('抠图回执不匹配。');
  const bytes=fs.readFileSync(path.join(data,'comfyui','output',im.filename));
  const maskHash=fingerprint(bytes);
  fs.mkdirSync(cache,{recursive:true});
  const mask=path.join(cache,maskHash+'.png');
  if(!fs.existsSync(mask))fs.writeFileSync(mask,bytes,{flag:'wx'});
  else if(fingerprint(fs.readFileSync(mask))!==maskHash){
    const damaged=path.join(cache,id+'.damaged');
    fs.renameSync(mask,damaged);
    fs.writeFileSync(mask,bytes,{flag:'wx'});
  }
  if(fingerprint(fs.readFileSync(mask))!==maskHash)throw Error('抠图缓存已损坏，请检查本地缓存。');
  const tmp=path.join(cache,id+'.json');
  fs.writeFileSync(tmp,JSON.stringify({spec,maskHash,promptId:job.prompt_id}),{flag:'wx'});
  fs.renameSync(tmp,manifest);
  return {spec,key,mask,maskHash,promptId:job.prompt_id,hit:false};
}

export function requireCutConfirmation(cut:{key:string;maskHash:string},proof?:string){
  if(proof!==cut.key+':'+cut.maskHash)throw Error('请重新核对本款商品轮廓。');
}
export async function composeProduct(input:{confirmedCut?:string|undefined;source:string;cut:Awaited<ReturnType<typeof productMask>>;scene:string;dest:string;
  worker:{request:(action:string,payload:Record<string,unknown>,timeout?:number)=>Promise<{status:string;result?:unknown}>}}){
  const {cut,source,scene,dest,worker}=input;
  requireCutConfirmation(cut,input.confirmedCut);
  if(fingerprint(fs.readFileSync(source))!==cut.spec.sourceHash || fingerprint(fs.readFileSync(cut.mask))!==cut.maskHash)throw Error('商品或遮罩已变更。');
  if(!/^[a-z_]{1,32}$/.test(scene))throw Error('请重新选择场景。');
  const job=await submitImageGeneration({prompt:'Professional empty '+scene.replaceAll('_',' ')+
    ' photography background, empty foreground, soft shadows, warm neutral colors, diffuse daylight, no products',
    negativePrompt:'objects, people, pets, text, logos, watermarks, products, clutter',ratio:'9:16',seed:crypto.randomInt(1,2147483647)});
  await waitForJob(job.promptId);
  const [im]=await getJobResult(job.promptId);
  if(!im || im.type!=='output'||im.subfolder||path.basename(im.filename)!==im.filename)throw Error('本机场景图片未返回。');
  const background=path.join(appDataRoot(),'comfyui','output',im.filename);
  fs.mkdirSync(path.dirname(dest),{recursive:true});
  const res=await worker.request('product_composite',{source,sourceHash:cut.spec.sourceHash,mask:cut.mask,
    maskHash:cut.maskHash,background,dest},60000);
  if(res.status!=='OK'||!res.result)throw Error('商品合成未通过，请检查原图和遮罩。');
  const result=res.result as {sha256:string;meanAbsDiff:number;bytes:number};
  if(!Number.isFinite(result.meanAbsDiff)||fingerprint(fs.readFileSync(dest))!==result.sha256)throw Error('场景图片校验失败。');
  return {...result,backgroundId:job.promptId,product_sha256:cut.spec.sourceHash};
}

// Only original storyboard previews are accepted. No merchant photo or previous client path is passed.
export async function repaintBoard(bytes:Buffer, prompt:string, seed:number){
  if(COMFYUI_BASE!=='http://127.0.0.1:8188')throw Error('仅支持本机图像服务。');
  const name='story-'+crypto.randomUUID()+'.png';
  const form=new FormData();
  form.append('image',new Blob([Uint8Array.from(bytes)],{type:'image/png'}),name);
  const uploaded=await httpJson<{name:string}>('/upload/image',{method:'POST',body:form});
  if(uploaded.name!==name)throw Error('无法确认本地输入。');
  const graph={
    1:{class_type:'CheckpointLoaderSimple',inputs:{ckpt_name:COMFYUI_IMAGE_MODEL}},
    2:{class_type:'CLIPTextEncode',inputs:{clip:['1',1],text:prompt}},
    3:{class_type:'CLIPTextEncode',inputs:{clip:['1',1],text:'watermark, bad anatomy, distorted, text, illustration, extra fingers, warped geometry, extra legs'}},
    4:{class_type:'LoadImage',inputs:{image:name}},
    5:{class_type:'VAEEncode',inputs:{pixels:['4',0],vae:['1',2]}},
    6:{class_type:'KSampler',inputs:{model:['1',0],positive:['2',0],negative:['3',0],latent_image:['5',0],seed,steps:9,cfg:4,sampler_name:'euler',scheduler:'normal',denoise:0.13}},
    7:{class_type:'VAEDecode',inputs:{samples:['6',0],vae:['1',2]}},
    8:{class_type:'SaveImage',inputs:{images:['7',0],filename_prefix:'LION_Scene'}}
  };
  const response=await httpJson<{prompt_id:string}>('/prompt',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({client_id:crypto.randomUUID(),prompt:graph})});
  if(!response.prompt_id)throw Error('本机图片服务未返回任务号。');
  return response.prompt_id;
}
export async function boardResult(id:string){
  if(COMFYUI_BASE!=='http://127.0.0.1:8188')throw Error('仅支持本机图像服务。');
  await waitForJob(id,210000);
  const [im]=await getJobResult(id);
  if(!im||im.type!=='output'||!/^LION_Scene[_0-9]+\.png$/.test(im.filename)||im.subfolder)throw Error('未找到本机分镜结果。');
  const result=await fetch(COMFYUI_BASE+'/view?'+new URLSearchParams({filename:im.filename,type:'output'}),{redirect:'error',signal:AbortSignal.timeout(30000)});
  if(!result.ok)throw Error('读取本地分镜失败。');
  return Buffer.from(await result.arrayBuffer());
}
