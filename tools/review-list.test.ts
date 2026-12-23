import test from 'node:test';
import assert from 'node:assert/strict';
import { WorksDb } from '../apps/desktop/electron/works-db.ts';
import { WorksRepo } from '../apps/desktop/electron/works-repo.ts';
import { getReviewDetail, listReviews } from '../apps/desktop/electron/review-service.ts';

function fixture() {
  const db = new WorksDb({dbPath:':memory:'});
  const repo = new WorksRepo(db);
  const workspace = repo.createWorkspace('list').workspaceId;
  const projectId = repo.createProject(workspace,'primary').projectId;
  const other = repo.createProject(workspace,'other').projectId;
  function asset(assetId:string, project = projectId) {
    repo.insertAsset({projectId:project,assetId,kind:'image',role:'AI_IMAGE',skuId:null,
      relPath:assetId+'.png',digest:'a'.repeat(64),width:32,height:32,durationMs:null,bytes:1,createdAt:db.now()});
  }
  function request(requestId:string,paramsJson:string,project = projectId,kind='VIDEO_SHOT_GENERATION') {
    const createdAt = '2026-12-01T00:00:00.000Z';
    repo.saveGenerationRequest({requestId,projectId:project,providerId:'local',modelId:'test',kind,
      prompt:'',paramsJson,estimatedCost:null,actualCost:2.5,providerTaskId:null,state:'SUCCEEDED',
      error:null,createdAt,updatedAt:createdAt});
  }
  return {db,projectId,other,asset,request};
}

test('bulk list agrees with single-asset reads across request formats and tied timestamps',()=>{
  const {db,projectId,other,asset,request} = fixture();
  try {
    for (const id of ['a','b','c','d']) asset(id);
    asset('foreign',other);
    request('01','{"outputAssetId":"a"}');
    request('02','{"result":{"assetId":"b"}}');
    request('03','{"assetId":"c"}');
    request('04','{"outputAssetId":"a","result":{"assetId":"b"}}');
    request('05','{"assetId":"d"}',projectId,'UNRELATED');
    request('06','{"outputAssetId":"a"}',other);
    request('07','not json');
    const {items} = listReviews({db},{projectId,deliveryOnly:true});
    assert.deepEqual(Object.fromEntries(items.map(x=>[x.assetId,x.generationId])),{a:'04',b:'02',c:'03',d:null});
    for (const item of items) assert.deepEqual(item,getReviewDetail({db},item.assetId));
    assert.equal(listReviews({db},{projectId,status:'APPROVED'}).total,0);
  } finally { db.close(); }
});

test('asset beyond the first 60 remains available even without a generation receipt',()=>{
  const {db,projectId,asset,request} = fixture();
  try {
    for (let i=0;i<81;i++) {
      const id='photo-'+i;
      asset(id);
      if (i) request('req-'+i, JSON.stringify({result:{assetId:id}}));
    }
    const page=listReviews({db},{projectId,deliveryOnly:true});
    assert.equal(page.total,81);
    assert.equal(page.items.find(x=>x.assetId==='photo-0')!.generationId,null);
    for (const item of page.items.slice(60)) assert.deepEqual(item,getReviewDetail({db},item.assetId));
  } finally { db.close(); }
});
