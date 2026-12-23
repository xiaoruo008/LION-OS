import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  GpuScheduler, JsonRouteCheckpointStore, ModelHealthMonitor, classifyTaskDeterministically, parseLocalClassification,
  localVerifiedModelCatalog, routeTask, routeTaskWithHealth, withBoundedRetry, type RegisteredModel,
} from '../apps/desktop/electron/model-router-service.ts';
import { snapshotGpu, type SnapshotDeps } from '../apps/desktop/electron/gpu-resource-service.ts';

const models: readonly RegisteredModel[] = [
  { modelId: 'llm-q', name: 'Qwen', category: 'llm', runtime: 'llama.cpp', localPath: 'D:/m/llm.gguf',
    supportedTasks: ['copywriting'], requiredVramGb: 0, requiredRamGb: 3, estimatedLoadTimeMs: 800,
    currentStatus: 'DISCOVERED', qualityLevel: 'UNKNOWN', speedLevel: 'UNKNOWN', costLevel: 'LOCAL',
    licenseStatus: 'Apache-2.0', compatibleGpu: 'ANY', maxConcurrency: 2, fallbackModelId: null },
  { modelId: 'vlm-q', name: 'Qwen-VL', category: 'vlm', runtime: 'llama.cpp', localPath: 'D:/m/vlm.gguf',
    supportedTasks: ['image_understanding', 'qa'], requiredVramGb: 0, requiredRamGb: 3, estimatedLoadTimeMs: 800,
    currentStatus: 'EXECUTABLE', qualityLevel: 'UNKNOWN', speedLevel: 'UNKNOWN', costLevel: 'LOCAL',
    licenseStatus: 'Apache-2.0', compatibleGpu: 'ANY', maxConcurrency: 1, fallbackModelId: null },
  { modelId: 'h3', name: 'MiniMax H3', category: 'video', runtime: 'FreeVideo', localPath: 'UNKNOWN',
    supportedTasks: ['video_generation'], requiredVramGb: 8, requiredRamGb: 16, estimatedLoadTimeMs: 'UNKNOWN',
    currentStatus: 'BLOCKED', qualityLevel: 'UNKNOWN', speedLevel: 'UNKNOWN', costLevel: 'LOCAL',
    licenseStatus: 'MiniMax H3 Community License', compatibleGpu: 'CC>=8.0 + driver>=580',
    maxConcurrency: 1, fallbackModelId: null },
];

test('route: LLM 任务选 LLM，不选 VLM/H3', () => {
  const r = routeTask(models, 'copywriting');
  assert.equal(r.selectedModelId, 'llm-q');
  assert.equal(r.executor, 'LOCAL_MODEL_STACK Worker');
});

test('route: 实测状态优先于仅发现状态', () => {
  const r = routeTask(models, 'qa');
  assert.equal(r.selectedModelId, 'vlm-q');
});

test('route: H3 BLOCKED 时不返回可生成模型', () => {
  const r = routeTask(models, 'video_generation');
  assert.equal(r.selectedModelId, null);
  assert.equal(r.reason, 'ALL_CANDIDATES_REJECTED');
  assert.ok(r.rejected.some((x) => x.reason === 'BLOCKED'));
});

test('route: 显存不足时显式拒绝', () => {
  const r = routeTask(models, 'video_generation', {
    gpuName: 'RTX 3060', vramTotalGb: 12, freeVramGb: 2, freeRamGb: 8,
    minimumVramGbForHeavyTask: 8, observedAt: 'now', source: 'nvidia-smi',
  });
  assert.equal(r.selectedModelId, null);
});

test('scheduler: P0 优先且大型任务串行', () => {
  const s = new GpuScheduler(() => ({
    gpuName: 'RTX 3060', vramTotalGb: 12, freeVramGb: 10, freeRamGb: 16,
    minimumVramGbForHeavyTask: 8, observedAt: 'now', source: 'nvidia-smi',
  }));
  const p3 = s.enqueue('copywriting', 'llm-q', 3);
  const p0 = s.enqueue('cutout', 'segmentation-birefnet', 0);
  assert.equal(s.next()?.id, p0.id);
  assert.equal(s.next(), null, 'running 时不再取下一个');
  s.finish(p0.id, true);
  assert.equal(s.next()?.id, p3.id);
});

test('scheduler: 取消与资源不足拒绝', () => {
  const s = new GpuScheduler(() => ({
    gpuName: 'RTX 3060', vramTotalGb: 12, freeVramGb: 1, freeRamGb: 4,
    minimumVramGbForHeavyTask: 8, observedAt: 'now', source: 'nvidia-smi',
  }));
  const canceled = s.enqueue('copywriting', 'llm-q');
  assert.equal(s.cancel(canceled.id), true);
  const rejected = s.enqueue('image_generation', 'image-sd15');
  const next = s.next();
  assert.equal(next?.id, rejected.id);
  assert.equal(next?.state, 'REJECTED');
  assert.match(next?.reason ?? '', /INSUFFICIENT_VRAM/);
});

test('snapshot: 解析 nvidia-smi 真实输出', async () => {
  const deps: SnapshotDeps = {
    now: () => '2026-11-28T00:00:00Z',
    run: async () => 'NVIDIA GeForce RTX 3060, 12288, 9728\n',
  };
  const snap = await snapshotGpu(deps);
  assert.equal(snap.gpuName, 'NVIDIA GeForce RTX 3060');
  assert.equal(snap.vramTotalGb, 12);
  assert.equal(snap.freeVramGb, 9.5);
  assert.equal(snap.source, 'nvidia-smi');
});

