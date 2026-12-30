/**
 * LOOP32 收尾：上传路径白名单 + 产品内规则 QA 门。
 * 真实运行 loop32_reality_delta.py 生成对照图，证明「规则变化影响 QA 拒绝」。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';

import { pythonExe } from '../apps/desktop/electron/paths.ts';
import { UploadPathGuard, verifyUploadPath } from '../apps/desktop/electron/upload-guard.ts';
import {
  evaluateFidelityQaGate, REALITY_DELTA_REJECT_THRESHOLD, REALITY_DELTA_REVIEW_THRESHOLD,
} from '../apps/desktop/electron/loop32-qa-gate.ts';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const EVIDENCE_DIR = path.join(REPO_ROOT, 'reports/LOOP32-IMPERFECTION-PRODUCTIZATION/evidence');
const WORK_DIR = path.join(EVIDENCE_DIR, 'upload-guard-test');
fs.mkdirSync(WORK_DIR, { recursive: true });

function writeFile(name: string, bytes: number, ext = '.png'): string {
  const p = path.join(WORK_DIR, `${name}${ext}`);
  fs.writeFileSync(p, Buffer.alloc(bytes, 0x41));
  return p;
}

test('upload guard rejects arbitrary renderer paths, bad types, empty and oversized files', () => {
  const good = writeFile('good', 2048);
  const exe = writeFile('payload', 32, '.exe');
  const empty = writeFile('empty', 0);
  const roots = [WORK_DIR];

  assert.equal(verifyUploadPath({ absPath: good, granted: false, allowedRoots: roots }).ok, true);
  assert.equal(verifyUploadPath({ absPath: exe, granted: false, allowedRoots: roots }).ok, false,
    '可执行文件扩展名必须拒绝');
  assert.equal(verifyUploadPath({ absPath: empty, granted: false, allowedRoots: roots }).ok, false,
    '空文件必须拒绝');
  assert.equal(verifyUploadPath({ absPath: good, granted: false, allowedRoots: [], maxBytes: 64 }).ok, false,
    '超过上限必须拒绝');
  assert.equal(verifyUploadPath({ absPath: good, granted: false, allowedRoots: [] }).ok, false,
    '未授权且不在允许目录必须拒绝');
  assert.equal(verifyUploadPath({ absPath: good, granted: true, allowedRoots: [] }).ok, true,
    '经过文件选择器授权的路径允许');

  const outside = path.join(path.dirname(WORK_DIR), 'not-allowed', 'x.png');
  assert.equal(verifyUploadPath({ absPath: outside, granted: false, allowedRoots: roots }).ok, false,
    '不存在的外部路径必须拒绝');
  assert.equal(verifyUploadPath({ absPath: 'relative.png', granted: false, allowedRoots: roots }).ok, false);
  assert.equal(verifyUploadPath({ absPath: '\\\\server\\share\\a.png', granted: true, allowedRoots: roots }).ok, false,
    'UNC 路径即使声称已授权也必须拒绝');
  assert.equal(verifyUploadPath({
    absPath: good, granted: false, allowedRoots: [], trustedInternal: true,
  }).ok, true, '主进程内部 callHandler 允许信任路径；Renderer 请求带有 __webContentsId，无法设置此标志');
  assert.equal(verifyUploadPath({
    absPath: good, granted: false, allowedRoots: [], trustedInternal: false,
  }).ok, false, 'Renderer 请求不在白名单且未授权时必须拒绝');
});

test('upload grants are one-shot and isolated per webContents', () => {
  const good = writeFile('grant', 1024);
  const guard = new UploadPathGuard();
  guard.grant(11, good);
  assert.equal(guard.grantedCount(11), 1);
  assert.equal(guard.consume(11, good), true, '首次消费应成功');
  assert.equal(guard.consume(11, good), false, '授权必须一次性，不可重放');
  assert.equal(guard.consume(12, good), false, '其它窗口不得共用授权');
  guard.grant(11, good);
  guard.clear(11);
  assert.equal(guard.consume(11, good), false, '窗口关闭清理后授权失效');
});

test('fidelity QA gate: no VERIFIED rule never auto-passes; deviation is really rejected', () => {
  const base = {
    ruleSignature: 'rule-1:v1', meanAbsDiff: 0, candidate: 'REAL_TRACE',
    lineageVerified: true, referenceAvailable: true, qaExecuted: true,
  };
  assert.equal(evaluateFidelityQaGate({ ...base, ruleCount: 1 }).verdict, 'PASS');
  assert.equal(evaluateFidelityQaGate({ ...base, ruleCount: 0 }).verdict, 'NOT_DETERMINED',
    '没有规则时禁止自判通过');
  assert.equal(evaluateFidelityQaGate({ ...base, ruleCount: 1, qaExecuted: false }).verdict, 'NOT_DETERMINED');
  assert.equal(evaluateFidelityQaGate({ ...base, ruleCount: 1, referenceAvailable: false }).verdict, 'NOT_DETERMINED');
  assert.equal(evaluateFidelityQaGate({ ...base, ruleCount: 1, lineageVerified: false }).verdict, 'NOT_DETERMINED');
  assert.equal(evaluateFidelityQaGate({ ...base, ruleCount: 1, meanAbsDiff: null }).verdict, 'NOT_DETERMINED');
  assert.equal(evaluateFidelityQaGate({
    ...base, ruleCount: 1, meanAbsDiff: REALITY_DELTA_REVIEW_THRESHOLD + 1, candidate: 'PRODUCT_VARIATION',
  }).verdict, 'NEEDS_HUMAN');
  assert.equal(evaluateFidelityQaGate({
    ...base, ruleCount: 1, meanAbsDiff: REALITY_DELTA_REJECT_THRESHOLD + 1, candidate: 'AI_REALITY_DEVIATION',
  }).verdict, 'REJECT');
  assert.equal(evaluateFidelityQaGate({
    ...base, ruleCount: 1, meanAbsDiff: REALITY_DELTA_REJECT_THRESHOLD + 1, candidate: null,
  }).verdict, 'REJECT', '阈值兜底：即使候选类别缺失也必须拒绝');
  assert.equal(evaluateFidelityQaGate({
    ...base, ruleCount: 0, meanAbsDiff: REALITY_DELTA_REJECT_THRESHOLD + 1, candidate: 'AI_REALITY_DEVIATION',
  }).verdict, 'REJECT', '明确偏差是硬证据，优先于无规则/无血缘状态');
  assert.equal(evaluateFidelityQaGate({
    ...base, ruleCount: 1, meanAbsDiff: 0, candidate: 'REAL_TRACE', lineageVerified: false,
  }).verdict, 'NOT_DETERMINED', '血缘未建立时干净图也不得自动通过');
  const result = evaluateFidelityQaGate({ ...base, ruleCount: 1 });
  assert.equal(result.enforced, true);
  assert.equal(result.ruleSignature, 'rule-1:v1');
});

test('E2E: real PNG reference vs tampered output changes the QA verdict', () => {
  const realPath = path.join(WORK_DIR, 'real-rgba.png');
  const tracePath = path.join(WORK_DIR, 'real-trace.png');
  const tamperedPath = path.join(WORK_DIR, 'tampered.png');
  const maker = `
import struct, sys, zlib
real_p, trace_p, bad_p = sys.argv[1:4]
w = h = 64
def png(path, changed):
    rows = []
    for y in range(h):
        row = bytearray([0])
        for x in range(w):
            inside = 16 <= x < 48 and 16 <= y < 48
            row.extend((255, 255, 255, 255) if changed and inside else ((120, 60, 30, 255) if inside else (0, 0, 0, 0)))
        rows.append(bytes(row))
    def chunk(kind, data):
        return struct.pack('>I', len(data)) + kind + data + struct.pack('>I', zlib.crc32(kind + data) & 0xffffffff)
    raw = b''.join(rows)
    payload = b'\\x89PNG\\r\\n\\x1a\\n' + chunk(b'IHDR', struct.pack('>IIBBBBB', w, h, 8, 6, 0, 0, 0)) + chunk(b'IDAT', zlib.compress(raw, 9)) + chunk(b'IEND', b'')
    open(path, 'wb').write(payload)
png(real_p, False)
png(trace_p, False)
png(bad_p, True)
print('images-ok')
`;
  const made = execFileSync(pythonExe(), ['-c', maker, realPath, tracePath, tamperedPath], {
    encoding: 'utf8', timeout: 60_000,
  });
  assert.match(made, /images-ok/);

  const script = path.join(REPO_ROOT, 'tools', 'loop32_reality_delta.py');
  const measure = (output: string): { meanAbsDiff: number; candidate: string } => {
    const out = execFileSync(pythonExe(), [script, realPath, output], {
      encoding: 'utf8', timeout: 60_000,
    });
    const parsed = JSON.parse(out.trim().split('\n').pop() ?? '{}') as {
      ok?: boolean; meanAbsDiff?: number; candidate?: string;
    };
    assert.equal(parsed.ok, true);
    assert.equal(typeof parsed.meanAbsDiff, 'number');
    return { meanAbsDiff: parsed.meanAbsDiff ?? -1, candidate: parsed.candidate ?? 'NOT_DETERMINED' };
  };
  const trace = measure(tracePath);
  const tampered = measure(tamperedPath);
  assert.ok(trace.meanAbsDiff < 1, `真实还原应接近 0，实际 ${trace.meanAbsDiff}`);
  assert.equal(trace.candidate, 'REAL_TRACE');
  assert.ok(tampered.meanAbsDiff >= REALITY_DELTA_REJECT_THRESHOLD,
    `篡改商品主体应超过拒绝阈值，实际 ${tampered.meanAbsDiff}`);
  assert.equal(tampered.candidate, 'AI_REALITY_DEVIATION');

  const common = {
    ruleSignature: 'verified-rule-1:v1', lineageVerified: true,
    referenceAvailable: true, qaExecuted: true,
  };
  const withRuleTrace = evaluateFidelityQaGate({
    ...common, ruleCount: 1, meanAbsDiff: trace.meanAbsDiff, candidate: trace.candidate,
  });
  const withRuleTampered = evaluateFidelityQaGate({
    ...common, ruleCount: 1, meanAbsDiff: tampered.meanAbsDiff, candidate: tampered.candidate,
  });
  const withoutRuleTrace = evaluateFidelityQaGate({
    ...common, ruleCount: 0, meanAbsDiff: trace.meanAbsDiff, candidate: trace.candidate,
  });
  const withoutLineageTrace = evaluateFidelityQaGate({
    ...common, ruleCount: 1, meanAbsDiff: trace.meanAbsDiff, candidate: trace.candidate,
    lineageVerified: false,
  });
  const withoutRuleTampered = evaluateFidelityQaGate({
    ...common, ruleCount: 0, meanAbsDiff: tampered.meanAbsDiff, candidate: tampered.candidate,
  });
  assert.equal(withRuleTrace.verdict, 'PASS');
  assert.equal(withRuleTampered.verdict, 'REJECT');
  assert.equal(withoutRuleTampered.verdict, 'REJECT', '篡改图即使无规则也必须拒绝');
  assert.equal(withoutRuleTrace.verdict, 'NOT_DETERMINED',
    '同一张真实还原图：有规则 PASS，无规则 NOT_DETERMINED，证明经验复用真实影响结论');
  assert.equal(withoutLineageTrace.verdict, 'NOT_DETERMINED',
    '血缘未建立时，产品运行时不会自动 SUCCEEDED');

  fs.writeFileSync(
    path.join(EVIDENCE_DIR, 'LOOP32_QA_GATE_E2E.json'),
    JSON.stringify({
      schema: 'lion.qa-gate-e2e.v1',
      pipeline: 'loop32-reality-delta-v1',
      reference: path.basename(realPath),
      trace: { ...trace, verdict: withRuleTrace.verdict, reason: withRuleTrace.reason },
      tampered: { ...tampered, verdict: withRuleTampered.verdict, reason: withRuleTampered.reason },
      withoutRule: { verdict: withoutRuleTrace.verdict, reason: withoutRuleTrace.reason },
      withoutRuleTampered: { verdict: withoutRuleTampered.verdict, reason: withoutRuleTampered.reason },
      withoutLineage: { verdict: withoutLineageTrace.verdict, reason: withoutLineageTrace.reason },
      thresholds: { reject: REALITY_DELTA_REJECT_THRESHOLD, review: REALITY_DELTA_REVIEW_THRESHOLD },
      note: '真实 PNG 输入、真实 Python 度量、真实 QA 门结论；不是脚本级 DryRun 占位',
      independentQaFix: 'B3：明确偏差优先 REJECT；血缘未建立默认 NOT_DETERMINED；非 PASS 产物不进入资产库',
    }, null, 2),
    'utf8',
  );
});
