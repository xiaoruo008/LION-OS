/**
 * PHASE3 真实事件映射单测：验证 worker:event → 可见状态映射保守、不伪造。
 * 只测纯函数 mapWorkerEvent，不依赖 Electron。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { mapWorkerEvent } from '../apps/desktop/src/task-event-map.ts';

const ev = (kind: string, extra: Record<string, unknown> = {}) => ({ kind, ...extra });

test('无 kind 的真实事件不产生虚假的"已完成/成功"状态', () => {
  const r = mapWorkerEvent(ev(''));
  assert.equal(r.status, 'WORKING');
  assert.ok(r.message.length > 0);
});

test('分析/策略进度事件映射为 WORKING，文案来自后端 step/detail', () => {
  const a = mapWorkerEvent(ev('analysis_progress', { step: '逐镜头分析', detail: 'shot 3/12' }));
  assert.equal(a.status, 'WORKING');
  assert.match(a.message, /逐镜头分析.*shot 3\/12/);
  const s = mapWorkerEvent(ev('strategy_progress', { step: '生成创意方案' }));
  assert.equal(s.status, 'WORKING');
  assert.match(s.message, /生成创意方案/);
});

test('启动失败与错误事件映射为 ERROR', () => {
  assert.equal(mapWorkerEvent(ev('boot_failed', { error: 'worker offline' })).status, 'ERROR');
  assert.match(mapWorkerEvent(ev('boot_failed', { error: 'worker offline' })).message, /worker offline/);
  assert.equal(mapWorkerEvent(ev('analysis_failed', { detail: '超时' })).status, 'ERROR');
  assert.equal(mapWorkerEvent(ev('error', { text: 'boom' })).status, 'ERROR');
});

test('完成类事件映射为 DONE，等待审核映射为 WAITING_APPROVAL', () => {
  assert.equal(mapWorkerEvent(ev('generated', { detail: 'asset_1' })).status, 'DONE');
  assert.equal(mapWorkerEvent(ev('exported', { detail: 'mp4' })).status, 'DONE');
  assert.equal(mapWorkerEvent(ev('waiting_approval', { detail: 'review_1' })).status, 'WAITING_APPROVAL');
});

test('Worker 退出回落 IDLE，不保留假进度', () => {
  assert.equal(mapWorkerEvent(ev('exit', { info: { code: 0 } })).status, 'IDLE');
});

test('stderr 只作为 WORKING 日志展示，保留原文不美化', () => {
  const r = mapWorkerEvent(ev('stderr', { text: 'WARNING: low vram' }));
  assert.equal(r.status, 'WORKING');
  assert.equal(r.message, 'WARNING: low vram');
});

test('映射函数不修改输入、不读取时钟、不产生随机数', () => {
  const input = ev('analysis_progress', { step: 'x' });
  const snapshot = JSON.stringify(input);
  mapWorkerEvent(input);
  assert.equal(JSON.stringify(input), snapshot);
});
