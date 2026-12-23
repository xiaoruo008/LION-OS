/** PHASE2 统一 Connector Catalog 单测：字段完整、过滤、健康合并、默认启用合规。 */
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  listConnectors, getConnector, mergeHealth, defaultEligible,
  type ConnectorRecord,
} from '../apps/desktop/electron/connector-catalog.ts';

test('每条连接器都有任务书要求的全部字段', () => {
  const required: readonly (keyof ConnectorRecord)[] = [
    'connectorId', 'name', 'capabilityType', 'integrationType', 'localOrRemote',
    'version', 'licenseCode', 'commercialPermission', 'authType', 'dataBoundary',
    'estimatedCost', 'latency', 'qualityScore', 'reliabilityScore',
    'availabilityStatus', 'healthStatus', 'lastVerifiedAt', 'supportedWorkflows',
    'fitForLion', 'note',
  ];
  for (const c of listConnectors()) {
    for (const k of required) assert.ok(k in c, `${c.connectorId} 缺字段 ${k}`);
  }
});

test('字段取值在合法枚举内', () => {
  for (const c of listConnectors()) {
    assert.ok(['LOCAL', 'REMOTE'].includes(c.localOrRemote));
    assert.ok(['CLEAR', 'REVIEW_REQUIRED', 'PROHIBITED', 'UNVERIFIED'].includes(c.commercialPermission));
    assert.ok(['LOCAL_ONLY', 'LEAVES_MACHINE', 'UNKNOWN'].includes(c.dataBoundary));
    assert.ok(['AVAILABLE', 'UNAVAILABLE', 'NOT_TESTED'].includes(c.availabilityStatus));
    assert.ok(['HEALTHY', 'UNHEALTHY', 'UNKNOWN'].includes(c.healthStatus));
  }
});

test('未探测的连接器绝不标为健康或可用', () => {
  const untouched = listConnectors().filter((c) => !c.lastVerifiedAt);
  for (const c of untouched) {
    assert.equal(c.healthStatus, 'UNKNOWN');
  }
  // MCP / ComputerUse 现场确认未接通，明确 UNAVAILABLE。
  assert.equal(getConnector('mcp')?.availabilityStatus, 'UNAVAILABLE');
  assert.equal(getConnector('computer-use')?.availabilityStatus, 'UNAVAILABLE');
});

test('过滤按能力类型/接入方式/适合度工作', () => {
  assert.ok(listConnectors({ fit: 'HIGH' }).length > 0);
  assert.ok(listConnectors({ integrationType: 'CLI' }).every((c) => c.integrationType === 'CLI'));
  assert.ok(listConnectors({ capabilityType: 'ANIMATION' }).every((c) => c.capabilityType.includes('ANIMATION')));
});

test('健康合并只覆盖健康字段，且不臆造未提供的快照', () => {
  const recs = listConnectors();
  const merged = mergeHealth(recs, { ffmpeg: { available: true, healthy: true, at: '2026-11-28T00:00:00Z' } });
  const f = merged.find((c) => c.connectorId === 'ffmpeg')!;
  assert.equal(f.availabilityStatus, 'AVAILABLE');
  assert.equal(f.healthStatus, 'HEALTHY');
  assert.equal(f.licenseCode, 'LGPL-2.1-or-later'); // 静态事实不变
  const other = merged.find((c) => c.connectorId === 'whisperx')!;
  assert.equal(other.healthStatus, 'UNKNOWN'); // 未提供快照不臆造
});

test('默认启用候选排除商业受限与出机连接器', () => {
  const eligible = defaultEligible(listConnectors());
  for (const c of eligible) {
    assert.equal(c.commercialPermission, 'CLEAR');
    assert.notEqual(c.dataBoundary, 'LEAVES_MACHINE');
  }
  // DeepSeek 虽许可清晰但数据出机，不得默认启用。
  assert.ok(!eligible.some((c) => c.connectorId === 'deepseek'));
  // ComfyUI GPL 需法务，不得默认启用。
  assert.ok(!eligible.some((c) => c.connectorId === 'comfyui'));
});

test('连接器 ID 唯一', () => {
  const ids = listConnectors().map((c) => c.connectorId);
  assert.equal(new Set(ids).size, ids.length);
});
