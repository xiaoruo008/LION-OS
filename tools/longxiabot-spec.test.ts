import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {submitLongXiaVideo,queryLongXiaVideo,ProviderRejectedError,SubmissionUnknownError,type LongXiaTransport} from '../apps/desktop/electron/longxiabot-video.ts';

test('image-conditioned request reaches the video endpoint and succeeded status is recognized',async()=>{
  let seen:Record<string,unknown>|null=null;
  const server=createServer(async(req,res)=>{
    if(req.method==='POST' && req.url==='/v1/videos') {
      const chunks=[];for await(const chunk of req)chunks.push(chunk);
      seen=JSON.parse(Buffer.concat(chunks).toString('utf8'));
      res.writeHead(200,{'content-type':'application/json'}).end(JSON.stringify({id:'task-fixture'}));
    } else if(req.method==='GET' && req.url==='/v1/videos/task-fixture') {
      res.writeHead(200,{'content-type':'application/json'}).end(JSON.stringify({id:'task-fixture',status:'succeeded',metadata:{url:'https://example.com/video'}}));
    } else res.writeHead(404).end();
  });
  server.listen(0,'127.0.0.1');await once(server,'listening');
  try {
    const port=(server.address() as {port:number}).port;
    const transport:LongXiaTransport={request:(path,init)=>fetch(`http://127.0.0.1:${port}/v1${path}`,{method:init.method,headers:{'content-type':'application/json'},...(init.body?{body:JSON.stringify(init.body)}:{})})};
    const image='data:image/png;base64,aGVsbG8=';
    const id=await submitLongXiaVideo({model:'doubao-seedance-2.0',prompt:'fixture',image,duration:5,resolution:'720P',aspectRatio:'9:16'},transport);
    assert.equal(id,'task-fixture');assert.equal(seen?.mode,'image2video');assert.equal(seen?.image,image);
    assert.equal(seen?.model,'doubao-seedance-2.0');assert.equal(seen?.aspect_ratio,'9:16');
    assert.equal((await queryLongXiaVideo(id,transport)).status,'SUCCEEDED');
  } finally {server.closeAllConnections();server.close();}
});

test('rejection and ambiguous submissions remain distinct and are not retried',async()=>{
  for(const status of [401,402,403]) {
    let calls=0;const transport:LongXiaTransport={request:async()=>{calls++;return new Response('',{status})}};
    await assert.rejects(submitLongXiaVideo({model:'doubao-seedance-2.0',prompt:'x',image:'data:image/png;base64,aGVsbG8=',duration:5,resolution:'720P',aspectRatio:'9:16'},transport),ProviderRejectedError);
    assert.equal(calls,1);
  }
  for(const status of [429,500]) {
    let calls=0;const transport:LongXiaTransport={request:async()=>{calls++;return new Response('',{status})}};
    await assert.rejects(submitLongXiaVideo({model:'doubao-seedance-2.0',prompt:'x',image:'data:image/png;base64,aGVsbG8=',duration:5,resolution:'720P',aspectRatio:'9:16'},transport),SubmissionUnknownError);
    assert.equal(calls,1);
  }
});

import {productionDecision,type ProductionEvidence} from '../apps/desktop/electron/model-router-service.ts';

test('boarding sends two pinned images in temporal order only once',async()=>{
  const image='data:image/png;base64,AQ==',last='data:image/png;base64,Ag==';
  const input={model:'fixture',prompt:'walk',image,mode:'first_last_frame',duration:6,resolution:'720P',aspectRatio:'16:9'} as const;
  let count=0;
  const transport:LongXiaTransport={async request(path,init){
    count++;
    assert.equal(path,'/videos');
    assert.equal(init.method,'POST');
    const body=init.body as Record<string,unknown>;
    assert.equal(body.first_frame,image);
    assert.equal(body.last_frame,last);
    for(const key of ['image','images','mode'])assert(!Object.hasOwn(body,key));
    return Response.json({id:'mock-only'});
  }};
  for(const references of [[],[last,last],['https://example.test/private']])
    await assert.rejects(submitLongXiaVideo({...input,references},transport));
  assert.equal(count,0);
  assert.equal(await submitLongXiaVideo({...input,references:[last]},transport),'mock-only');
  assert.equal(count,1);
});

test('commercial mode blocks incomplete evidence without downgrading to preview',()=>{
  const proof:ProductionEvidence={mode:'commercial',operation:'boarding',offline:false,credential:true,models:['fixture'],model:'fixture',
    operationConfirmed:true,release:true,reviewed:true,historyBounded:true,maxFen:600,availableFen:600,balanceFen:600};
  assert.equal(productionDecision(proof).path,'PAID');
  for(const gap of [{offline:true},{credential:false},{operationConfirmed:false},{models:[]},{release:false},{reviewed:false},
    {balanceFen:599},{historyBounded:false},{maxFen:null},{availableFen:599}]){
    for(const mode of ['commercial','flagship'] as const)assert.equal(productionDecision({...proof,...gap,mode}).path,'BLOCKED');
  }
  assert.equal(productionDecision({...proof,mode:'preview'}).path,'LOCAL_PREVIEW');
});
