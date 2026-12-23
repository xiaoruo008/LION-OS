/**
 * LOOP25.1 幂等闸的代码路径测试（零网络、零费用）。
 *
 * 用临时库跑真实的 WorksDb + WorksRepo，而不是靠阅读代码判断"应该能用"。
 * 运行：node --experimental-strip-types --test tools/idempotency-guard.test.ts
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { WorksDb } from '../apps/desktop/electron/works-db.ts';
import { WorksRepo } from '../apps/desktop/electron/works-repo.ts';

const PROJ = 'prj_test_idem';

function freshRepo() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lion-idem-'));
  const db = new WorksDb({ dbPath: path.join(dir, 'works.db') });
  const now = new Date().toISOString();
  // generation_request 有 project 外键：按真实约束补最小骨架
  db.raw.exec(`INSERT INTO workspace (workspace_id,name,created_at) VALUES ('ws_test','test','${now}')`);
  for (const p of [PROJ, 'prj_other']) {
    db.raw.exec(`INSERT INTO project (project_id,workspace_id,name,status,created_at,updated_at) VALUES ('${p}','ws_test','test','ACTIVE','${now}','${now}')`);
  }
  return { dir, db, repo: new WorksRepo(db) };
}

function row(over: Record<string, unknown> = {}) {
  const now = new Date().toISOString();
  return {
    requestId: 'gen_test_0001',
    projectId: PROJ,
    providerId: 'moyu',
    modelId: 'doubao-seedance-2-0-mini-260615',
    kind: 'VIDEO_SHOT_GENERATION',
    prompt: 'engine start',
    paramsJson: JSON.stringify({ intentKey: 'intent-aaa', shotId: 'pshot_1' }),
    estimatedCost: 10,
    actualCost: 0,
    providerTaskId: 'cgt-test-0001',
    state: 'SUBMITTED',
    error: null,
    createdAt: now,
    updatedAt: now,
    ...over,
  };
}

test('幂等闸：同一意图已有 Provider Task 时，能被原样查回来复用', () => {
  const { dir, db, repo } = freshRepo();
  try {
    repo.saveGenerationRequest(row() as never);
    const hit = repo.findReusableGenerationByIntent(PROJ, 'intent-aaa');
    assert.ok(hit, '同意图应命中');
    assert.equal(hit!.providerTaskId, 'cgt-test-0001');
    assert.equal(hit!.requestId, 'gen_test_0001');
  } finally {
    db.raw.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('幂等闸：不同意图不命中（否则会把用户想要的新镜头吞掉）', () => {
  const { dir, db, repo } = freshRepo();
  try {
    repo.saveGenerationRequest(row() as never);
    assert.equal(repo.findReusableGenerationByIntent(PROJ, 'intent-bbb'), null);
    assert.equal(repo.findReusableGenerationByIntent('prj_other', 'intent-aaa'), null, '别的项目不能互相复用');
  } finally {
    db.raw.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('幂等闸：没有 provider_task_id 的失败尝试不算有效任务（不能挡住重试）', () => {
  const { dir, db, repo } = freshRepo();
  try {
    // 403 并发拒绝：没有 task_id，属于"没提交成功"
    repo.saveGenerationRequest(row({ providerTaskId: null, state: 'RETRY_CONCURRENCY' }) as never);
    assert.equal(repo.findReusableGenerationByIntent(PROJ, 'intent-aaa'), null, '403 不能阻断下一次真实提交');
  } finally {
    db.raw.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('幂等闸：终态失败不阻断新提交', () => {
  const { dir, db, repo } = freshRepo();
  try {
    repo.saveGenerationRequest(row({ state: 'FAILED' }) as never);
    assert.equal(repo.findReusableGenerationByIntent(PROJ, 'intent-aaa'), null, 'FAILED 应允许重来');
    repo.saveGenerationRequest(row({ requestId: 'gen_test_0002', state: 'BLOCKED' }) as never);
    assert.equal(repo.findReusableGenerationByIntent(PROJ, 'intent-aaa'), null, 'BLOCKED 应允许重来');
  } finally {
    db.raw.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('幂等闸：params_json 坏掉时不能让整条链路抛错', () => {
  const { dir, db, repo } = freshRepo();
  try {
    repo.saveGenerationRequest(row({ paramsJson: '{not json' }) as never);
    assert.equal(repo.findReusableGenerationByIntent(PROJ, 'intent-aaa'), null, '坏数据只能当作不匹配');
  } finally {
    db.raw.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('幂等闸：forceNew 走的是新 requestId，两条并存互不覆盖', () => {
  const { dir, db, repo } = freshRepo();
  try {
    repo.saveGenerationRequest(row() as never);
    repo.saveGenerationRequest(
      row({ requestId: 'gen_test_0003', providerTaskId: 'cgt-test-0003', paramsJson: JSON.stringify({ intentKey: 'intent-aaa', forceNew: true }) }) as never,
    );
    const all = repo.listGenerationRequests(PROJ).filter((r) => r.providerTaskId);
    assert.equal(all.length, 2, '重生成版本必须是独立的两条记录，历史不被删除');
    const hit = repo.findReusableGenerationByIntent(PROJ, 'intent-aaa');
    assert.equal(hit!.providerTaskId, 'cgt-test-0003', '应复用最新那条');
  } finally {
    db.raw.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
