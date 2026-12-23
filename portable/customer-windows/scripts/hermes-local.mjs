import { spawn } from 'node:child_process';
import { appendFile, mkdir, open, readFile, realpath, lstat } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { createHash, randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import net from 'node:net';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { acquire } from './lease.mjs';
import { root, data as defaultData, hermes, localModel, stack, visionCpu, visionCuda } from './portable-env.mjs';

const data = path.resolve(process.env.LION_APP_DATA?.trim() || defaultData);

const cliArgs = process.argv.slice(2);
const catalog = cliArgs[0] === '--lion-catalog';
if (catalog) cliArgs.shift();
const shotDraft = cliArgs[0] === '--lion-shot-draft';
const videoBlueprint = cliArgs[0] === '--lion-video-blueprint';
const research = cliArgs[0] === '--lion-research';
if (shotDraft || videoBlueprint || research) cliArgs.shift();
let model = process.env.LION_PORTABLE_MODEL || localModel;
const cloud = process.env.LION_HERMES_CLOUD === '1';
const cloudToken = cloud ? process.env.LION_HERMES_CLOUD_TOKEN : null;
const proxyToken = cloud ? randomBytes(24).toString('hex') : 'local';
const reservationId = process.env.LION_HERMES_RESERVATION_ID;
const cloudMaxCalls = Number(process.env.LION_HERMES_MAX_CALLS);
const billingLog = path.join(data,'logs','hermes-cloud-billing.jsonl');
if (catalog && (cloud || research || videoBlueprint || shotDraft || cliArgs[0] !== 'chat')) {
  throw new Error('Catalog review requires local chat');
}
// Hermes safe-mode intentionally ignores profile skills. Resolve the offline
// component against the application ledger, without touching a user profile or executing Markdown.
async function readCatalogPolicy() {
  const rel='core/skills/commerce/lion-product-draft/SKILL.md';
  const dest=path.join(root,rel),st=await lstat(dest);
  if(!st.isFile()||st.size>32768||await realpath(dest)!==dest)throw new Error('Catalog policy scope');
  const doc=await readFile(dest);
  const digest=createHash('sha256').update(doc).digest('hex');
  const ledger=await readFile(path.join(root,'SHA256SUMS.txt'),'utf8');
  if(!ledger.split(/\r?\n/).includes(digest+'  '+rel))throw new Error('Unverified catalog policy');
  const policy=JSON.parse(doc.toString('utf8').match(/^  lion: (.+)$/m)?.[1]||'{}');
  if(policy.approval!=='INTERNAL_REVIEW'||policy.maxNewChargeCny!==0||policy.enabled!==true||
      policy.published!==false||policy.review!=='manual-before-publication')throw new Error('Unsupported review scope');
  return digest;
}
if (cloud) {
  if (!(videoBlueprint || (research && process.env.LION_NATIVE_VIDEO === '1')) || !cloudToken ||
      !process.env.LION_HERMES_CLOUD_MODEL || !reservationId || ![4,12].includes(cloudMaxCalls)) throw new Error('Cloud authorization unavailable');
  model = process.env.LION_HERMES_CLOUD_MODEL;
}
let cloudCalls=0, cloudUncertain=false;
const lock = research || cloud ? null : await acquire(process.env.LION_PORTABLE_MODEL_LOCK, 60000);
const useCuda = process.env.LION_MODEL_GPU === '1';
let server;
let agent;
let proxy;
const stop = () => { agent?.kill(); server?.kill(); proxy?.closeAllConnections(); proxy?.close(); };
let poll, cancelled=false;
async function observeCancel() {
  if(!catalog||!process.env.LION_CATALOG_CONTROL)return;
  const file=path.resolve(process.env.LION_CATALOG_CONTROL);
  const parts=path.relative(path.join(data,'assets'),file).split(path.sep);
  if(parts.length!==3||!/^prj_[\w-]+$/.test(parts[0])||!/^cat_[a-f0-9-]{36}$/.test(parts[1])||
     parts[2]!=='control.txt'||await realpath(file)!==file||(await lstat(file)).size>16)throw Error('Invalid catalog scope');
  if((await readFile(file,'utf8')).trim()==='cancel'){cancelled=true;stop()}
}
process.once('SIGINT', stop);
process.once('SIGTERM', stop);
try {
  await observeCancel();
  if(cancelled)throw Error('Cancelled');
  const policyDigest=catalog?await readCatalogPolicy():null;
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  const query = Buffer.concat(chunks);
  if(catalog&&query.length>2048)throw Error('Catalog question too long');
  const port = await new Promise((resolve, reject) => {
    const socket = net.createServer();
    socket.once('error', reject);
    socket.listen(0, '127.0.0.1', () => {
      const { port } = socket.address();
      socket.close(error => error ? reject(error) : resolve(port));
    });
  });
  const backend = `http://127.0.0.1:${port}`;
  await mkdir(path.join(data, 'logs'), { recursive: true });
  if (cloud) {
    const billing = await readFile(billingLog,'utf8').catch(error=>{if(error.code!=='ENOENT') throw error; return '';});
    const records = billing.split(/\r?\n/).filter(Boolean).map(line=>JSON.parse(line)).filter(row=>row.reservationId===reservationId);
    const started = records.filter(row=>row.state==='SUBMISSION_UNKNOWN');
    cloudCalls = Math.max(0,...started.map(row=>row.call));
    cloudUncertain = started.some(row=>!records.some(done=>done.call===row.call&&done.state==='USAGE_RECORDED'));
  }
  async function startLocalModel(gpu, directory) {
    const log = await open(path.join(data, 'logs', 'hermes-local-model.log'), 'a');
    try {
      const executable = path.join(directory, 'llama-server.exe');
      if (!existsSync(executable)) return false;
      const weights = path.join(stack, 'models', 'llm', model);
      await log.write(`[LION] ${gpu ? 'CUDA' : 'CPU'} ${executable} ${weights}\n`);
      server = spawn(executable, [
        '--host', '127.0.0.1', '--port', String(port), '-m', path.relative(stack,weights),
        '--alias', model, '-c', '65536',
        ...(model === localModel ? ['--rope-scaling', 'yarn', '--rope-scale', '2', '--yarn-orig-ctx', '32768'] : []),
        ...(gpu && model !== localModel ? ['--flash-attn', 'on', '--cache-type-k', 'q4_0', '--cache-type-v', 'q4_0'] : []),
        '-t', '6', '-ngl', gpu ? '99' : '0', '--no-webui', '--jinja',
      ], { cwd:stack, windowsHide: true, stdio: ['ignore', log.fd, log.fd] });
    } catch (error) {
      await log.write(`[LION] Model process could not start: ${error.code ?? 'UNKNOWN'}\n`);
      return false;
    } finally { await log.close(); }
    let serverError;
    server.on('error', error => { serverError = error; });
    for (let attempt = 0; attempt < 120; attempt++) {
      if (serverError || server.exitCode !== null) return false;
      try { if ((await fetch(`${backend}/health`, { signal: AbortSignal.timeout(700) })).ok) return true; }
      catch { /* Loading */ }
      await delay(300);
    }
    server.kill();
    await new Promise(resolve => server.once('exit', resolve));
    return false;
  }
  async function loadModel() {
    let ready = await startLocalModel(useCuda, useCuda ? visionCuda : visionCpu);
    if (!ready && useCuda) {
      model = localModel;
      ready = await startLocalModel(false, visionCpu);
    }
    if (!ready) throw new Error('Local inference did not become ready');
  }
  if (!research && !cloud) await loadModel();
  let base = backend;
  if (shotDraft || videoBlueprint || research) {
    let schema;
    if(shotDraft){
      if(cloud) throw Error('Shot previews require local inference');
      const {timings}=JSON.parse(query.toString('utf8').split('\n')[1]);
      schema={type:'object',required:['shots'],additionalProperties:false,properties:{shots:{type:'array',minItems:3,maxItems:3,items:{
        type:'object',required:['seconds','action'],additionalProperties:false,properties:{
          seconds:{type:'integer',minimum:1,maximum:10},action:{type:'string',minLength:10,maxLength:320}
        }
      }}}};
      if(timings.length===3){
        schema.properties.shots={type:'array',minItems:3,maxItems:3,items:{type:'object',additionalProperties:false,
          required:['framing'],properties:{framing:{type:'string',minLength:5,maxLength:180}}}};


      }
    }
    if (videoBlueprint) {
      const native = JSON.parse(query.toString('utf8').split('\n').find(line => line.startsWith('{"objective":')));
      schema = JSON.parse(await readFile(path.join(stack, 'manifests', 'video-blueprint.schema.json'), 'utf8'));
      const shot = schema.properties.clips.items.properties;
      shot.asset.maximum = native.availableAssets.length;
      shot.referenceShot.maximum = native.referenceShots.length;
      shot.caption = { type: 'string', enum: [...new Set(['', native.verifiedProduct.name, ...native.verifiedProduct.claims])] };
    }
    proxy = createServer(async (incoming, response) => {
      let unlock;
      try {
        if (!incoming.url?.startsWith('/') || incoming.url.startsWith('//')) throw new Error('Invalid local request');
        if (research && !cloud) {
          if (!['/v1/chat/completions', '/v1/models', '/v1/messages', '/health', '/v1/props', '/props'].includes(incoming.url)) {
            response.writeHead(404).end();
            return;
          }
          unlock = await acquire(process.env.LION_PORTABLE_MODEL_LOCK, 60000);
          await loadModel();
        }
        if (cloud && (incoming.url === '/props' || incoming.url === '/v1/props')) {
          response.writeHead(200, {'content-type':'application/json'}).end(JSON.stringify({default_generation_settings:{n_ctx:65536}}));
          return;
        }
        if (cloud && incoming.url === '/v1/models' && incoming.method === 'GET') {
          response.writeHead(200, {'content-type':'application/json'}).end(JSON.stringify({data:[{id:model}]}));
          return;
        }
        if (cloud && (incoming.url !== '/v1/chat/completions' || incoming.method !== 'POST' || incoming.headers.authorization !== 'Bearer '+proxyToken)) {
          response.writeHead(403).end(); return;
        }
        const parts = [];
        let bytes = 0;
        for await (const chunk of incoming) {
          bytes += chunk.length;
          if (bytes > (cloud ? 256 * 1024 : 2 * 1024 * 1024)) throw new Error('Model request exceeds its size limit');
          parts.push(chunk);
        }
        let body = parts.length ? Buffer.concat(parts) : undefined;
        const headers = { 'content-type': incoming.headers['content-type'] ?? 'application/json' };
        if (cloud) {
          if (cloudUncertain || cloudCalls>=cloudMaxCalls) throw new Error('Cloud inference limit reached or previous result is unknown');
          const request=JSON.parse(body.toString('utf8'));
          if (!Array.isArray(request.messages) || JSON.stringify(request.messages).match(/"type"\s*:\s*"(?:image_url|input_image|input_audio|input_video)"/i)) throw new Error('Private media is not authorized for this model');
          request.model=model;
          request.n=1;
          request.max_tokens=8192;
          if (videoBlueprint) {
            if (/^deepseek-v4(?:\.1)?-flash(?:-|$)/i.test(model)) {
              request.thinking={type:'disabled'};
              delete request.reasoning_effort;
            }
            delete request.tools;
            delete request.tool_choice;
            request.response_format = {type:'json_object'};
          }
          delete request.max_completion_tokens;
          if(request.stream) request.stream_options={...(request.stream_options ?? {}),include_usage:true};
          body=JSON.stringify(request);
          if(Buffer.byteLength(body)>256*1024) throw new Error('Model request exceeds its size limit');
          const priceResponse=await fetch('https://www.moyu.cn/v1/pricing',{
            headers:{Authorization:'Bearer '+cloudToken,Accept:'application/json'},redirect:'manual',signal:AbortSignal.timeout(15000)});
          if(!priceResponse.ok) throw new Error('Current model price is unavailable');
          const priceData=await priceResponse.json();
          const price=Array.isArray(priceData.data)?priceData.data.find(row=>row.model_name===model)?.peak_pricing:null;
          const maxInput=Number(process.env.LION_HERMES_INPUT_RATE),maxOutput=Number(process.env.LION_HERMES_OUTPUT_RATE);
          if(!price || !Number.isFinite(maxInput) || !Number.isFinite(maxOutput) ||
             typeof price.input_price_peak!=='number' || typeof price.output_price_peak!=='number' ||
             price.input_price_peak>maxInput || price.output_price_peak>maxOutput) throw new Error('Current model price exceeds the reserved limit');
          // Several agent requests may have been waiting for pricing at once.
          if (cloudUncertain || cloudCalls>=cloudMaxCalls) throw new Error('Cloud inference limit reached or previous result is unknown');
          cloudCalls++;
          const receipt={at:new Date().toISOString(),reservationId,provider:'moyu',model,call:cloudCalls};
          await appendFile(billingLog,JSON.stringify({...receipt,state:'SUBMISSION_UNKNOWN'})+'\n','utf8');
          let answer;
          try {
            answer=await fetch('https://www.moyu.cn/v1/chat/completions',{method:'POST',
              headers:{'Content-Type':'application/json',Authorization:'Bearer '+cloudToken},body,redirect:'manual',signal:AbortSignal.timeout(120000)});
          } catch { cloudUncertain=true; throw new Error('Cloud result unknown; no automatic retry'); }
          if(answer.status>=300 && answer.status<400) {cloudUncertain=true;throw new Error('Cloud endpoint redirected; credentials were not forwarded');}
          const payload=Buffer.from(await answer.arrayBuffer());
          if(payload.length>8*1024*1024){cloudUncertain=true;throw new Error('Cloud response exceeds size limit');}
          let usage=null,requestId=null;
          const samples=payload.toString('utf8').split(/\r?\n/).map(line=>line.startsWith('data:')?line.slice(5).trim():line);
          for(const sample of samples){try{const parsed=JSON.parse(sample);if(parsed.usage)usage=parsed.usage;if(typeof parsed.id==='string')requestId=parsed.id;}catch{/* SSE marker */}}
          const reasoning=usage?.completion_tokens_details?.reasoning_tokens;
          if (!answer.ok || !usage || !requestId || (videoBlueprint && (usage.completion_tokens>=8192 ||
               (reasoning>0 && usage.completion_tokens-reasoning<4)))) cloudUncertain=true;
          await appendFile(billingLog,JSON.stringify({...receipt,state:answer.ok?(usage&&requestId?'USAGE_RECORDED':'SETTLEMENT_UNKNOWN'):'RESPONSE_ERROR',httpStatus:answer.status,requestId,usage})+'\n','utf8');
          response.writeHead(answer.status,{'content-type':answer.headers.get('content-type')??'application/json'}).end(payload);
          return;
        }
        if (research && process.env.LION_RESEARCH_PRODUCT === '1' &&
            incoming.method === 'POST' && incoming.url === '/v1/chat/completions') {
          const request = JSON.parse(body.toString('utf8'));
          if (Array.isArray(request.tools) && request.tools.length) {
            const gate = await fetch(process.env.LION_RESEARCH_BRIDGE, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + process.env.LION_RESEARCH_TOKEN },
              body: JSON.stringify({ name: '__readiness' }),
              signal: AbortSignal.timeout(2200),
            }).then(reply => reply.json());
            if (gate.nextTools?.length) {
              request.tools = request.tools.filter(tool => gate.nextTools.includes(tool.function?.name));
              if (!request.tools.length) throw new Error('Required scoped research tool missing from the model request');
              request.tool_choice = 'required';
              body = JSON.stringify(request);
            }
          }
        }
        if (schema && incoming.method === 'POST' && incoming.url === '/v1/chat/completions') {
          const request = JSON.parse(body.toString('utf8'));
          delete request.tools;
          delete request.tool_choice;
          if(shotDraft){
            request.temperature=0.25;
            request.max_tokens=650;
          }
          request.response_format = { type: 'json_schema', json_schema: { name: 'lion_video_blueprint', strict: true, schema } };
          body = JSON.stringify(request);
        }
        const answer = await fetch(backend + incoming.url, { method: incoming.method, headers, ...(body ? { body } : {}) });
        response.writeHead(answer.status, { 'content-type': answer.headers.get('content-type') ?? 'application/json' });
        if (answer.body) await pipeline(Readable.fromWeb(answer.body), response, { end: false });
      } catch (error) {
        if (!response.headersSent) response.writeHead(502, { 'content-type': 'application/json' });
        response.end(JSON.stringify({ error: { message: error.message } }));
      } finally {
        if (unlock) {
          try {
            if (server?.exitCode === null) {
              const exited = new Promise(resolve => server.once('exit', resolve));
              server.kill();
              await exited;
            }
            server = undefined;
          } finally { await unlock(); }
        }
        if (!response.writableEnded) response.end();
      }
    });
    const relayPort = await new Promise((resolve, reject) => {
      proxy.once('error', reject);
      proxy.listen(0, '127.0.0.1', () => resolve(proxy.address().port));
    });
    base = `http://127.0.0.1:${relayPort}`;
  }
  const git = path.join(hermes, 'git');
  if(catalog){
    await observeCancel();
    if(cancelled)throw Error('Cancelled');
    poll=setInterval(()=>observeCancel().catch(()=>{cancelled=true;stop()}),300);
    poll.unref();
  }
  if(catalog)console.log(JSON.stringify({event:'catalog_model',model,policyDigest,profileSkills:false,cloud:false}));
  agent = spawn(path.join(hermes, 'python', 'python.exe'), [
    ...(research ? [path.join(import.meta.dirname, 'hermes-research.py')] :
      ['-m', 'hermes_cli.main', ...cliArgs, '--safe-mode', '--provider', 'custom']),
    '--base-url', `${base}/v1`, '--model', model,
  ], {
    cwd: data, stdio: ['pipe', 'inherit', 'inherit'], windowsHide: true,
    env: {
      ...process.env, LION_HERMES_CLOUD_TOKEN:'', DEEPSEEK_API_KEY:'', MOYU_API_TOKEN:'', LION_MODEL_PROXY_TOKEN:proxyToken,
      ...(cloud ? { OPENAI_API_KEY:proxyToken, OPENAI_BASE_URL:base+'/v1' } : {}),
      PYTHONPATH: path.join(hermes, 'agent'), HF_HUB_OFFLINE: '1',
      HERMES_GIT_BASH_PATH: path.join(git, 'bin', 'bash.exe'),
      PATH: [path.join(git, 'cmd'), path.join(git, 'usr', 'bin'), process.env.PATH].join(';'),
      GIT_CONFIG_NOSYSTEM: '1',
    },
  });
  agent.stdin.on('error', () => { /* Agent process reports its own exit. */ });
  agent.stdin.end(query);
  process.exitCode = await new Promise((resolve, reject) => {
    agent.once('error', reject);
    agent.once('exit', code => resolve(code ?? 1));
  });
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
} finally {
  clearInterval(poll);
  stop();
  await lock?.();
}
