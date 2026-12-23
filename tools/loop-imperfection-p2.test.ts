/** LOOP-IMPERFECTION-01 P2/K：项目空间分类测试 —— 测试数据不进客户工作区，历史数据不删除。 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  classifyProject, defaultCustomerProject, classifyForDisplay, spaceLabel,
} from '../apps/desktop/src/project-classify.ts';

const SAMPLES = [
  { projectId: 'a', name: 'LOOP30_TEST_b7e6793c', status: 'ACTIVE', customerId: null },
  { projectId: 'b', name: 'INTERNAL_TEST_UGC_001', status: 'ACTIVE', customerId: null },
  { projectId: 'c', name: 'LION E2E Eyewear 15s', status: 'ACTIVE', customerId: null },
  { projectId: 'd', name: '客户A 秋季上新', status: 'ACTIVE', customerId: 'cus_real_a' },
  { projectId: 'e', name: '老项目', status: 'ARCHIVED', customerId: 'cus_real_a' },
  { projectId: 'f', name: '内部历史', status: 'ACTIVE', customerId: 'cus_internal_legacy' },
];

test('测试项目被识别为内部测试', () => {
  assert.equal(classifyProject(SAMPLES[0]!), 'INTERNAL_TEST');
  assert.equal(classifyProject(SAMPLES[1]!), 'INTERNAL_TEST');
  assert.equal(classifyProject(SAMPLES[2]!), 'INTERNAL_TEST');
});

test('内部历史客户项目归为内部测试', () => {
  assert.equal(classifyProject(SAMPLES[5]!), 'INTERNAL_TEST');
});

test('归档项目归为 HISTORICAL，真实客户项目归为 CUSTOMER', () => {
  assert.equal(classifyProject(SAMPLES[4]!), 'HISTORICAL');
  assert.equal(classifyProject(SAMPLES[3]!), 'CUSTOMER');
});

test('客户工作区默认只选真实客户项目', () => {
  const def = defaultCustomerProject(SAMPLES);
  assert.equal(def?.projectId, 'd');
  assert.equal(defaultCustomerProject(SAMPLES.slice(0, 3)), null, '全是测试数据时走空状态');
});

test('客户下拉默认不含测试/历史，开启内部空间后全部可见并带标签', () => {
  assert.deepEqual(classifyForDisplay(SAMPLES, false).map((x) => x.project.projectId), ['d']);
  assert.equal(classifyForDisplay(SAMPLES, true).length, SAMPLES.length, '内部空间不删除任何历史');
  assert.equal(spaceLabel('INTERNAL_TEST', 'zh'), '内部测试');
});
