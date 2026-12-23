/**
 * PHASE2 数据模型测试：真实临时 SQLite + v11 迁移 + 客户隔离断言。
 * 不触碰生产库、不写密钥、不用 mock 冒充。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { WorksDb, SCHEMA_VERSION } from '../apps/desktop/electron/works-db.ts';
import { ContentFactoryRepo, type Scope } from '../apps/desktop/electron/content-factory-repo.ts';

function fresh(): { db: WorksDb; repo: ContentFactoryRepo; cleanup: () => void } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cf-model-'));
  const dbPath = path.join(dir, 'works.db');
  const db = new WorksDb({ dbPath });
  const repo = new ContentFactoryRepo(db);
  db.raw.prepare(`INSERT INTO workspace (workspace_id,name,created_at) VALUES (?,?,?)`)
    .run('ws_a', 'Workspace A', new Date().toISOString());
  db.raw.prepare(`INSERT INTO customer (customer_id,workspace_id,name,market,created_at) VALUES (?,?,?,?,?)`)
    .run('cus_a', 'ws_a', 'Customer A', 'US', new Date().toISOString());
  db.raw.prepare(`INSERT INTO customer (customer_id,workspace_id,name,market,created_at) VALUES (?,?,?,?,?)`)
    .run('cus_b', 'ws_a', 'Customer B', 'NG', new Date().toISOString());
  const ts = new Date().toISOString();
  db.raw.prepare(`INSERT INTO project (project_id,workspace_id,customer_id,name,objective,status,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?)`)
    .run('prj_a', 'ws_a', 'cus_a', 'Project A', 'test', 'ACTIVE', ts, ts);
  return {
    db, repo,
    cleanup: () => {
      try { db.raw.close(); } catch { /* noop */ }
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}

const scopeA: Scope = { workspaceId: 'ws_a', customerId: 'cus_a' };
const scopeB: Scope = { workspaceId: 'ws_a', customerId: 'cus_b' };

test('v11 迁移包含通用内容工厂全部新实体', () => {
  const { db, cleanup } = fresh();
  try {
    assert.equal(db.userVersion(), SCHEMA_VERSION);
    assert.ok(SCHEMA_VERSION >= 11);
    const tables = (db.raw.prepare(`SELECT name FROM sqlite_master WHERE type='table'`).all() as { name: string }[])
      .map((r) => r.name);
    for (const t of [
      'tenant_profile', 'audience', 'campaign', 'storyboard', 'replication_plan',
      'approved_content', 'performance_snapshot', 'reusable_learning',
    ]) {
      assert.ok(tables.includes(t), `缺少表 ${t}`);
    }
  } finally { cleanup(); }
});

test('客户私有实体写入强制 scope，且跨客户隔离', () => {
  const { repo, cleanup } = fresh();
  try {
    repo.createAudience(scopeA, { name: 'A 受众' });
    repo.createCampaign(scopeA, { name: 'A 活动', market: 'US' });
    repo.createStoryboard(scopeA, { projectId: 'prj_a', beatsJson: '[{"t":0}]' });
    repo.createReplicationPlan(scopeA, { projectId: 'prj_a', keepJson: '[{"shot":1}]' });
    const approved = repo.approve(scopeA, { projectId: 'prj_a', decidedBy: 'tester', decisionNote: '真实审核' });
    repo.recordSnapshot(scopeA, { approvedId: approved, metric: 'views', value: 1234, measuredAt: '2026-11-28T00:00:00Z' });
    repo.addLearning(scopeA, { scope: 'PRIVATE', kind: 'hook', payloadJson: '{"text":"A only"}' });

    assert.equal(repo.listAudiences(scopeA).length, 1);
    assert.equal(repo.listAudiences(scopeB).length, 0);
    assert.equal(repo.listCampaigns(scopeB).length, 0);
    assert.equal(repo.listStoryboards(scopeB).length, 0);
    assert.equal(repo.listReplicationPlans(scopeB).length, 0);
    assert.equal(repo.listApproved(scopeB).length, 0);
    assert.equal(repo.listSnapshots(scopeB).length, 0);

    const isolation = repo.assertIsolation(scopeA, scopeB);
    assert.equal(isolation.ok, true, isolation.violations.join('; '));
  } finally { cleanup(); }
});

test('GENERAL 学习可同 workspace 复用，PRIVATE 不可跨客户', () => {
  const { repo, cleanup } = fresh();
  try {
    repo.addLearning(scopeA, { scope: 'GENERAL', kind: 'structure', payloadJson: '{"beats":3}' });
    repo.addLearning(scopeA, { scope: 'PRIVATE', kind: 'brand', payloadJson: '{"secret":"A"}' });
    const visibleToB = repo.listLearnings('ws_a', 'cus_b');
    assert.equal(visibleToB.length, 1, '客户 B 只能看到 GENERAL 学习');
    assert.equal((visibleToB[0] as { scope: string }).scope, 'GENERAL');
  } finally { cleanup(); }
});

test('拒绝跨 workspace 挂载与不存在 customer', () => {
  const { repo, cleanup } = fresh();
  try {
    assert.throws(() => repo.createAudience({ workspaceId: 'ws_missing', customerId: 'cus_a' }, { name: 'x' }));
    assert.throws(() => repo.createAudience({ workspaceId: 'ws_a', customerId: 'cus_missing' }, { name: 'x' }));
  } finally { cleanup(); }
});
