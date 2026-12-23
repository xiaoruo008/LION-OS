/** LOOP33 统一 QA 编排层纯函数测试。零 IO、零业务数据写入。 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  orchestrateQa, requiredChecks, mayPublish,
  REJECT_DIFF_THRESHOLD, REVIEW_DIFF_THRESHOLD,
  type QaGateInput, type QaCheck, type QaRoute,
} from '../apps/desktop/electron/loop33-qa-orchestrator.ts';

const ROUTES: readonly QaRoute[] = [
  'FIDELITY_COMPOSITE', 'AI_IMAGE', 'AI_VIDEO', 'TIMELINE_RENDER',
  'REAL_FOOTAGE', 'AI_ASSISTED', 'VOICE', 'EXPORT',
];

function checks(route: QaRoute, ok = true): readonly QaCheck[] {
  return requiredChecks(route).map((name) => ({ name, ok, evidence: ok ? `evidence:${name}` : null, severity: 'INFO' as const }));
}

function base(overrides: Partial<QaGateInput> = {}): QaGateInput {
  return {
    route: 'FIDELITY_COMPOSITE', runtimeAvailable: true, qaExecuted: true,
    checks: checks('FIDELITY_COMPOSITE'), meanAbsDiff: 0,
    candidate: 'REAL_TRACE', ruleCount: 1, lineageVerified: true, humanApproved: false,
    ...overrides,
  };
}

test('八条生产路线都有独立必需检查，且缺证据即 NOT_DETERMINED', () => {
  for (const route of ROUTES) {
    assert.ok(requiredChecks(route).length >= 3, `${route} 必须有独立质量检查`);
    const complete = orchestrateQa(base({ route, checks: checks(route) }));
    assert.equal(complete.verdict, 'PASS', `${route} 证据齐备应 PASS`);
    const incomplete = orchestrateQa(base({ route, checks: checks(route).slice(0, 1) }));
    assert.equal(incomplete.verdict, 'NOT_DETERMINED', `${route} 缺检查不得 PASS`);
    assert.ok(incomplete.missingChecks.length > 0);
  }
});

test('明确现实偏差优先 REJECT，不受无规则 / 无血缘影响', () => {
  const r = orchestrateQa(base({
    candidate: 'AI_REALITY_DEVIATION', meanAbsDiff: REJECT_DIFF_THRESHOLD + 1,
    ruleCount: 0, lineageVerified: false, checks: [],
  }));
  assert.equal(r.verdict, 'REJECT');
  assert.equal(mayPublish(r.verdict), false);
  const byDiff = orchestrateQa(base({
    candidate: 'REAL_TRACE', meanAbsDiff: REJECT_DIFF_THRESHOLD, ruleCount: 0, lineageVerified: false,
  }));
  assert.equal(byDiff.verdict, 'REJECT', '仅大数值差也构成偏差硬证据');
});

test('运行时不可用 BLOCKED；QA 未执行 NOT_DETERMINED；阻断检查失败 REJECT', () => {
  assert.equal(orchestrateQa(base({ runtimeAvailable: false })).verdict, 'BLOCKED');
  assert.equal(orchestrateQa(base({ qaExecuted: false })).verdict, 'NOT_DETERMINED');
  const withBlocking = orchestrateQa(base({
    checks: [{ name: 'asset_hash', ok: false, evidence: null, severity: 'BLOCKING' }],
  }));
  assert.equal(withBlocking.verdict, 'REJECT');
});

test('无规则 / 血缘未验证 / 差异达复核阈值均不得自动 PASS', () => {
  assert.equal(orchestrateQa(base({ ruleCount: 0 })).verdict, 'NOT_DETERMINED');
  assert.equal(orchestrateQa(base({ lineageVerified: false })).verdict, 'NOT_DETERMINED');
  assert.equal(orchestrateQa(base({ meanAbsDiff: REVIEW_DIFF_THRESHOLD })).verdict, 'NEEDS_HUMAN');
  assert.equal(orchestrateQa(base({ candidate: 'PHYSICAL_DEFECT' })).verdict, 'NEEDS_HUMAN');
  const review = orchestrateQa(base({
    checks: checks('FIDELITY_COMPOSITE').map((c) =>
      c.name === 'alpha_subject_diff' ? { ...c, ok: false, severity: 'REVIEW' as const } : c),
  }));
  assert.equal(review.verdict, 'NEEDS_HUMAN');
  assert.equal(orchestrateQa(base({ humanApproved: true })).verdict, 'PASS');
});

test('只有 PASS 允许发布，其余四种结论一律隔离', () => {
  assert.equal(mayPublish('PASS'), true);
  for (const v of ['REJECT', 'NEEDS_HUMAN', 'NOT_DETERMINED', 'BLOCKED'] as const) {
    assert.equal(mayPublish(v), false, `${v} 不得成为正式合格交付物`);
  }
  const r = orchestrateQa(base());
  assert.equal(r.enforced, true);
  assert.match(r.ruleSignature, /FIDELITY_COMPOSITE:rules=1/);
});
