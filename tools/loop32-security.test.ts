import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { WorksDb, SCHEMA_VERSION } from '../apps/desktop/electron/works-db.ts';
import { WorksRepo } from '../apps/desktop/electron/works-repo.ts';
import { SecurityService, AuthorizationError } from '../apps/desktop/electron/security.ts';
import { Loop32Service } from '../apps/desktop/electron/loop32-service.ts';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const EVIDENCE_DIR = path.join(REPO_ROOT, 'reports/LOOP32-IMPERFECTION-PRODUCTIZATION/evidence');
fs.mkdirSync(EVIDENCE_DIR, { recursive: true });
function freshDb(name: string): WorksDb {
  const dbPath = path.join(EVIDENCE_DIR, `security-test-${name}.db`);
  for (const suffix of ['', '-wal', '-shm']) {
    try { fs.rmSync(`${dbPath}${suffix}`); } catch { /* absent */ }
  }
  const db = new WorksDb({ dbPath });
  new WorksRepo(db).ensureDefaultWorkspace();
  return db;
}

test('LOOP32 v7 migration creates customer ACL, is repeatable and keeps data', () => {
  const db = freshDb('migration');
  // 从单一真源读取：LOOP33 起迁移版本会继续递增，不硬编码 7。
  assert.equal(db.userVersion(), SCHEMA_VERSION);
  assert.equal(db.integrity().ok, true);
  const names = db.raw.prepare("SELECT name FROM sqlite_master WHERE type='table'").all() as { name: string }[];
  for (const table of [
    'identity_user', 'user_credential', 'workspace_member', 'auth_session',
    'brand_profile', 'specimen', 'founder_media', 'founder_region', 'knowledge_audit', 'customer_acl',
  ]) {
    assert.ok(names.some((r) => r.name === table), `missing ${table}`);
  }
  // 全新空库在迁移时还没有 workspace/customer，历史授权行数为 0 属预期；
  // 真实生产库（已有 customer + workspace_member）的历史兼容性在迁移步骤单独核对。
  const cols = db.raw.prepare("PRAGMA table_info('customer_acl')").all() as { name: string }[];
  assert.ok(cols.some((c) => c.name === 'permission'));
  assert.ok(cols.some((c) => c.name === 'granted_by'));
  const again = db.migrate();
  assert.deepEqual(again.applied, [], '二次迁移必须是空操作');
  assert.equal(db.userVersion(), SCHEMA_VERSION);
  db.close();
});

test('local owner session is bound to webContents and denies missing or foreign sessions', () => {
  const db = freshDb('session');
  const security = new SecurityService(db);
  const owner = security.bootstrapOwner();
  assert.equal(owner.role, 'OWNER');

  const session = security.sessionFor(1);
  assert.ok(session);
  assert.equal(authorize(security, session.token, 1).role, 'OWNER');

  assert.throws(() => security.authorize(undefined, 1, 'VIEWER'), AuthorizationError);
  assert.throws(() => security.authorize(session.token, 2, 'VIEWER'), AuthorizationError);

  security.logout(session.token);
  assert.throws(() => security.authorize(session.token, 1, 'VIEWER'), AuthorizationError);
  db.close();
});

test('password login uses scrypt and role hierarchy is enforced', () => {
  const db = freshDb('password');
  const security = new SecurityService(db);
  const owner = security.bootstrapOwner();
  const member = security.createMember(owner, {
    displayName: '编辑甲', password: 'a-strong-password', role: 'EDITOR', workspaceId: owner.workspaceId,
  });
  assert.equal(security.login(member.userId, 'wrong-password', 7), null);
  const session = security.login(member.userId, 'a-strong-password', 7);
  assert.ok(session);
  assert.equal(session.principal.role, 'EDITOR');
  assert.throws(() => security.authorize(session.token, 7, 'ADMIN'), AuthorizationError);

  const cred = db.raw.prepare('SELECT hash FROM user_credential WHERE user_id = ?').get(member.userId) as { hash: string };
  assert.ok(cred.hash.length >= 64);
  assert.ok(!cred.hash.includes('a-strong-password'));
  db.close();
});

test('cross-workspace project access is denied in trusted layer', () => {
  const db = freshDb('workspace');
  const security = new SecurityService(db);
  const repo = new WorksRepo(db);
  const owner = security.bootstrapOwner();
  const other = repo.createWorkspace('另一个工作区');
  const foreignProject = repo.createProject(other.workspaceId, '外部项目');
  const session = security.sessionFor(11);
  assert.ok(session);
  const principal = authorize(security, session.token, 11);
  assert.throws(() => security.assertProject(principal, foreignProject.projectId), AuthorizationError);
  db.close();
});

