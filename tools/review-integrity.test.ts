import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createHash } from 'node:crypto';
import { assertExportReview, safeAssetPath, hashMedia, verifyReviewMedia, reviewMedia } from '../apps/desktop/electron/review-service.ts';
import { WorksDb } from '../apps/desktop/electron/works-db.ts';
import { WorksRepo } from '../apps/desktop/electron/works-repo.ts';
import { getReviewDetail, listReviews, recordDecision, reviewDigest, type ReviewDeps } from '../apps/desktop/electron/review-service.ts';

const hash='a'.repeat(64), source='b'.repeat(64), voice='c'.repeat(64);
function fixture(local=false) {
  const db=new WorksDb({dbPath:':memory:'});
  const repo=new WorksRepo(db);
  const projectId=repo.createProject(repo.createWorkspace('TEST').workspaceId,'FIXTURE').projectId;
  const now=db.now();
  const skuId='sku-test';
  repo.saveProductTruth({projectId,skuId,skuCode:'TEST',name:'TEST',category:'test',market:'US',language:'en',
    attributes:{},coreSellingPoints:[],forbiddenClaims:[],dimensionNote:null,materialNote:null,provenance:'TEST',verified:false});
  const video={width:1080,height:1920,durationMs:1000};
  for(const [assetId,kind,digest] of [['src','video',source],['audio','audio',voice],['cut','video','sha256-'+hash]] as const) {
    repo.insertAsset({assetId,kind,digest,relPath:assetId,projectId,createdAt:now,skuId,bytes:10,
      role:assetId==='cut'?'review_draft':local?'LOCAL_EDIT_SOURCE':kind==='video'?'AI_SHOT':'voiceover',...video});
  }
  const {timelineId}=repo.saveTimeline({projectId,...video,fps:30,
    clips:[{clipId:'c1',assetId:'src',trackKind:'video',startMs:0,durationMs:1000,inMs:0}]});
  for(const parentAssetId of ['src','audio']) repo.insertAssetLineage({lineageId:parentAssetId,childAssetId:'cut',
    parentAssetId,relation:parentAssetId==='src'?'SOURCE':'AUDIO_SOURCE'});
  const tracks=String(db.raw.prepare('SELECT tracks_json FROM timeline_version').get()?.tracks_json);
  const technical={approvedDigest:hash,skuId,fullDecode:true,sourceDigests:[source,voice],replay:local,timelineId,fps:30,
    tracksDigest:createHash('sha256').update(tracks).digest('hex'),technicalQuality:{gate:'TECHNICAL_QUALITY',status:'PASS'},
    creativeFidelity:{gate:'CREATIVE_FIDELITY',status:local?'NEEDS_HUMAN_REVIEW':'PASS'},
    productFidelity:{gate:'PRODUCT_FIDELITY',status:local?'NOT_EVALUATED':'IDENTITY_VERIFIED'}};
  repo.saveQa({projectId,qaId:'qa',targetAssetId:'cut',passed:true,technical,findings:[],createdAt:now,targetAbsPath:'cut',
    preset:local?'LOCAL_EDIT_REPLAY':'HERMES_REVIEW_DRAFT'});
  repo.recordExport({projectId,...video,timelineId,assetId:'cut',qaId:'qa',channel:'review_draft',codec:'h264',
    digest:hash,relPath:'cut',cleanExport:false});
  const deps:ReviewDeps={db,checkMedia:(_project,file,_bytes,digest)=>({cut:hash,src:source,audio:voice}[file]===digest)};
  const decision={reviewId:'cut',assetId:'cut',actorId:'TEST_FIXTURE',decision:'APPROVE' as const,reason:'test',correction:null,createdAt:now};
  return {db,deps,decision:{...decision,reviewVersion:getReviewDetail(deps,'cut')!.reviewVersion!},projectId};
}

