/** PHASE6 帧级反馈单测：真实 SQLite v12 + 租户隔离，不 mock 业务数据。 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import { WorksDb } from '../apps/desktop/electron/works-db.ts';
import {
  recordFrameFeedback, listFrameFeedback, type FrameFeedbackInput,
} from '../apps/desktop/electron/frame-feedback-service.ts';

function freshDb(): { db: WorksDb; close: () => void } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lion-feedback-'));
  const dbPath = path.join(dir, 'works.db');
  const db = new WorksDb({ dbPath });
  // 建立最小 project/workspace/customer 上下文供外键
  db.raw.exec(`
    INSERT OR IGNORE INTO workspace(workspace_id,name,created_at) VALUES('ws_t','test',datetime('now'));
    INSERT OR IGNORE INTO customer(customer_id,workspace_id,name,created_at) VALUES('cus_t','ws_t','tenant',datetime('now'));
    INSERT OR IGNORE INTO project(project_id,workspace_id,customer_id,name,objective,status,created_at,updated_at)
      VALUES('prj_t','ws_t','cus_t','P','test','ACTIVE',datetime('now'),datetime('now'));
  `);
  return { db, close: () => { db.close(); try { fs.rmSync(dir, { recursive: true, force: true }); } catch {} } };
}

const input = (over: Partial<FrameFeedbackInput> = {}): FrameFeedbackInput => ({
  tenantId: 'cus_t', projectId: 'prj_t', stage: 'REVIEW', subject: 'shot 3',
  decision: 'REVISE', rationale: '圈选处产品颜色与事实不符', actorId: 'human_1',
  videoId: 'vid_1', versionId: 'v2', startFrame: 30, endFrame: 45, fps: 30,
  annotations: [{ kind: 'RECT', x: 0.2, y: 0.3, w: 0.4, h: 0.25, color: '#f00' }],
  issueType: 'PRODUCT_COLOR_DEVIATION', desiredChange: '改成实拍色', beforeAsset: 'a1', afterAsset: 'a2',
  accepted: false, outcome: null, ...over,
});

test('v12 迁移应用后 human_decision 具备帧级反馈列', () => {
  const { db, close } = freshDb();
  try {
    assert.ok(db.userVersion() >= 12, `schema 版本应 >=12（当前 ${db.userVersion()}）`);
    const cols = db.raw.prepare("PRAGMA table_info('human_decision')").all() as { name: string }[];
    const names = new Set(cols.map((c) => c.name));
    for (const c of ['tenant_id', 'video_id', 'version_id', 'start_frame', 'end_frame', 'fps',
      'annotation_geometry', 'issue_type', 'desired_change', 'before_asset', 'after_asset', 'accepted', 'outcome']) {
      assert.ok(names.has(c), `缺列 ${c}`);
    }
  } finally { close(); }
});

test('真实写入圈画反馈并读回（几何/帧/版本不丢失）', () => {
  const { db, close } = freshDb();
  try {
    const r = recordFrameFeedback(db.raw, input(), () => '2026-11-28T00:00:00Z');
    assert.equal(r.ok, true);
    assert.ok(r.decisionId.startsWith('fb_'));
    const list = listFrameFeedback(db.raw, { tenantId: 'cus_t', projectId: 'prj_t' });
    assert.equal(list.length, 1);
    const row = list[0]!;
    assert.equal(row.startFrame, 30);
    assert.equal(row.endFrame, 45);
    assert.equal(row.fps, 30);
    assert.equal(row.annotations[0]?.kind, 'RECT');
    assert.equal(row.annotations[0]?.w, 0.4);
    assert.equal(row.versionId, 'v2');
    assert.equal(row.decision, 'REVISE');
  } finally { close(); }
});

test('租户与项目隔离：不同 tenant/project 查不到', () => {
  const { db, close } = freshDb();
  try {
    recordFrameFeedback(db.raw, input(), () => '2026-11-28T00:00:00Z');
    assert.equal(listFrameFeedback(db.raw, { tenantId: 'cus_t', projectId: 'prj_t' }).length, 1);
    assert.equal(listFrameFeedback(db.raw, { tenantId: 'cus_other', projectId: 'prj_t' }).length, 0);
    assert.equal(listFrameFeedback(db.raw, { tenantId: 'cus_t', projectId: 'prj_other' }).length, 0);
  } finally { close(); }
});

test('videoId 过滤只返回该视频反馈', () => {
  const { db, close } = freshDb();
  try {
    recordFrameFeedback(db.raw, input({ videoId: 'v1' }), () => '2026-11-28T00:00:00Z');
    recordFrameFeedback(db.raw, input({ videoId: 'v2' }), () => '2026-11-28T00:01:00Z');
    assert.equal(listFrameFeedback(db.raw, { tenantId: 'cus_t', projectId: 'prj_t', videoId: 'v1' }).length, 1);
    assert.equal(listFrameFeedback(db.raw, { tenantId: 'cus_t', projectId: 'prj_t' }).length, 2);
  } finally { close(); }
});

test('非法输入被拒绝，不写库', () => {
  const { db, close } = freshDb();
  try {
    assert.equal(recordFrameFeedback(db.raw, input({ actorId: '' })).ok, false); // 无人类 actor
    assert.equal(recordFrameFeedback(db.raw, input({ fps: 0 })).ok, false);
    assert.equal(recordFrameFeedback(db.raw, input({ endFrame: 10, startFrame: 30 })).ok, false);
    assert.equal(recordFrameFeedback(db.raw, input({ annotations: [{ kind: 'INVALID' as never, x: 0, y: 0 }] })).ok, false);
    assert.equal(listFrameFeedback(db.raw, { tenantId: 'cus_t', projectId: 'prj_t' }).length, 0);
  } finally { close(); }
});

test('正向反馈与最终采用状态可记录', () => {
  const { db, close } = freshDb();
  try {
    recordFrameFeedback(db.raw, input({
      decision: 'ACCEPT', issueType: 'GOOD_HOOK', accepted: true,
      rationale: '开场 3 秒钩子客户认可', annotations: [],
    }), () => '2026-11-28T00:00:00Z');
    const row = listFrameFeedback(db.raw, { tenantId: 'cus_t', projectId: 'prj_t' })[0]!;
    assert.equal(row.accepted, true);
    assert.equal(row.decision, 'ACCEPT');
  } finally { close(); }
});
