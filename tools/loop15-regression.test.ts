import {test} from 'node:test';
import assert from 'node:assert/strict';
import {commercialBudget} from '../apps/desktop/electron/commercial-budget.ts';
import {recoverLongXiaVideo} from '../apps/desktop/electron/longxiabot-video.ts';
import {assertDirectorDelivery} from '../apps/desktop/electron/commercial-blueprint.ts';
import {pollNativeVideo} from '../apps/desktop/electron/longxiabot-production.ts';
import {WorksDb} from '../apps/desktop/electron/works-db.ts';
import {WorksRepo} from '../apps/desktop/electron/works-repo.ts';
import {listReviews} from '../apps/desktop/electron/review-service.ts';
import {auditCommercialMotion} from '../apps/desktop/electron/commercial-verifier.ts';

test('unknown risk blocks payment, verified reservations are subtracted exactly in fen',()=>{
 const row={kind:'VIDEO_SHOT_GENERATION',state:'SETTLEMENT_PENDING',providerTaskId:'pending',estimatedCost:20,actualCost:null,modelId:'x',paramsJson:'{}'};
 const repo={getGenerationRequest:()=>({state:'APPROVED',paramsJson:'{"amountFen":10000}'}),listGenerationRequests:()=>[row]} as unknown as WorksRepo;
 assert.equal(commercialBudget(repo,'p').remainingCny,null);
 row.paramsJson=JSON.stringify({quote:{model:'x',evidenceKind:'PROVIDER_CONFIRMED',maxFen:2000}});
 assert.equal(commercialBudget(repo,'p').remainingCny,80);
 assert.equal(commercialBudget(repo,'p').spentCny,null);
});
test('stale signed URL refresh is GET only and retains upstream ID',async()=>{
 let refresh=0;
 const result=await recoverLongXiaVideo({taskId:'paid',status:'SUCCEEDED',actualCostCny:null,resultUrl:'https://example.org/old',progress:100},'unused',
 {request:async(url,opts)=>{assert.equal(opts.method,'GET');if(url.endsWith('/content'))return new Response('',{status:404});
 assert.equal(url,'/videos/paid');refresh++;return Response.json({id:'paid',status:'completed',metadata:{url:'https://example.org/new'}})}},
 async(url)=>{if(url.endsWith('/old'))throw Error('HTTP 403');assert.ok(url.endsWith('/new'));return {bytes:10,sha256:'fixture'}});
 assert.equal(refresh,1);assert.equal(result.bytes,10)
});
test('template cannot replace shot direction',()=>{
 assert.throws(()=>assertDirectorDelivery({referenceShotId:'r',directorPrompt:'track',referenceImageId:'x',productAction:'rotate',startState:'up',endState:'down',purpose:'open'} as never,'UGC footage','x'),/导演字段丢失/)
});
test('injected transport blocked before touching non-isolated data',async()=>{
 await assert.rejects(pollNativeVideo('p','x',{db:{dbPath:import.meta.filename},transport:{}} as never),/隔离/)
});
const evidence=process.env.LION_MOTION_EVIDENCE;
test('real negative sample is rejected on motion, not filename', {skip:!evidence}, async()=>{
 const bounds=[0,3500,8708,12625,16125,19542,22333];
 const result=await auditCommercialMotion(evidence!,bounds.slice(1).map((end,i)=>({id:String(i),action:'required action',startMs:bounds[i]!,durationMs:end-bounds[i]!})));
 assert.equal(result.status,'FAIL');assert.deepEqual(result.missing,['0','1','3']);
});
test('delivery-only Works lists final exports and links latest rejection',()=>{
 const db=new WorksDb({dbPath:':memory:'});
 try{
 const repo=new WorksRepo(db),now=db.now();
 db.raw.exec("INSERT INTO workspace(workspace_id,name,created_at) VALUES('ws','A','2026'); INSERT INTO project(project_id,workspace_id,name,created_at,updated_at) VALUES('p','ws','A','2026','2026')");
 repo.insertAsset({assetId:'a',projectId:'p',skuId:null,kind:'video',role:'FINAL_DELIVERY',digest:'abc',relPath:'a.mp4',bytes:1,width:1,height:1,durationMs:1,createdAt:now} as never);
 repo.recordExport({assetId:'a',projectId:'p',channel:'test',digest:'abc',relPath:'a.mp4',timelineId:null,width:1,height:1,durationMs:1,codec:'h264',qaId:null,cleanExport:false});
 const pending=listReviews({db},{deliveryOnly:true,projectId:'p'}).items[0];
 assert.ok(pending?.reviewVersion, '测试拒绝必须绑定当前版本');
 db.raw.prepare("INSERT INTO human_decision(decision_id,project_id,stage,subject,decision,rationale,created_at) VALUES(?,?,?,?,?,?,?)")
   .run('d','p','asset_review','a','REJECT',JSON.stringify({reviewVersion:pending.reviewVersion}),'2026');
 const entry=listReviews({db},{deliveryOnly:true,projectId:'p'}).items[0];
 assert.equal(entry?.reviewStatus,'REJECTED');assert.equal(entry?.identityBlocked,true);
 }finally{db.close()}
});
