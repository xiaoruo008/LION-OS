import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { WorksDb } from '../apps/desktop/electron/works-db.ts';
import { WorksRepo } from '../apps/desktop/electron/works-repo.ts';
import { assertExportReview, deliverReviewEvents, deriveReviewStatus, getReviewDetail, listReviews, recordDecision } from '../apps/desktop/electron/review-service.ts';
import type { ReviewDecision } from '../packages/core/src/loop28/contracts.ts';

const disk = () => join(mkdtempSync(join(tmpdir(),'lion-review-version-')), 'works.db');
const depsFor = (db:WorksDb) => ({db, checkMedia:() => true}); // metadata tests only
const rows = (db:WorksDb) => db.raw.prepare("SELECT * FROM human_decision WHERE stage='asset_review' ORDER BY rowid").all();
const issue = (db:WorksDb, kind:ReviewDecision['decision'], requestId:string):ReviewDecision => ({
  requestId, decision:kind, actorId:'test-reviewer', reviewId:'draft', assetId:'draft',
  reviewVersion:getReviewDetail(depsFor(db),'draft')!.reviewVersion!,
  reason:'frame', correction:kind==='REQUEST_REVISION'?'frame':null, createdAt:db.now(),
});

function sample(dbPath=':memory:') {
  let clock = 0;
  const db = new WorksDb({dbPath,now:()=>new Date(1700000000000 + clock++).toISOString()});
  const repo = new WorksRepo(db), deps = depsFor(db);
  const projectId=repo.createProject(repo.createWorkspace('TEST').workspaceId,'version').projectId;
  const common={projectId,width:1080,height:1920,durationMs:1000};
  for (const id of ['src','draft']) repo.insertAsset({...common,assetId:id,skuId:null,kind:'video',
    role:id==='src'?'AI_SHOT':'review_draft',digest:(id==='src'?'c':'a').repeat(64),
    bytes:10,relPath:id+'.mp4',createdAt:db.now()});
  repo.insertAssetLineage({childAssetId:'draft',parentAssetId:'src',lineageId:'edge',relation:'SOURCE'});
  function version(n:number, valid=true) {
    const digest=(n===1?'a':'b').repeat(64);
    const relPath='draft-'+n+'.mp4';
    db.raw.prepare("UPDATE asset SET digest=?,rel_path=? WHERE asset_id='draft'").run(digest,relPath);
    const {timelineId}=repo.saveTimeline({...common,fps:30,clips:[{clipId:'clip'+n,assetId:'src',
      trackKind:'video',startMs:0,durationMs:1000,inMs:0}]});
    const qaId='qa'+n;
    repo.saveQa({projectId,qaId,targetAssetId:'draft',preset:'HERMES_REVIEW_DRAFT',targetAbsPath:relPath,
      createdAt:db.now(),passed:valid,findings:[],technical:{skuId:null,approvedDigest:digest,timelineId,
        creativeFidelity:{gate:'CREATIVE_FIDELITY',status:'PASS'},
        productFidelity:{gate:'PRODUCT_FIDELITY',status:'IDENTITY_VERIFIED'}}});
    repo.recordExport({...common,timelineId,assetId:'draft',channel:'review_draft',codec:'h264',
      digest,relPath,qaId,cleanExport:false});
  }
  version(1);
  return {db,repo,deps,projectId,version};
}