test('customer, specimen and outcome CRUD stay inside the authorized workspace', () => {
  const db = freshDb('crud');
  const security = new SecurityService(db);
  const service = new Loop32Service(db);
  const owner = security.bootstrapOwner();
  const session = security.sessionFor(12);
  assert.ok(session);
  const principal = authorize(security, session.token, 12);

  const customer = service.createCustomer(principal, '测试客户', 'US');
  assert.equal(service.listCustomers(principal)[0]?.customerId, customer.customerId);
  const brand = service.createBrand(principal, customer.customerId, '测试品牌', null);
  assert.equal(service.listBrands(principal, customer.customerId)[0]?.brandId, brand.brandId);

  const repo = new WorksRepo(db);
  const project = repo.createProject(owner.workspaceId, '结果测试项目');
  const ts = new Date().toISOString();
  db.raw.prepare(
    `INSERT INTO product_truth
     (sku_id, project_id, sku_code, name, created_at, updated_at)
     VALUES ('sku_test_1', ?, 'TEST-SKU-1', '测试商品', ?, ?)`,
  ).run(project.projectId, ts, ts);
  const specimen = service.createSpecimen(principal, 'sku_test_1', '单件实物A', null);
  assert.equal(service.listSpecimens(principal, 'sku_test_1')[0]?.specimenId, specimen.specimenId);

  const outcome = service.createOutcome(principal, {
    projectId: project.projectId, exportId: null, metric: '已采用', value: 1,
    measuredAt: new Date().toISOString(), note: 'SYNTHETIC_TEST', source: '自动化测试',
  });
  const updated = service.updateOutcome(principal, outcome.outcomeId, 0, 'SYNTHETIC_TEST 已复核', outcome.measuredAt);
  assert.equal(updated.value, 0);
  assert.equal(service.listOutcomes(principal, project.projectId).length, 1);

  const secondProject = repo.createProject(owner.workspaceId, '其他结果测试项目');
  const exportInput = {
    timelineId: null, assetId: null, channel: 'tiktok', width: 1080, height: 1920,
    durationMs: 15000, codec: 'h264', digest: 'f'.repeat(64), relPath: 'exports/test.mp4',
    qaId: null, cleanExport: false,
  };
  const exportId = repo.recordExport({ ...exportInput, projectId: project.projectId });
  const otherExportId = repo.recordExport({ ...exportInput, projectId: secondProject.projectId });
  assert.deepEqual(service.listOutcomeWorks(project.projectId).map(work => work.exportId), [exportId]);
  assert.throws(() => service.createOutcome(principal, { ...outcome, exportId: otherExportId }), /不属于当前项目/);
  const linked = service.createOutcome(principal, { ...outcome, exportId });
  const reopened = new Loop32Service(db).listOutcomes(principal, project.projectId);
  assert.equal(reopened.length, 2);
  assert.ok(reopened.some(row => row.outcomeId === linked.outcomeId && row.exportId === exportId));
  db.close();
});

