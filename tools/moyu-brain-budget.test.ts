import test from 'node:test';
import assert from 'node:assert/strict';
import {cloudReservationForReceipts} from '../apps/desktop/electron/moyu-brain.ts';
import {commercialBudget,saveCommercialBudget} from '../apps/desktop/electron/commercial-budget.ts';
import {WorksDb} from '../apps/desktop/electron/works-db.ts';
import {WorksRepo} from '../apps/desktop/electron/works-repo.ts';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';

test('complete usage keeps a conservative reservation without inventing a settlement',()=>{
  const atLimit=[{call:1,state:'SUBMISSION_UNKNOWN'},{call:1,state:'USAGE_RECORDED',usage:{prompt_tokens:1,completion_tokens:8192}}];
  assert.equal(cloudReservationForReceipts(atLimit,8.73,1.2,4.8),0.04);
  const receipts=[{call:1,state:'SUBMISSION_UNKNOWN'},{call:1,state:'USAGE_RECORDED',usage:{prompt_tokens:10000,completion_tokens:1000}}];
  assert.equal(cloudReservationForReceipts(receipts,8.73,1.2,4.8),0.02);
});
test('unknown, excessive or duplicated calls retain the original reservation',()=>{
  assert.equal(cloudReservationForReceipts([{call:1,state:'SUBMISSION_UNKNOWN'}],8.73,1.2,4.8),8.73);
  assert.equal(cloudReservationForReceipts([{call:1,state:'SUBMISSION_UNKNOWN'},{call:1,state:'USAGE_RECORDED',usage:{prompt_tokens:1,completion_tokens:8193}}],8.73,1.2,4.8),8.73);
  assert.equal(cloudReservationForReceipts([{call:1,state:'SUBMISSION_UNKNOWN'},{call:1,state:'SUBMISSION_UNKNOWN'}],8.73,1.2,4.8),8.73);
});
test('pending inference is reserved without reporting zero actual spend',()=>{
  const dir=mkdtempSync(path.join(tmpdir(),'lion-brain-budget-'));
  const db=new WorksDb({dbPath:path.join(dir,'works.db')}),repo=new WorksRepo(db),now=new Date().toISOString();
  try {
    db.raw.prepare('INSERT INTO workspace (workspace_id,name,created_at) VALUES (?,?,?)').run('w','test',now);
    db.raw.prepare('INSERT INTO project (project_id,workspace_id,name,status,created_at,updated_at) VALUES (?,?,?,?,?,?)').run('p','w','test','ACTIVE',now,now);
    saveCommercialBudget(repo,'p',{amountFen:10000,userId:'test',cloudProductPhotosAuthorized:true,originalWithoutExactReferenceAuthorized:true},now);
    repo.insertGenerationRequest({requestId:'r',projectId:'p',providerId:'moyu',modelId:'test',kind:'HERMES_CLOUD_INFERENCE',prompt:'',paramsJson:'{}',
      state:'SETTLEMENT_PENDING',error:null,estimatedCost:.04,actualCost:null,providerTaskId:null,createdAt:now,updatedAt:now});
    const unknown=commercialBudget(repo,'p');
    assert.equal(unknown.remainingCny,null);
    assert.equal(unknown.unbounded,true);
    assert.equal(unknown.reservedCny,.04);
    const row=repo.getGenerationRequest('r')!;
    repo.saveGenerationRequest({...row,paramsJson:JSON.stringify({priceSource:'https://www.moyu.cn/v1/pricing',inputCnyPerMillion:1.2,outputCnyPerMillion:4.8})});
    const budget=commercialBudget(repo,'p');
    assert.equal(budget.unbounded,false);
    assert.equal(budget.spentCny,null);assert.equal(budget.reservedCny,.04);assert.equal(budget.remainingCny,99.96);
    assert.throws(()=>saveCommercialBudget(repo,'p',{amountFen:10000,userId:'test',cloudProductPhotosAuthorized:true,originalWithoutExactReferenceAuthorized:true},now));
  } finally {db.close();rmSync(dir,{recursive:true,force:true});}
});
