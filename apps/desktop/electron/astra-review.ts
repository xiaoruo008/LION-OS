import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { createServer } from 'node:http';
import path from 'node:path';
import { listenLocal } from './hermes-public-research.ts';
import { astraReviewRoute, parseAstraUsage, type AstraUsage } from './model-router-service.ts';

export const reviewPrompt = 'Call lion_inspect_cut once with {}. Report technical dimensions and duration, with human review required. Never publish.';
type Facts = { width:number; height:number; durationMs:number };
const tool = 'lion_inspect_cut';

// Translate only this one read-only tool. No chat history, media, paths or customer text leave the device.
export async function runReviewGateway(opts: {
  python:string; script:string; root:string; credential:string;
  inspect:()=>Promise<Facts>; usage:AstraUsage[]; authorize:()=>void;
}) {
  const relay = randomBytes(32).toString('hex');
  const home = mkdtempSync(path.join(opts.root, 'review-hermes-'));
  const route = astraReviewRoute;
  let facts: Facts | undefined;
  let stage = 'start';
  let callId = '';
  let fault = '';
  const controller = new AbortController();
  async function ask() {
    opts.authorize();
    const body = {
      model:route.model, reasoning:{effort:route.effort}, store:false, stream:true, max_output_tokens:512,
      input:facts ? 'Return one sentence in Chinese. Report the measured resolution and duration in seconds. Human review is required. Do not claim approval. '+JSON.stringify(facts) : reviewPrompt,
      ...(!facts ? { tools:[{type:'function',name:tool,description:'Measure the selected draft locally',strict:true,
        parameters:{type:'object',properties:{},required:[],additionalProperties:false}}],tool_choice:{type:'function',name:tool} } : {}),
    };
    const r = await fetch(route.url,{method:'POST',headers:{Authorization:'Bearer '+opts.credential,'Content-Type':'application/json'},
      body:JSON.stringify(body),redirect:'error',signal:AbortSignal.any([controller.signal,AbortSignal.timeout(60000)])});
    if (!r.ok || !r.body) throw Error('HTTP_'+r.status);
    const reader=r.body.getReader();
    const decoder=new TextDecoder();
    let text='';
    try {
      for (;;) {
        const {value,done}=await reader.read();
        if (done) break;
        text+=decoder.decode(value,{stream:true});
        if (text.length>512000) throw Error('SIZE');
      }
    } finally { await reader.cancel(); }
    const lines=text.split(/\r?\n/).filter(x=>x.startsWith('data:') && x.slice(5).trim()!=='[DONE]');
    const response=lines.length ? lines.map(x=>JSON.parse(x.slice(5))).find(x=>x.type==='response.completed')?.response : JSON.parse(text);
    const usage=parseAstraUsage(response);
    opts.usage.push(usage);
    if (!Array.isArray(response.output)) throw Error('OUTPUT');
    const outputs=response.output.filter((x:{type:string})=>x.type!=='reasoning');
    if (outputs.length!==1) throw Error('OUTPUT');
    const output=outputs[0];
    if (!facts) {
      if (output.type!=='function_call' || output.name!==tool || !/^call_[\w-]{1,160}$/.test(output.call_id) ||
          !/^\{\s*\}$/.test(output.arguments)) throw Error('TOOL');
      callId=output.call_id;
      return {role:'assistant',content:null,tool_calls:[{id:callId,type:'function',function:{name:tool,arguments:'{}'}}]};
    }
    const content=output.content?.[0]?.text;
    if (output.type!=='message' || typeof content!=='string' || content.length>400 || !content.includes(String(facts.width)) ||
        !content.includes(String(facts.height)) || !content.includes(String(facts.durationMs/1000)) || !/人工|人为/.test(content)) throw Error('SUMMARY');
    return {role:'assistant',content};
  }
  const server=createServer(async (req,res)=>{
    const send=(data:unknown)=>res.writeHead(200,{'Content-Type':'application/json'}).end(JSON.stringify(data));
    if(stage==='done') {res.writeHead(403).end();return;}
    if(req.method==='GET' && req.url==='/v1/models') { send({object:'list',data:[{id:route.model,object:'model'}]});return; }
    if (req.method!=='POST' || req.headers.authorization!=='Bearer '+relay || fault) {res.writeHead(403).end();return;}
    try {
      let body='';
      req.setEncoding('utf8');
      for await(const part of req) { body+=part; if(body.length>262144) throw Error('SIZE'); }
      if (req.url==='/inspect' && stage==='tool' && body==='{}') {
        stage='checking';
        opts.authorize();
        facts=await opts.inspect();
        stage='summary';
        send(facts);return;
      }
      if (req.url!=='/v1/chat/completions' || !['start','summary'].includes(stage)) throw Error('ORDER');
      stage='calling';
      const request=JSON.parse(body);
      if (!facts && !request.tools?.some((t:{function?:{name?:string}})=>t.function?.name===tool)) throw Error('SCOPE');
      if (facts && !request.messages?.some((t:{role:string;tool_call_id:string})=>t.role==='tool' && t.tool_call_id===callId)) throw Error('LINK');
      const message=await ask();
      const u=opts.usage.at(-1)!;
      const result={id:u.id,model:route.model,created:Math.floor(Date.now()/1000)};
      const finish_reason=facts?'stop':'tool_calls';
      const usage={prompt_tokens:u.input,completion_tokens:u.output,total_tokens:u.input+u.output};
      stage=facts?'done':'tool';
      if(request.stream) {
        res.writeHead(200,{'Content-Type':'text/event-stream'});
        const delta=message.tool_calls ? {...message,tool_calls:[{index:0,...message.tool_calls[0]}]} : message;
        for(const chunk of [{delta,finish_reason:null},{delta:{},finish_reason}]) {
          res.write('data: '+JSON.stringify({...result,object:'chat.completion.chunk',choices:[{index:0,...chunk}],...(chunk.finish_reason?{usage}:{})})+'\n\n');
        }
        res.end('data: [DONE]\n\n');
      } else send({...result,object:'chat.completion',choices:[{index:0,message,finish_reason}],usage});
    } catch(err) {
      fault=err instanceof Error && /^(HTTP_\d+|SCOPE|LINK|ORDER|OUTPUT|SIZE|TOOL|SUMMARY|RECEIPT)$/.test(err.message)?err.message:'UNCONFIRMED';
      res.writeHead(400).end();
    }
  });
  try {
    const port=await listenLocal(server);
    const env:NodeJS.ProcessEnv={HOME:home,USERPROFILE:home,APPDATA:home,LOCALAPPDATA:home,TEMP:home,TMP:home};
    for(const key of ['SystemRoot','windir','SystemDrive','ComSpec','ProgramFiles','ProgramData','PATH','PATHEXT','NUMBER_OF_PROCESSORS','PROCESSOR_ARCHITECTURE'])
      if(process.env[key]) env[key]=process.env[key];
    const output=await new Promise<string>((resolve,reject)=>{
      const child=execFile(opts.python,['-I','-B','-X','utf8',opts.script,String(port),route.model],
        {cwd:home,env,timeout:155000,windowsHide:true,maxBuffer:1024*1024,encoding:'utf8'},(error,out)=>error?reject(Error('GATEWAY')):resolve(out));
      child.stdin?.on('error',()=>{});
      child.stdin?.end(relay+'\n'+reviewPrompt+'\n');
    });
    if(stage!=='done'||fault||!facts||opts.usage.length!==2) throw Error('INCOMPLETE');
    const last=output.trim().split(/\r?\n/).at(-1);
    if (!last || !JSON.parse(last).session_id) throw Error('SESSION');
    return last;
  } catch {
    throw Error('REVIEW_'+(fault||stage.toUpperCase()));
  } finally {
    controller.abort();server.close();server.closeAllConnections();
  }
}
