/** LOOP33 商业操作系统服务测试：真实临时 SQLite，数据全部标记 SYNTHETIC_TEST。 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { WorksDb, SCHEMA_VERSION } from '../apps/desktop/electron/works-db.ts';
import { WorksRepo } from '../apps/desktop/electron/works-repo.ts';
import { SecurityService, AuthorizationError, type Principal } from '../apps/desktop/electron/security.ts';
import { Loop33BusinessOs, ROLE_DEFINITIONS, ROLE_WORKFLOW_ORDER } from '../apps/desktop/electron/loop33-business-os.ts';
import { orchestrateQa, requiredChecks } from '../apps/desktop/electron/loop33-qa-orchestrator.ts';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const EVIDENCE_DIR = path.join(REPO_ROOT, 'reports/LOOP33-IMPERFECTION-BUSINESS-OS/evidence');
fs.mkdirSync(EVIDENCE_DIR, { recursive: true });

function dbPath(name: string): string {
  return path.join(EVIDENCE_DIR, `loop33-${name}.db`);
}
function freshDb(name: string): WorksDb {
  const p = dbPath(name);
  for (const suffix of ['', '-wal', '-shm']) {
    try { fs.rmSync(`${p}${suffix}`); } catch { /* absent */ }
  }
  const db = new WorksDb({ dbPath: p });
  new WorksRepo(db).ensureDefaultWorkspace();
  return db;
}
function setup(name: string) {
  const db = freshDb(name);
  const security = new SecurityService(db);
  const owner = security.bootstrapOwner();
  const os = new Loop33BusinessOs(db, security);
  const repo = new WorksRepo(db);
  const insertCustomer = (id: string, label: string): void => {
    db.raw.prepare(
      'INSERT INTO customer (customer_id, workspace_id, name, market, created_at) VALUES (?,?,?,?,?)',
    ).run(id, owner.workspaceId, label, 'US_TIKTOK_AGENCY_SYNTHETIC_TEST', db.now());
  };
  return { db, security, owner, os, repo, insertCustomer };
}

test('LOOP33 v8 迁移新增 5 表与治理列，可重复且 integrity ok', () => {
  const { db } = setup('migration');
  assert.equal(db.userVersion(), SCHEMA_VERSION);
  assert.equal(db.integrity().ok, true);
  const names = db.raw.prepare("SELECT name FROM sqlite_master WHERE type='table'").all() as { name: string }[];
  for (const t of ['conversation_message', 'role_task', 'qa_gate_result', 'project_binding_audit', 'outcome_insight']) {
    assert.ok(names.some((r) => r.name === t), `missing ${t}`);
  }
  const hc = db.raw.prepare("PRAGMA table_info('human_correction')").all() as { name: string }[];
  for (const c of ['knowledge_scope', 'version_no', 'status', 'actor_id', 'evidence_ref']) {
    assert.ok(hc.some((x) => x.name === c), `human_correction missing ${c}`);
  }
  const fm = db.raw.prepare("PRAGMA table_info('founder_media')").all() as { name: string }[];
  for (const c of ['media_kind_ext', 'analysis_json', 'source_ref']) {
    assert.ok(fm.some((x) => x.name === c), `founder_media missing ${c}`);
  }
  assert.deepEqual(db.migrate().applied, [], '二次迁移必须是空操作');
  assert.equal(db.userVersion(), SCHEMA_VERSION);
  db.close();
});

test('六岗位共用单一工作流顺序，真实写入 role_task 且输出含证据', () => {
  const { db, owner, os, insertCustomer, repo } = setup('workflow');
  insertCustomer('cus_a', 'SYNTHETIC_TEST 客户甲');
  const project = repo.createProject(owner.workspaceId, 'SYNTHETIC_TEST 项目', undefined, 'cus_a');
  const wf = os.runWorkflow(owner, {
    objective: '给这个商品制作 20 条 TikTok 视频', projectId: project.projectId,
    customerId: 'cus_a', skuId: null,
  });
  assert.equal(wf.steps.length, 6);
  assert.deepEqual(wf.steps.map((s) => s.roleId), ROLE_WORKFLOW_ORDER);
  assert.equal(wf.verdict, 'READY_FOR_HUMAN_REVIEW');
  assert.equal(ROLE_DEFINITIONS.length, 6);
  for (const def of ROLE_DEFINITIONS) {
    assert.ok(def.duty && def.input.length && def.output.length && def.qualityStandard && def.errorRecovery && def.outcomeReflow);
  }
  const rows = db.raw.prepare('SELECT * FROM role_task WHERE workspace_id = ?').all(owner.workspaceId) as { state: string; output_json: string }[];
  assert.equal(rows.length, 6);
  assert.ok(rows.every((r) => r.state === 'SUCCEEDED'));
  assert.ok(rows.every((r) => r.output_json.includes('NOT_MEASURED')), '不得虚构平台数据');
  assert.equal(os.listRoleTasks(owner, project.projectId).length, 6);
  db.close();
});

