import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  planSteps, executeTask, type OrchestrationDeps,
} from '../apps/desktop/electron/task-orchestration-service.ts';
import { JsonRouteCheckpointStore } from '../apps/desktop/electron/model-router-service.ts';

function deps(overrides: Partial<OrchestrationDeps> = {}): OrchestrationDeps {
  return {
    now: () => '2026-11-28T05:00:00Z',
    invoke: async () => ({ ok: true, output: { text: 'ok' }, error: null, durationMs: 12 }),
    ...overrides,
  };
}

test('LOOP02-O1 IMAGE 编排含真实 VLM+LLM 步骤', () => {
  const steps = planSteps({ workflowType: 'IMAGE', mediaPath: 'C:\\p.png', productTruth: '真实商品' });
  assert.deepEqual(steps.map((s) => s.capability), ['vlm', 'llm']);
  assert.ok(steps[0]!.payload.prompt?.toString().includes('只说可见事实'));
});

test('LOOP02-O2 IMAGE 无媒体只用 LLM，不伪造视觉', () => {
  const steps = planSteps({ workflowType: 'IMAGE', productTruth: 'x' });
  assert.deepEqual(steps.map((s) => s.capability), ['llm']);
});

test('LOOP02-O3 VIDEO 编排用真实已注册 ocr/asr（不含未接入的 probe_media）', () => {
  const steps = planSteps({ workflowType: 'VIDEO', mediaPath: 'C:\\v.mp4' });
  assert.deepEqual(steps.map((s) => s.capability), ['ocr', 'asr']);
});

test('LOOP02-O4 全步骤成功 → SUCCEEDED，权威如实标 DETERMINISTIC_WORKER', async () => {
  const steps = planSteps({ workflowType: 'IMAGE', mediaPath: 'C:\\p.png' });
  const r = await executeTask('task1', steps, 'DETERMINISTIC_WORKER', deps());
  assert.equal(r.state, 'SUCCEEDED');
  assert.equal(r.authority, 'DETERMINISTIC_WORKER');
  assert.equal(r.steps.length, 2);
  assert.ok(r.reason.includes('非 Agent Authority'));
});

test('LOOP02-O5 步骤失败 → FAILED，不伪装 SUCCEEDED', async () => {
  const steps = planSteps({ workflowType: 'IMAGE', mediaPath: 'C:\\p.png' });
  const r = await executeTask('task2', steps, 'DETERMINISTIC_WORKER', deps({
    invoke: async (cap) => ({
      ok: cap !== 'llm', output: null, error: cap === 'llm' ? 'MODEL_UNAVAILABLE' : null, durationMs: 5,
    }),
  }));
  assert.equal(r.state, 'FAILED');
  assert.equal(r.steps.length, 2);
  assert.ok(r.reason.includes('MODEL_UNAVAILABLE'));
});

test('LOOP02-O6 执行器抛异常 → FAILED 并保留错误', async () => {
  const steps = planSteps({ workflowType: 'IMAGE' });
  const r = await executeTask('task3', steps, 'DETERMINISTIC_WORKER', deps({
    invoke: async () => { throw new Error('WORKER_CRASH'); },
  }));
  assert.equal(r.state, 'FAILED');
  assert.ok(r.steps[0]!.error?.includes('WORKER_CRASH'));
});

test('LOOP02-O7 无步骤 → BLOCKED，不创建空成功任务', async () => {
  const r = await executeTask('task4', [], 'DETERMINISTIC_WORKER', deps());
  assert.equal(r.state, 'BLOCKED');
  assert.equal(r.steps.length, 0);
});

test('LOOP02-O8 Hermes 权威标注只在真实传入时出现', async () => {
  const steps = planSteps({ workflowType: 'IMAGE' });
  const r = await executeTask('task5', steps, 'HERMES', deps());
  assert.equal(r.authority, 'HERMES');
  assert.ok(r.reason.includes('Hermes Authority'));
});

test('LOOP04 route checkpoint: orchestration state persists without payloads', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lion-orchestration-'));
  const file = path.join(dir, 'route.json');
  const store = new JsonRouteCheckpointStore(file);
  const r = await executeTask('task-checkpoint', planSteps({ workflowType: 'IMAGE' }), 'DETERMINISTIC_WORKER', deps({
    routeCheckpoint: { store, taskKind: 'planning', modelId: 'llm-qwen2.5-3b-q4km' },
  }));
  assert.equal(r.state, 'SUCCEEDED');
  assert.equal(store.load('task-checkpoint')?.state, 'SUCCEEDED');
  assert.doesNotMatch(fs.readFileSync(file, 'utf8'), /prompt|payload|secret/i);
  fs.rmSync(dir, { recursive: true, force: true });
});
