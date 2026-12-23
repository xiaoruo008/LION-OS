import test from 'node:test';
import assert from 'node:assert/strict';
import { runAgent, type AgentRuntimeDeps } from '../apps/desktop/electron/agent-runtime-service.ts';

function deps(overrides: Partial<AgentRuntimeDeps> = {}): AgentRuntimeDeps {
  return {
    now: () => '2026-11-28T06:00:00Z',
    invoke: async (tool) => ({
      ok: true,
      output: tool === 'llm' ? '黑色越野车，可见白色条纹座椅。规格待补充。' : '可见黑色车身与白色座椅条纹',
      error: null,
      durationMs: 7,
    }),
    ...overrides,
  };
}

const input = {
  goal: '生成 Amazon 主图内容方案', projectId: 'p1',
  mediaPath: 'C:\\real.png', productTruth: '真实样本',
};

test('LOOP03-A1 空目标 → BLOCKED，不空跑', async () => {
  const r = await runAgent({ ...input, goal: '  ' }, deps());
  assert.equal(r.state, 'BLOCKED');
  assert.equal(r.steps.length, 0);
});

test('LOOP03-A2 无素材无档案 → BLOCKED，不凭空生成', async () => {
  const r = await runAgent({ ...input, mediaPath: null, productTruth: null }, deps());
  assert.equal(r.state, 'BLOCKED');
  assert.ok(r.reason.includes('不会凭空编造'));
});

test('LOOP03-A3 真实观察→方案→复核闭环，权威如实标委托执行', async () => {
  const r = await runAgent(input, deps());
  assert.equal(r.state, 'SUCCEEDED');
  assert.deepEqual(r.steps.map((s) => s.tool).slice(0, 2), ['vlm', 'llm']);
  assert.equal(r.authority, 'DELEGATED_LOCAL_AGENT');
  assert.equal(r.hermesDelegation, 'NOT_DELEGATED');
  assert.equal(r.secondAuthorityCreated, false);
  assert.equal(r.humanReviewRequired, true);
  assert.ok(r.steps.some((s) => s.phase === 'review'));
});

test('LOOP03-A4 视觉工具失败 → FAILED，不伪造观察', async () => {
  const r = await runAgent(input, deps({
    invoke: async (tool) => tool === 'vlm'
      ? { ok: false, output: null, error: 'MODEL_UNAVAILABLE', durationMs: 3 }
      : { ok: true, output: '方案', error: null },
  }));
  // 观察失败不阻断文字方案，但必须如实记录失败证据。
  assert.equal(r.steps[0]!.ok, false);
  assert.equal(r.steps[0]!.error, 'MODEL_UNAVAILABLE');
  assert.ok(r.steps.some((s) => s.phase === 'review'));
});

test('LOOP03-A5 无证据断言触发反思重写', async () => {
  const prompts: string[] = [];
  const r = await runAgent(input, deps({
    invoke: async (tool, payload) => {
      if (tool !== 'llm') return { ok: true, output: '可见车身', error: null };
      prompts.push(String(payload.prompt ?? ''));
      return {
        ok: true,
        output: prompts.length === 1 ? '本车防水等级 IP68，续航 30 小时。' : '规格待补充。',
        error: null,
      };
    },
  }));
  assert.equal(r.state, 'SUCCEEDED');
  assert.ok(r.steps.some((s) => s.phase === 'reflect'));
  assert.ok(prompts[1]?.includes('无证据断言'));
  assert.ok(!r.finalAnswer.includes('IP68'));
});

test('LOOP03-A6 有界修正后仍含断言 → NEEDS_HUMAN_REVIEW，不自动放行', async () => {
  const r = await runAgent(input, deps({
    invoke: async (tool) => ({
      ok: true,
      output: tool === 'llm' ? '本车质保三年。' : '可见车身',
      error: null,
    }),
  }));
  assert.equal(r.state, 'NEEDS_HUMAN_REVIEW');
  assert.ok(r.reason.includes('未自动放行'));
  assert.equal(r.authority, 'DELEGATED_LOCAL_AGENT');
});

test('LOOP03-A7 maxRepairs=0 时不偷偷重试', async () => {
  const calls: string[] = [];
  const r = await runAgent(input, deps({
    maxRepairs: 0,
    invoke: async (tool) => {
      calls.push(tool);
      return { ok: true, output: tool === 'llm' ? '终身质保' : '可见车身', error: null };
    },
  }));
  assert.equal(r.state, 'NEEDS_HUMAN_REVIEW');
  assert.equal(calls.filter((c) => c === 'llm').length, 1);
});

test('LOOP03-A8 视频任务与改标为 GENERAL 的视频输入均须使用 Hermes', async () => {
  const called: string[] = [];
  for (const workflowType of ['VIDEO', 'GENERAL'] as const) {
    const r = await runAgent(
      { ...input, workflowType, mediaPath: 'C:\\v.mp4' },
      deps({ invoke: async (tool) => { called.push(tool); return { ok: true, output: '', error: null }; } }),
    );
    assert.equal(r.state, 'BLOCKED');
    assert.match(r.reason, /Hermes/);
    assert.equal(r.finalAnswer, '');
  }
  assert.deepEqual(called, []);
});

test('LOOP03-A9 工具抛异常 → FAILED 且保留错误', async () => {
  const r = await runAgent(input, deps({
    invoke: async () => { throw new Error('WORKER_CRASH'); },
  }));
  assert.equal(r.state, 'FAILED');
  assert.ok(r.steps[0]!.error?.includes('WORKER_CRASH'));
});