test('digest formats accepted only for complete SHA256',()=>{
  assert.equal(reviewDigest('sha256-'+hash),hash);
  assert.equal(reviewDigest(hash),hash);
  assert.equal(reviewDigest('sha256-'),'' );
  assert.equal(reviewDigest('g'.repeat(64)),'');
});
test('approval requires the exact version displayed before a timeline change',()=>{
  const {db,deps,decision}=fixture();
  db.raw.exec("UPDATE timeline_version SET tracks_json=json_set(tracks_json,'$[0].clipId','new')");
  const next=getReviewDetail(deps,'cut')!;
  assert.equal(next.identityBlocked,false);
  assert.notEqual(next.reviewVersion,decision.reviewVersion);
  assert.equal(recordDecision(decision,deps).ok,false);
  assert.ok(recordDecision({...decision,reviewVersion:next.reviewVersion!},deps).ok);
  db.close();
});
test('valid synthetic evidence accepts once, preserves clean_export=0',()=>{
  const {db,deps,decision}=fixture();
  assert.equal(getReviewDetail(deps,'cut')?.identityBlocked,false);
  assert.ok(recordDecision(decision,deps).ok);
  assert.equal(recordDecision(decision,deps).ok,false);
  assert.equal((db.raw.prepare('select clean_export from final_export').get() as any).clean_export,0);
  db.close();
});
for (const [label,sql] of Object.entries({
  'unrelated QA':"UPDATE qa_result SET target_asset_id='src'",
  'project QA without independent receipt':"UPDATE qa_result SET target_asset_id=NULL",
  'wrong draft channel':"UPDATE final_export SET channel='shopify'",
  'wrong output path':"UPDATE final_export SET rel_path='other.mp4'",
  'draft role removed':"UPDATE asset SET role='AI_SHOT' WHERE asset_id='cut'",
  'draft kind changed':"UPDATE asset SET kind='image' WHERE asset_id='cut'",
  'QA shared by two drafts':"INSERT INTO final_export SELECT 'other',project_id,timeline_id,'src',channel,width,height,duration_ms,codec,digest,rel_path,qa_id,clean_export,created_at FROM final_export",
  'wrong QA timeline':"UPDATE qa_result SET score_json=json_set(score_json,'$.timelineId','earlier')",
  'wrong SKU':"UPDATE asset SET sku_id=NULL WHERE asset_id='src'",
  'negative timeline start':"UPDATE timeline_version SET tracks_json=json_set(tracks_json,'$[0].startMs',-1)",
  'missing source duration':"UPDATE asset SET duration_ms=NULL WHERE asset_id='src'",
  'wrong source relation':"UPDATE asset_lineage SET relation='VOICEOVER' WHERE parent_asset_id='src'",
  'rejected audio':"INSERT INTO human_decision(decision_id,project_id,stage,subject,decision,rationale,created_at) SELECT 'd',project_id,'asset_review','audio','REJECT','{}','2026-01-01' FROM project LIMIT 1",
  'missing QA':"UPDATE final_export SET qa_id=NULL",
  'failed QA':"UPDATE qa_result SET passed=0",
  'zero coverage':"UPDATE qa_result SET score_json=json_set(score_json,'$.creativeFidelity.motionAudit.confirmedCoveragePct',0)",
  'wrong digest':"UPDATE final_export SET digest='stale'",
  'missing timeline':"UPDATE final_export SET timeline_id=NULL",
  'malformed timeline':"UPDATE timeline_version SET tracks_json='{'",
  'missing clip':"UPDATE timeline_version SET tracks_json=json_set(tracks_json,'$[0].assetId','gone')",
  'unlinked clip':"DELETE FROM asset_lineage WHERE parent_asset_id='src'",
  'wrong project':"UPDATE timeline_version SET project_id=(SELECT project_id FROM project WHERE name='OTHER')",
  'reference footage':"UPDATE asset SET role='reference_video' WHERE asset_id='src'",
  'out of bounds':"UPDATE timeline_version SET tracks_json=json_set(tracks_json,'$[0].durationMs',1001)",
  'rejected source':"INSERT INTO human_decision(decision_id,project_id,stage,subject,decision,rationale,created_at) SELECT 'd',project_id,'asset_review','src','REJECT','{}','2026-01-01' FROM project LIMIT 1",
})) test(label+' blocks approval but permits revision',()=>{
  const {db,deps,decision}=fixture();
  if(label==='wrong project') {const repo=new WorksRepo(db);repo.createProject(repo.listWorkspaces()[0]!.workspaceId,'OTHER');}
  db.raw.exec(sql);
  assert.equal(listReviews(deps).items.find(i=>i.assetId==='cut')?.identityBlocked,true);
  assert.equal(recordDecision(decision,deps).ok,false);
  const reviewVersion=getReviewDetail(deps,'cut')!.reviewVersion!;
  if (reviewVersion !== decision.reviewVersion)
    assert.equal(recordDecision({...decision,decision:'REQUEST_REVISION'},deps).ok,false);
  assert.equal(recordDecision({...decision,reviewVersion,decision:'REQUEST_REVISION'},deps).ok,true);
  db.close();
});
test('local signoff requires two explicit checks and exact digest, remains separate from export',()=>{
  const {db,deps,decision}=fixture(true);
  const checks={digest:hash,productChecked:true,motionChecked:true};
  assert.equal(getReviewDetail(deps,'cut')?.localReviewDigest,hash);
  assert.equal(recordDecision(decision,deps).ok,false);
  for(const change of [{digest:source},{productChecked:false},{motionChecked:false}])
    assert.equal(recordDecision({...decision,localReview:{...checks,...change}},deps).ok,false);
  assert.equal(recordDecision({...decision,localReview:checks}, {...deps,checkMedia:(_p,_f,_b,_d,h)=>!h}).ok,false);
  assert.equal(recordDecision({...decision,localReview:checks},deps).ok,true);
  assert.deepEqual(JSON.parse(String(db.raw.prepare('SELECT rationale FROM human_decision').get()?.rationale)).localReview,checks);
  assert.equal(db.raw.prepare('SELECT human_approved FROM qa_result').get()?.human_approved,0);
  db.close();
});
test('lost soundtrack disqualifies local replay',()=>{
  const {db,deps}=fixture(true);
  db.raw.exec("DELETE FROM asset_lineage WHERE parent_asset_id='audio'");
  assert.equal(getReviewDetail(deps,'cut')?.identityBlocked,true);
  db.close();
});