test('统一 QA 判定落库；会话 100 条上限并可在重启后恢复', () => {
  const { db, owner, os, repo } = setup('chat');
  const project = repo.createProject(owner.workspaceId, 'SYNTHETIC_TEST QA 项目');
  const gate = orchestrateQa({
    route: 'AI_IMAGE', runtimeAvailable: true, qaExecuted: true,
    checks: requiredChecks('AI_IMAGE').map((name) => ({ name, ok: true, evidence: 'SYNTHETIC_TEST', severity: 'INFO' as const })),
    meanAbsDiff: 0, candidate: 'REAL_TRACE', ruleCount: 1, lineageVerified: true, humanApproved: false,
  });
  assert.equal(gate.verdict, 'PASS');
  const gateId = os.recordQaGate(owner, gate, project.projectId, null);
  assert.match(gateId, /^qg_/);
  assert.equal(os.listQaGates(owner, project.projectId).length, 1, 'PASS 级 QA 结果真实落库可查');

  for (let i = 0; i < 120; i += 1) {
    os.appendMessage(owner, { sessionId: 'SYNTHETIC_TEST_SESSION', role: i % 2 ? 'assistant' : 'user', content: `msg-${i}` });
  }
  const loaded = os.loadMessages(owner, 'SYNTHETIC_TEST_SESSION', 100);
  assert.equal(loaded.length, 100);
  assert.equal(String(loaded[0]?.content), 'msg-20');
  assert.equal(String(loaded[99]?.content), 'msg-119');
  db.close();

  // 重启后从正式库恢复，不依赖内存 Map。
  const reopened = new WorksDb({ dbPath: dbPath('chat') });
  const security2 = new SecurityService(reopened);
  const owner2 = security2.bootstrapOwner() as Principal;
  const os2 = new Loop33BusinessOs(reopened, security2);
  assert.equal(os2.loadMessages(owner2, 'SYNTHETIC_TEST_SESSION', 100).length, 100);
  reopened.close();
});

test('Outcome 无真实数据时 LOW_SAMPLE 且 NOT_MEASURED，不自动改规则', () => {
  const { db, owner, os } = setup('outcome');
  const insight = os.computeOutcomeInsights(owner, null);
  assert.equal(insight.sampleSize, 0);
  assert.equal(insight.confidence, 'LOW_SAMPLE');
  assert.match(JSON.stringify(insight.metrics), /NOT_MEASURED/);
  assert.match(insight.rule, /不自动修改/);
  const rows = db.raw.prepare('SELECT * FROM outcome_insight').all() as { confidence: string; version_no: number }[];
  assert.equal(rows.length, 1);
  assert.equal(rows[0]?.version_no, 1);
  db.close();
});

test('客户 A/B 隔离：六类入口均不泄露未授权客户数据', () => {
  const { db, security, owner, os, insertCustomer, repo } = setup('isolation');
  insertCustomer('cus_a', 'SYNTHETIC_TEST 客户甲');
  insertCustomer('cus_b', 'SYNTHETIC_TEST 客户乙');
  const editor = security.createMember(owner, {
    displayName: 'SYNTHETIC_TEST 编辑', password: 'a-strong-password',
    role: 'EDITOR', workspaceId: owner.workspaceId,
  });
  const editorPrincipal: Principal = {
    userId: editor.userId, displayName: 'SYNTHETIC_TEST 编辑',
    workspaceId: owner.workspaceId, role: 'EDITOR',
  };
  const projectA = repo.createProject(owner.workspaceId, 'SYNTHETIC_TEST 甲项目', undefined, 'cus_a');
  const projectB = repo.createProject(owner.workspaceId, 'SYNTHETIC_TEST 乙项目', undefined, 'cus_b');
  assert.equal(projectA.customerId, 'cus_a');
  assert.equal(projectB.customerId, 'cus_b');

  // 未授权：EDITOR 看不到任何客户，也无法访问客户乙项目。
  assert.equal(os.overview(editorPrincipal, null).customerCount, 0);
  assert.throws(() => os.runWorkflow(editorPrincipal, {
    objective: 'SYNTHETIC_TEST', projectId: projectB.projectId, customerId: 'cus_b', skuId: null,
  }), AuthorizationError);

  // 显式授权客户甲后仍不能接触客户乙。
  db.raw.prepare(
    `INSERT INTO customer_acl (acl_id, workspace_id, customer_id, user_id, permission, granted_by, created_at)
     VALUES (?,?,?,?,?,?,?)`,
  ).run('acl_test_a', owner.workspaceId, 'cus_a', editor.userId, 'WRITE', 'SYNTHETIC_TEST', db.now());
  const ov = os.overview(editorPrincipal, null);
  assert.equal(ov.customerCount, 1);
  assert.equal(ov.projectCount, 1, '仅客户甲项目可见');
  assert.throws(() => os.runWorkflow(editorPrincipal, {
    objective: 'SYNTHETIC_TEST', projectId: projectB.projectId, customerId: 'cus_b', skuId: null,
  }), AuthorizationError, '客户乙项目仍拒绝');
  assert.throws(() => os.computeOutcomeInsights(editorPrincipal, 'cus_b'), AuthorizationError);

  // 归属审计记录操作人与时间。
  const auditId = os.recordBinding(owner, projectB.projectId, 'cus_b', 'BIND', 'SYNTHETIC_TEST 归属');
  assert.match(auditId, /^pba_/);
  assert.equal(os.listBindings(editorPrincipal).length, 0, '非 OWNER 不得读取归属审计');
  assert.equal(os.listBindings(owner).length, 1);
  db.close();
});
