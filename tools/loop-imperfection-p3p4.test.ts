/** LOOP-IMPERFECTION-01 · P3/P4 规则引擎真实测试 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  assessCompleteness, collectEvidence, normalizeRole, humanSummary,
  GOAL_REQUIREMENTS, type EvidenceSource, type TruthFacts,
} from '../apps/desktop/src/product-completeness.ts';
import {
  planListing, deliveryPath, DELIVERY_FOLDERS, type SlotId,
} from '../apps/desktop/src/amazon-planning.ts';

const TRUTH: TruthFacts = {
  category: '家居用品', dimensionNote: null, materialNote: null,
  verified: false, attributes: {},
};
const VERIFIED_TRUTH: TruthFacts = {
  category: '家居用品', dimensionNote: '高 12cm', materialNote: '陶瓷',
  verified: true, attributes: { capacity: '350ml' },
};
const asAssets = (...roles: string[]): EvidenceSource[] =>
  roles.map((role) => ({ role, kind: role === '视频' ? 'video' : 'image' }));

test('P3: 角色别名归一化覆盖中文与英文', () => {
  assert.equal(normalizeRole('正面'), 'front');
  assert.equal(normalizeRole('MAIN'), 'front');
  assert.equal(normalizeRole('背面展示'), 'back');
  assert.equal(normalizeRole('细节特写'), 'detail');
  assert.equal(normalizeRole(null), null);
  assert.equal(normalizeRole('未知来源'), null);
});

test('P3: AI 推断与未确认档案不能升级为证据', () => {
  const found = collectEvidence([], TRUTH);
  assert.equal(found.has('spec'), false);
  assert.equal(found.has('detail'), false);
  const verified = collectEvidence([], VERIFIED_TRUTH);
  assert.equal(verified.has('spec'), true);
  assert.equal(verified.has('detail'), true);
});

test('P3: 单张正面照片不会被误判为掌握全部角度', () => {
  const result = assessCompleteness('back', asAssets('正面'), TRUTH);
  assert.equal(result.status, 'BLOCKED');
  assert.ok(result.missing.includes('back'));
  assert.ok(result.retakes.some((r) => r.title.includes('背面')));
  assert.match(humanSummary(result), /还不能开始/);
});

test('P3: 目标不同所需证据不同 —— 尺寸图必须规格，主图只需正面', () => {
  const main = assessCompleteness('white-main', asAssets('正面'), TRUTH);
  const size = assessCompleteness('size', asAssets('正面'), TRUTH);
  assert.equal(main.status, 'READY');
  assert.equal(size.status, 'BLOCKED');
  assert.ok(size.missing.includes('spec'));
});

test('P3: 视频或文档均可作为内部结构证据', () => {
  assert.equal(assessCompleteness('internal', asAssets('视频'), TRUTH).status, 'READY');
  assert.equal(assessCompleteness('internal', [{ role: '说明书', kind: 'document' }], TRUTH).status, 'READY');
});

test('P3: 评分随证据增加而上升，齐备时为 100', () => {
  const partial = assessCompleteness('scene', asAssets('正面'), TRUTH);
  const full = assessCompleteness('scene', asAssets('正面', '细节', '竞品', '视频'), TRUTH);
  assert.equal(full.status, 'READY');
  assert.equal(full.score, 100);
  assert.ok(full.score > partial.score);
});

test('P4: 10 个交付位固定为 6 详情图 + 4 张 A+', () => {
  const plan = planListing(asAssets('正面', '背面', '细节', '规格', '视频'), VERIFIED_TRUTH);
  assert.equal(plan.slots.length, 10);
  assert.equal(plan.slots.filter((s) => s.group === 'LISTING').length, 6);
  assert.equal(plan.slots.filter((s) => s.group === 'APLUS').length, 4);
  const ids = plan.slots.map((s) => s.id);
  assert.deepEqual(ids, [
    'listing-01', 'listing-02', 'listing-03', 'listing-04', 'listing-05', 'listing-06',
    'aplus-01', 'aplus-02', 'aplus-03', 'aplus-04',
  ] as SlotId[]);
});

test('P4: 每个交付位都有目的/证据/视觉方案/文案/质检项', () => {
  const plan = planListing([], TRUTH);
  for (const slot of plan.slots) {
    assert.ok(slot.purpose.length > 0, `${slot.id} 缺目的`);
    assert.ok(slot.evidenceNote.length > 0, `${slot.id} 缺证据说明`);
    assert.ok(slot.visualPlan.length > 0, `${slot.id} 缺视觉方案`);
    assert.ok(slot.copy.length > 0, `${slot.id} 缺文案`);
    assert.ok(slot.qaChecks.length >= 2, `${slot.id} 质检项不足`);
  }
});

test('P4: 资料不足时不可交付，齐备时才可交付', () => {
  const empty = planListing([], TRUTH);
  assert.equal(empty.canDeliver, false);
  assert.ok(empty.blockedCount > 0);
  const full = planListing(asAssets('正面', '背面', '细节', '规格', '视频'), VERIFIED_TRUTH);
  assert.equal(full.canDeliver, true);
  assert.equal(full.readyCount, 10);
});

test('P4: 交付目录 9 层结构且文件名清洗非法字符', () => {
  assert.equal(DELIVERY_FOLDERS.length, 9);
  assert.ok(DELIVERY_FOLDERS.includes('08_Final'));
  assert.equal(deliveryPath('客户A', '品牌B', '商品C'), 'Customer/客户A/品牌B/商品C');
  assert.equal(deliveryPath('a/b', 'c:d', 'e*f'), 'Customer/a_b/c_d/e_f');
});

test('P4: 每个目标都有明确要求，不出现空规则', () => {
  for (const [goal, req] of Object.entries(GOAL_REQUIREMENTS)) {
    assert.ok(req.required.length + req.anyOf.length > 0, `${goal} 无必需证据`);
    assert.ok(req.label.length > 0);
  }
});
