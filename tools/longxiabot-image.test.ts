import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {submitReferenceImage,queryReferenceImage} from '../apps/desktop/electron/longxiabot-image.ts';
import {SubmissionUnknownError,type LongXiaTransport} from '../apps/desktop/electron/longxiabot-video.ts';
import {commercialBudget} from '../apps/desktop/electron/commercial-budget.ts';
import {WorksRepo} from '../apps/desktop/electron/works-repo.ts';
import {WorksDb} from '../apps/desktop/electron/works-db.ts';
import {saveCommercialBudget} from '../apps/desktop/electron/commercial-budget.ts';
import {submitNativeReferenceImage,pollNativeReferenceImage,type ImageDeps} from '../apps/desktop/electron/longxiabot-image-production.ts';

test('documented async image task sends image bytes and recovers by the same task id',async()=>{
  let body:Record<string,unknown>={};let postCount=0;
  const server=createServer(async(req,res)=>{
    if(req.method==='POST' && req.url==='/v1/images/generations/tasks') {
      postCount++;const chunks=[];for await(const chunk of req)chunks.push(chunk);
      body=JSON.parse(Buffer.concat(chunks).toString());res.writeHead(200,{'content-type':'application/json'}).end(JSON.stringify({id:'fixture-image',status:'submitted'}));
    } else if(req.method==='GET' && req.url==='/v1/images/generations/tasks/fixture-image') {
      res.writeHead(200,{'content-type':'application/json'}).end(JSON.stringify({id:'fixture-image',status:'succeeded',data:[{url:'https://example.com/fixture.png'}]}));
    } else res.writeHead(404).end();
  });
  server.listen(0,'127.0.0.1');await once(server,'listening');
  try {
    const port=(server.address() as {port:number}).port;
    const transport:LongXiaTransport={request:(path,init)=>fetch(`http://127.0.0.1:${port}/v1${path}`,{method:init.method,headers:{'content-type':'application/json'},...(init.body?{body:JSON.stringify(init.body)}:{})})};
    const images=['data:image/png;base64,aGVsbG8=','data:image/jpeg;base64,d29ybGQ='];
    const id=await submitReferenceImage({model:'qwen-image-3.0',prompt:'fixture',images,size:'1024x1024'},transport);
    assert.deepEqual(body.images,images);assert.equal(body.model,'qwen-image-3.0');assert.equal(body.n,1);
    assert.equal((await queryReferenceImage(id,transport)).state,'SUCCEEDED');
    assert.equal((await queryReferenceImage(id,transport)).actualCostCny,null);assert.equal(postCount,1);
  } finally {server.closeAllConnections();server.close();}
});

test('ambiguous image POST is not retried; invalid image inputs are blocked',async()=>{
  let calls=0;const transport:LongXiaTransport={request:async()=>{calls++;throw Error('offline')}};
  await assert.rejects(submitReferenceImage({model:'qwen-image-3.0',prompt:'x',images:['data:image/png;base64,aGVsbG8='],size:'1024x1024'},transport),SubmissionUnknownError);
  assert.equal(calls,1);
  await assert.rejects(submitReferenceImage({model:'qwen-image-3.0',prompt:'x',images:['https://example.com/untrusted.png'],size:'1024x1024'},transport));
  assert.equal(calls,1);
});

test('unsettled paid image requests cannot disappear from the order budget',()=>{
  const row={kind:'IMAGE_GENERATION',providerId:'longxiabot',state:'SUBMISSION_UNKNOWN',providerTaskId:null,modelId:'qwen-image-3.0',estimatedCost:1,actualCost:null,paramsJson:'{}'};
  const repo={getGenerationRequest:()=>({state:'APPROVED',paramsJson:'{"amountFen":10000}'}),listGenerationRequests:()=>[row]} as unknown as WorksRepo;
  assert.equal(commercialBudget(repo,'p').remainingCny,null);
  row.paramsJson=JSON.stringify({quote:{model:row.modelId,evidenceKind:'PROVIDER_CONFIRMED',maxFen:100}});
  assert.equal(commercialBudget(repo,'p').remainingCny,99);
  assert.equal(commercialBudget(repo,'p').spentCny,null);
});

test('order authorization, quote, idempotency and settlement apply to image generation',async()=>{
  const db=new WorksDb({dbPath:':memory:'});
  try {
    const now=db.now();db.raw.exec("INSERT INTO workspace(workspace_id,name,created_at) VALUES('ws','Test','2026'); INSERT INTO project(project_id,workspace_id,name,created_at,updated_at) VALUES('p','ws','Test','2026','2026')");
    const repo=new WorksRepo(db);saveCommercialBudget(repo,'p',{amountFen:10000,userId:'tester',cloudProductPhotosAuthorized:true,originalWithoutExactReferenceAuthorized:true},now);
    let posts=0;let sawImage=false;
    const deps:ImageDeps={db,transport:{request:async(path,init)=>{
      if(init.method==='POST'){posts++;sawImage=JSON.stringify(init.body).includes('data:image/png;base64,aGVsbG8=');return Response.json({id:'image-test',status:'submitted'});}
      assert.equal(path,'/images/generations/tasks/image-test');return Response.json({id:'image-test',status:'succeeded',data:[{url:'https://example.com/test.png'}]});
    }},quote:async()=>({model:'qwen-image-3.0',size:'1024x1024',maxFen:100,verifiedAt:new Date().toISOString(),source:'LOCAL_FIXTURE',evidenceKind:'PROVIDER_CONFIRMED'}),
    resolve:()=>({images:['data:image/png;base64,aGVsbG8='],digests:['a'.repeat(64)]})};
    const request={projectId:'p',skuId:'sku',shotId:'1',model:'qwen-image-3.0',prompt:'fixture',size:'1024x1024',referenceAssetIds:['original']};
    const first=await submitNativeReferenceImage(request,deps);assert.equal(first.taskId,'image-test');assert.equal(posts,1);assert.ok(sawImage);
    assert.equal((await submitNativeReferenceImage(request,deps)).reused,true);assert.equal(posts,1);
    const result=await pollNativeReferenceImage('p',first.requestId,deps);assert.equal(result.state,'NEEDS_REVIEW');assert.equal(result.actualCostCny,null);
    assert.equal(commercialBudget(repo,'p').remainingCny,99);
    await assert.rejects(submitNativeReferenceImage({...request,shotId:'2'},{...deps,quote:async()=>null}),/费用上界/);
    assert.equal(posts,1);
  } finally {db.close();}
});