if (!isMainThread) {
  const db=new WorksDb({dbPath:workerData.file});
  parentPort!.once('message',()=>{
    try { parentPort!.postMessage(recordDecision(workerData.input,depsFor(db))); }
    finally { db.close(); }
  });
  parentPort!.postMessage('ready');
} else {
  for (const kind of ['APPROVE','REQUEST_REVISION','REJECT'] as const) {
    test('V1 '+kind+' stays in history while corrected V2 is reviewed independently',()=>{
      const {db,deps,projectId,version}=sample(disk());
      const v1=issue(db,kind,'first');
      const first=recordDecision(v1,deps);
      assert.ok(first.ok,first.error);
      const original=rows(db)[0]!;
      version(2);
      const next=getReviewDetail(deps,'draft')!;
      assert.notEqual(next.reviewVersion,v1.reviewVersion);
      assert.equal(next.reviewStatus,'PENDING');
      assert.equal(next.fidelity!.humanStatus,'DRAFT');
      assert.equal(deriveReviewStatus(deps,'draft'),'PENDING');
      assert.equal(listReviews(deps,{projectId,status:'APPROVED'}).total,0);
      assert.throws(()=>assertExportReview(deps,projectId,'b'.repeat(64),'qa2','draft'),/COMMERCIAL/);
      assert.equal(recordDecision({...v1,requestId:'stale'},deps).ok,false);
      const current=issue(db,'APPROVE','second');
      const result=recordDecision(current,deps);
      assert.ok(result.ok,result.error);
      assert.doesNotThrow(()=>assertExportReview(deps,projectId,'b'.repeat(64),'qa2','draft'));
      assert.throws(()=>assertExportReview(deps,projectId,'a'.repeat(64),null),/COMMERCIAL/);
      assert.throws(()=>assertExportReview(deps,projectId,'a'.repeat(64),'qa1','draft'),/COMMERCIAL/);
      assert.throws(()=>assertExportReview(deps,projectId,'b'.repeat(64),'qa1','draft'),/COMMERCIAL/);
      assert.equal(db.raw.prepare('SELECT sum(human_approved) n FROM qa_result').get()!.n,0);
      assert.equal(db.raw.prepare('SELECT sum(clean_export) n FROM final_export').get()!.n,0);
      assert.deepEqual(rows(db)[0],original);
      const file=db.dbPath;
      db.close();
      const reopened=new WorksDb({dbPath:file});
      try {
        assert.equal(deriveReviewStatus(depsFor(reopened),'draft'),'APPROVED');
        assert.equal(recordDecision(v1,depsFor(reopened)).decisionId,first.decisionId);
        assert.equal(recordDecision(current,depsFor(reopened)).decisionId,result.decisionId);
        assert.deepEqual(rows(reopened).map(r=>r.version_id),[v1.reviewVersion,current.reviewVersion]);
        assert.deepEqual(rows(reopened)[0],original);
      } finally { reopened.close(); }
    });
  }

  test('newest export with failing or absent QA cannot use the older successful QA',()=>{
    const {db,deps,version}=sample();
    assert.ok(recordDecision(issue(db,'APPROVE','v1'),deps).ok);
    version(2,false);
    const v2=issue(db,'APPROVE','v2');
    assert.equal(recordDecision(v2,deps).ok,false);
    db.raw.exec("UPDATE final_export SET qa_id=NULL WHERE qa_id='qa2'");
    assert.equal(recordDecision(issue(db,'APPROVE','noqa'),deps).ok,false);
    assert.equal(deriveReviewStatus(deps,'draft'),'PENDING');
    assert.equal(rows(db).length,1);
    db.close();
  });

  test('conflicting payloads cannot reuse a committed request ID and distinct corrections survive',()=>{
    const {db,deps}=sample();
    const input={...issue(db,'REQUEST_REVISION','one'),atMs:120};
    let calls=0;
    const write=(q:ReviewDecision)=>recordDecision(q,{...deps,recordRevision(){calls++;}});
    const first=write(input);
    assert.ok(first.ok);
    assert.equal(write({...input,createdAt:db.now()}).state,'DUPLICATE');
    for(const change of [{atMs:121},{correction:'other'},{actorId:'other'},{reuseForSku:true},
      {reviewVersion:'different'},{decision:'REJECT' as const}]){
      assert.match(write({...input,...change}).error!,/不同内容/);
    }
    assert.ok(write({...input,requestId:'two',correction:'composition'}).ok);
    assert.equal(calls,2);
    assert.equal(rows(db).length,2);
    db.close();
  });

  test('a failed correction insert rolls back both writes and frees the request for retry',()=>{
    const {db,deps}=sample();
    const input=issue(db,'REQUEST_REVISION','atomic');
    db.raw.exec('CREATE TEMP TABLE effects (id TEXT PRIMARY KEY)');
    let fail=true;
    const save=()=>recordDecision(input,{...deps,recordRevision(_p,_a,id){
      const add=db.raw.prepare('INSERT INTO effects VALUES (?)');
      add.run(id); if (fail) add.run(id);
    }});
    assert.match(save().error!,/UNIQUE/);
    assert.equal(rows(db).length,0);
    assert.equal(db.raw.prepare('SELECT * FROM effects').all().length,0);
    fail=false;
    assert.ok(save().ok);
    assert.equal(save().state,'DUPLICATE');
    assert.equal(rows(db).length,1);
    assert.equal(db.raw.prepare('SELECT * FROM effects').all().length,1);
    db.close();
  });

  test('unversioned legacy history stays intact and cannot authorize the current draft',()=>{
    const {db,deps,projectId}=sample();
    const insert=db.raw.prepare("INSERT INTO human_decision(decision_id,project_id,stage,subject,decision,rationale,created_at) VALUES (?,?,'asset_review','draft','APPROVE',?,?)");
    for(const raw of ['{}','not JSON']) insert.run(raw,projectId,raw,db.now());
    const history=rows(db);
    assert.equal(deriveReviewStatus(deps,'draft'),'PENDING');
    assert.throws(()=>assertExportReview(deps,projectId,'a'.repeat(64),'qa1','draft'),/COMMERCIAL/);
    assert.ok(recordDecision(issue(db,'APPROVE','new'),deps).ok);
    assert.deepEqual(rows(db).slice(0,2),history);
    db.close();
  });

  test('replacing rejected bytes leaves the original digest blocked under a new ID',()=>{
    const {db,deps,projectId,version,repo}=sample();
    assert.ok(recordDecision(issue(db,'REJECT','reject'),deps).ok);
    version(2);
    repo.insertAsset({assetId:'copy',projectId,skuId:null,kind:'video',role:'AI_SHOT',digest:'a'.repeat(64),
      relPath:'copy.mp4',width:1080,height:1920,durationMs:1000,bytes:10,createdAt:db.now()});
    assert.equal(getReviewDetail(deps,'copy')!.identityBlocked,true);
    assert.equal(getReviewDetail(deps,'draft')!.identityBlocked,false);
    db.close();
  });

  test('only committed decisions reach task events, failed transport retries after reopening',()=>{
    const file=disk();
    const {db,deps,projectId}=sample(file);
    const q=issue(db,'REQUEST_REVISION','send');
    const events:string[]=[];
    const send=(id:string)=>{ events.push(id); return true; };
    assert.equal(recordDecision(q,{...deps,recordRevision(){throw Error('rollback');}}).ok,false);
    deliverReviewEvents(deps,projectId,send);
    const result=recordDecision(q,deps);
    assert.ok(result.ok);
    deliverReviewEvents(deps,'other-project',send);
    assert.deepEqual(events,[]);
    db.close(); // lost response, before first delivery
    const next=new WorksDb({dbPath:file}), reopened=depsFor(next);
    assert.equal(recordDecision(q,reopened).state,'DUPLICATE');
    deliverReviewEvents(reopened,projectId,()=>false);
    assert.throws(()=>deliverReviewEvents(reopened,projectId,()=>{throw Error('offline');}),/offline/);
    const observer=new WorksDb({dbPath:file});
    deliverReviewEvents(reopened,projectId,id=>{
      assert.equal(rows(observer)[0]!.decision_id,id);
      return send(id);
    });
    deliverReviewEvents(depsFor(observer),projectId,send);
    assert.deepEqual(events,[result.decisionId]);
    observer.close(); next.close();
  });

  for(const race of ['duplicate','rollover']) test('independent SQLite writers race: '+race,async()=>{
    const {db,deps,version}=sample(disk());
    const input=issue(db,'REQUEST_REVISION','racing');
    const workers=Array.from({length:2},()=>new Worker(new URL(import.meta.url),{workerData:{file:db.dbPath,input}}));
    try {
      await Promise.all(workers.map(w=>once(w,'message')));
      db.raw.exec('BEGIN IMMEDIATE');
      const results=workers.map(w=>once(w,'message'));
      for(const w of workers) w.postMessage('write');
      if(race==='rollover') version(2);
      await new Promise(resolve=>setTimeout(resolve,25));
      db.raw.exec('COMMIT');
      const replies=(await Promise.all(results)).map(([answer])=>answer);
      if(race==='duplicate'){
        assert.equal(replies.filter(q=>q.ok).length,2);
        assert.equal(replies.filter(q=>q.state==='DUPLICATE').length,1);
        assert.equal(replies[0].decisionId,replies[1].decisionId);
        assert.equal(rows(db).length,1);
      }else{
        for(const q of replies) assert.match(q.error,/版本已变化/);
        assert.equal(rows(db).length,0);
        assert.equal(deriveReviewStatus(deps,'draft'),'PENDING');
      }
    } finally {
      await Promise.all(workers.map(w=>w.terminate()));
      db.close();
    }
  });
}