test('snapshot: 失败返回 UNKNOWN 不伪造', async () => {
  const snap = await snapshotGpu({ now: () => 'now', run: async () => { throw new Error('no gpu'); } });
  assert.equal(snap.source, 'UNKNOWN');
  assert.equal(snap.freeVramGb, 0);
});

test('health: 连续瞬态失败触发熔断，冷却后允许半开恢复', () => {
  let now = 1_000;
  const health = new ModelHealthMonitor({ failureThreshold: 2, cooldownMs: 500, now: () => now });
  health.recordFailure('qwen9b', '503');
  assert.equal(health.isAvailable('qwen9b'), true);
  health.recordFailure('qwen9b', '503');
  assert.equal(health.isAvailable('qwen9b'), false);
  assert.equal(health.snapshot('qwen9b').status, 'OPEN');
  now += 500;
  assert.equal(health.isAvailable('qwen9b'), true);
  assert.equal(health.snapshot('qwen9b').status, 'HEALTHY');
});

test('health: 成功回执清除降级计数', () => {
  const health = new ModelHealthMonitor({ failureThreshold: 3 });
  health.recordFailure('qwen9b', '429');
  health.recordSuccess('qwen9b', 42);
  const state = health.snapshot('qwen9b');
  assert.equal(state.status, 'HEALTHY');
  assert.equal(state.consecutiveFailures, 0);
  assert.equal(state.lastLatencyMs, 42);
});

test('health route: 熔断主模型后选择同能力备用模型', () => {
  const health = new ModelHealthMonitor({ failureThreshold: 1, cooldownMs: 10_000 });
  health.recordFailure('llm-primary', '503');
  const primary = { ...models[0], modelId: 'llm-primary', currentStatus: 'EXECUTABLE' as const, fallbackModelId: 'llm-backup' };
  const backup = { ...models[0], modelId: 'llm-backup', currentStatus: 'VERIFIED' as const };
  const decision = routeTaskWithHealth([primary, backup], 'copywriting', health);
  assert.equal(decision.selectedModelId, 'llm-backup');
  assert.ok(decision.rejected.some((item) => item.modelId === 'llm-primary' && item.reason === 'HEALTH_OPEN'));
});

test('retry: 503 只按上限重试并成功', async () => {
  let calls = 0;
  const delays: number[] = [];
  const result = await withBoundedRetry(async () => {
    calls += 1;
    if (calls === 1) throw Object.assign(new Error('busy'), { status: 503 });
    return 'ok';
  }, { maxAttempts: 2, baseDelayMs: 7, sleep: async (ms) => { delays.push(ms); } });
  assert.equal(result.value, 'ok');
  assert.equal(result.attempts, 2);
  assert.deepEqual(delays, [7]);
});

test('retry: 非瞬态错误不重复调用', async () => {
  let calls = 0;
  await assert.rejects(
    withBoundedRetry(async () => {
      calls += 1;
      throw Object.assign(new Error('bad request'), { status: 400 });
    }, { maxAttempts: 3, sleep: async () => {} }),
    /bad request/,
  );
  assert.equal(calls, 1);
});

test('checkpoint: 路由状态可跨实例恢复且不保存提示词', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lion-router-'));
  const file = path.join(dir, 'route-checkpoints.json');
  const first = new JsonRouteCheckpointStore(file);
  first.save({ taskId: 'task-1', taskKind: 'planning', modelId: 'llm-q', state: 'RUNNING', attempts: 1, updatedAt: '2026-12-18T00:00:00Z', error: null });
  const second = new JsonRouteCheckpointStore(file);
  assert.deepEqual(second.load('task-1'), { taskId: 'task-1', taskKind: 'planning', modelId: 'llm-q', state: 'RUNNING', attempts: 1, updatedAt: '2026-12-18T00:00:00Z', error: null });
  assert.doesNotMatch(fs.readFileSync(file, 'utf8'), /prompt|secret|credential/i);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('classification: 本地模型异常时确定性规则仍能分类并标记敏感度', () => {
  const result = classifyTaskDeterministically('客户商品图片 SKU 识别，不要上传凭据');
  assert.equal(result.taskKind, 'image_understanding');
  assert.equal(result.privacy, 'SENSITIVE');
  assert.equal(result.source, 'LOCAL_RULES');
  assert.equal(parseLocalClassification({ taskKind: 'copywriting', difficulty: 'LOW', privacy: 'PUBLIC' })?.source, 'LOCAL_MODEL');
  assert.equal(parseLocalClassification({ taskKind: 'invalid', difficulty: 'LOW', privacy: 'PUBLIC' }), null);
});

test('catalog: 已验证 Qwen-VL 进入现有路由，商业状态仍由上层控制', () => {
  const catalog = localVerifiedModelCatalog();
  const decision = routeTask(catalog, 'product_understanding');
  assert.equal(decision.selectedModelId, 'vlm-qwen2.5-vl-3b-q4km');
  assert.equal(catalog[0]?.currentStatus, 'EXECUTABLE');
  assert.equal(catalog[0]?.licenseStatus, 'LOCAL_RUNTIME_ONLY');
  assert.ok(catalog[0]?.evidenceRef?.includes('phaseA-qwen-vl-oss-runtime-validation.json'));
});