test('reimporting rejected bytes with a different id does not restore eligibility',()=>{
  const {db,deps,decision,projectId}=fixture();
  new WorksRepo(db).insertAsset({projectId,assetId:'old',skuId:'sku-test',digest:'sha256-'+source,kind:'video',
    role:'AI_SHOT',bytes:10,relPath:'old',width:1080,height:1920,durationMs:1000,createdAt:db.now()});
  assert.ok(recordDecision({...decision,reviewId:'old',assetId:'old',reviewVersion:getReviewDetail(deps,'old')!.reviewVersion!,decision:'REJECT'},deps).ok);
  assert.equal(recordDecision(decision,deps).ok,false);
  db.close();
});
for (const sql of [
  "UPDATE qa_result SET score_json=json_set(score_json,'$.fullDecode',0,'$.creativeFidelity.status','PASS','$.productFidelity.status','PASS')",
  "UPDATE timeline_version SET tracks_json=json_set(tracks_json,'$[0].motion','ZOOM_IN')",
  "UPDATE qa_result SET preset='HERMES_REVIEW_DRAFT', score_json=json_set(score_json,'$.creativeFidelity.status','PASS','$.productFidelity.status','IDENTITY_VERIFIED')",
  "UPDATE qa_result SET score_json=json_set(score_json,'$.fps',24)",
  "DELETE FROM product_truth",
]) test('local evidence cannot degrade to generic approval: '+sql,()=>{
  const {db,deps,decision}=fixture(true);
  db.raw.exec(sql);
  assert.equal(recordDecision({...decision,localReview:{digest:hash,productChecked:true,motionChecked:true}},deps).ok,false);
  db.close();
});
test('local signoff cannot grant commercial use, even after profile removal or QA reuse',()=>{
  const {db,deps,decision,projectId}=fixture(true);
  assert.ok(recordDecision({...decision,localReview:{digest:hash,productChecked:true,motionChecked:true}},deps).ok);
  assert.throws(()=>assertExportReview(deps,projectId,hash,'qa','cut'),/COMMERCIAL/);
  db.raw.exec('DELETE FROM product_truth');
  assert.throws(()=>assertExportReview(deps,projectId,hash,null),/COMMERCIAL/);
  assert.throws(()=>assertExportReview(deps,projectId,source,'qa'),/COMMERCIAL/);
  db.close();
});
test('independent export gate accepts current approval, then detects changes to the same timeline',()=>{
  const {db,deps,decision,projectId}=fixture();
  const verify=()=>assertExportReview(deps,projectId,hash,'qa','cut');
  assert.throws(verify,/COMMERCIAL/);
  assert.ok(recordDecision(decision,deps).ok);
  assert.doesNotThrow(verify);
  db.raw.exec("UPDATE timeline_version SET tracks_json=json_set(tracks_json,'$[0].clipId','replaced')");
  assert.throws(verify,/COMMERCIAL/);
  db.close();
});
test('revision failure rolls back the decision and leaves the draft pending',()=>{
  const {db,deps,decision}=fixture();
  const result=recordDecision({...decision,decision:'REQUEST_REVISION'},{...deps,recordRevision(){throw Error('fixture');}});
  assert.equal(result.ok,false);
  assert.equal(getReviewDetail(deps,'cut')?.reviewStatus,'PENDING');
  db.close();
});
test('reject traversal, devices, ADS, absolute paths, junctions and hard links',()=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'lion-review-path-'));
  for(const folder of ['a','b']) fs.mkdirSync(path.join(root,folder));
  const file=path.join(root,'a','x.mp4');
  fs.writeFileSync(file,'test');
  assert.equal(safeAssetPath(root,'a','x.mp4'),fs.realpathSync.native(file));
  for (const rel of ['../a/x.mp4','..\\a\\x.mp4',file,'C:x.mp4','\\\\server\\share','x.mp4:foo','NUL','x.mp4.','x.mp4 '])
    assert.throws(()=>safeAssetPath(root,'a',rel));
  assert.throws(()=>safeAssetPath(root,'a/../a','x.mp4'));
  fs.symlinkSync(path.join(root,'a'),path.join(root,'b','link'),'junction');
  assert.throws(()=>safeAssetPath(root,'b','link/x.mp4'));
  fs.linkSync(file,path.join(root,'b','copy'));
  assert.throws(()=>safeAssetPath(root,'b','copy'));
});
test('asynchronous SHA yields and detects same-size tamper before and after preflight',async()=>{
  const {db,projectId,deps,decision}=fixture();
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'lion-review-media-'));
  fs.mkdirSync(path.join(root,projectId));
  const file=path.join(root,projectId,'cut');
  const data=Buffer.alloc(4*1024*1024,1);
  for (const name of ['cut','audio','src']) {
    data[0]=name.charCodeAt(0);
    fs.writeFileSync(path.join(root,projectId,name),data);
    const sha=createHash('sha256').update(data).digest('hex');
    db.raw.prepare('update asset set digest=?, bytes=? where asset_id=?').run(sha,data.length,name);
    if(name==='cut') {
      db.raw.prepare('update final_export set digest=?').run(sha);
      db.raw.prepare("update qa_result set score_json=json_set(score_json,'$.approvedDigest',?)").run(sha);
    }
  }
  let tick=false;
  setImmediate(()=>{tick=true;});
  const proof=await hashMedia(file);
  assert.ok(tick);
  assert.equal(reviewMedia(root)(projectId,'cut',data.length,proof.digest,true),false);
  const verified=await verifyReviewMedia(deps,root,'cut');
  assert.equal(getReviewDetail(verified,'cut',true)?.identityBlocked,false);
  fs.writeFileSync(file,data);
  assert.equal(proof.unchanged(),false);
  assert.equal(recordDecision(decision,verified).ok,false);
  await assert.rejects(verifyReviewMedia(deps,root,'cut'),/指纹/);
  db.close();
});