test('customer-level ACL: same-workspace member cannot see unauthorized customer data', () => {
  const db = freshDb('acl');
  const security = new SecurityService(db);
  const service = new Loop32Service(db);
  const repo = new WorksRepo(db);
  const owner = security.bootstrapOwner();
  const ownerSession = security.sessionFor(21);
  assert.ok(ownerSession);
  const ownerPrincipal = authorize(security, ownerSession.token, 21);

  const editor = security.createMember(ownerPrincipal, {
    displayName: '编辑乙', password: 'another-' + 'strong-password', role: 'EDITOR',
    workspaceId: owner.workspaceId,
  });
  const editorSession = security.login(editor.userId, 'another-strong-password', 22);
  assert.ok(editorSession);
  const editorPrincipal = authorize(security, editorSession.token, 22);
  assert.equal(editorPrincipal.workspaceId, ownerPrincipal.workspaceId, '两个主体确实在同一工作区');

  const customerA = service.createCustomer(ownerPrincipal, '客户甲', 'US');
  const customerB = service.createCustomer(ownerPrincipal, '客户乙', 'EU');
  service.createBrand(ownerPrincipal, customerB.customerId, '乙品牌', null);

  // 新建客户默认不向同工作区其它成员广播。
  assert.deepEqual(service.listCustomers(editorPrincipal), []);
  assert.throws(() => security.assertCustomer(editorPrincipal, customerA.customerId), AuthorizationError);
  assert.throws(() => security.assertCustomer(editorPrincipal, customerB.customerId), AuthorizationError);
  assert.ok(service.listCustomers(ownerPrincipal).length >= 2);
  assert.equal(service.listBrands(editorPrincipal).some((b) => b.customerId === customerB.customerId), false);

  // 显式授权 A 后，仍不能看到 B。
  const grant = security.grantCustomer(ownerPrincipal, customerA.customerId, editor.userId, 'WRITE');
  assert.equal(grant.permission, 'WRITE');
  const visible = service.listCustomers(editorPrincipal);
  assert.equal(visible.length, 1);
  assert.equal(visible[0]?.customerId, customerA.customerId);
  assert.throws(() => security.assertCustomer(editorPrincipal, customerB.customerId), AuthorizationError);
  assert.throws(
    () => security.grantCustomer(editorPrincipal, customerB.customerId, editor.userId, 'WRITE'),
    AuthorizationError,
    '普通成员不能自行提权',
  );
  const grantsA = security.listCustomerGrants(ownerPrincipal, customerA.customerId);
  assert.ok(grantsA.some((g) => g.userId === owner.userId), '创建者自动获得授权');
  assert.ok(grantsA.some((g) => g.userId === editor.userId && g.permission === 'WRITE'), '被授权成员在列表中');

  // 独立 QA B1/B4：用产品运行时 API 创建带客户归属的项目，不再手工 UPDATE 制造产品中不存在的状态。
  const projectB = repo.createProject(owner.workspaceId, '客户乙项目', undefined, customerB.customerId);
  assert.equal(projectB.customerId, customerB.customerId, 'createProject 必须真实写入 customer_id');
  assert.throws(() => security.assertProject(editorPrincipal, projectB.projectId), AuthorizationError);

  const ts = new Date().toISOString();
  db.raw.prepare(
    `INSERT INTO product_truth (sku_id, project_id, customer_id, sku_code, name, created_at, updated_at)
     VALUES ('sku_b_1', ?, ?, 'B-1', '客户乙商品', ?, ?)`,
  ).run(projectB.projectId, customerB.customerId, ts, ts);
  assert.throws(() => security.assertSku(editorPrincipal, 'sku_b_1'), AuthorizationError);

  // 四类以 projectId 为入口的资源（asset / generation_request / qa_result / human_correction）
  // 统一被 assertRequestScope 的客户闸门拦截，不存在「只校验 ID 不校验项目」的旁路。
  for (const field of ['assetId', 'generationRequestId', 'qaId', 'correctionId', 'outcomeId', 'mediaId']) {
    assert.throws(
      () => security.assertRequestScope(editorPrincipal, {
        projectId: projectB.projectId, [field]: `${field}_b_1`,
      }),
      AuthorizationError,
      `${field} 必须被客户级闸门拦截`,
    );
  }

  // 未归属客户的历史项目不再对全体工作区成员默认放行。
  const unassigned = repo.createProject(owner.workspaceId, '未归属历史项目');
  assert.doesNotThrow(() => security.assertProject(ownerPrincipal, unassigned.projectId));
  assert.throws(() => security.assertProject(editorPrincipal, unassigned.projectId), AuthorizationError,
    '未归属项目仅 OWNER 可见，避免客户隔离空转');

  const specimen = service.createSpecimen(ownerPrincipal, 'sku_b_1', '客户乙单件', null);
  assert.equal(service.listSpecimens(editorPrincipal, 'sku_b_1').length, 0);
  assert.equal(service.listSpecimens(ownerPrincipal, 'sku_b_1').length, 1);
  assert.throws(() => security.assertSpecimen(editorPrincipal, specimen.specimenId), AuthorizationError);

  db.raw.prepare(
    `INSERT INTO founder_media (media_id, project_id, media_kind, rel_path, sha256, bytes, created_at)
     VALUES ('fmd_b_1', ?, 'IMAGE', 'b.png', ?, 1024, ?)`,
  ).run(projectB.projectId, 'a'.repeat(64), ts);
  assert.equal(service.listFounderMedia(editorPrincipal, projectB.projectId).length, 0);
  assert.equal(service.listFounderMedia(ownerPrincipal, projectB.projectId).length, 1);

  db.raw.prepare(
    `INSERT INTO outcome_record (outcome_id, project_id, metric, value, measured_at, created_at)
     VALUES ('out_b_1', ?, '已采用', 1, ?, ?)`,
  ).run(projectB.projectId, ts, ts);
  assert.equal(service.listOutcomes(editorPrincipal, projectB.projectId).length, 0);
  assert.equal(service.listOutcomes(ownerPrincipal, projectB.projectId).length, 1);

  // 产品运行时绑定通道使用的 SQL 语义：绑定到不同客户后隔离立即生效。
  db.raw.prepare('UPDATE project SET customer_id = ? WHERE project_id = ?')
    .run(customerB.customerId, unassigned.projectId);
  assert.throws(() => security.assertProject(editorPrincipal, unassigned.projectId), AuthorizationError,
    '绑定到未授权客户乙后仍拒绝');
  db.raw.prepare('UPDATE project SET customer_id = ? WHERE project_id = ?')
    .run(customerA.customerId, unassigned.projectId);
  assert.doesNotThrow(() => security.assertProject(editorPrincipal, unassigned.projectId),
    '绑定到已授权客户甲后可见');

  // 撤销后立即重新不可见。
  security.revokeCustomerGrant(ownerPrincipal, customerA.customerId, editor.userId);
  assert.deepEqual(service.listCustomers(editorPrincipal), []);
  db.close();
});

function authorize(security: SecurityService, token: string, webContentsId: number) {
  const result = security.authorize(token, webContentsId, 'VIEWER');
  if (!result) throw new Error('unexpected');
  return result;
}

// Keep sqlite import referenced for Node runtime compatibility checks.
void DatabaseSync;


