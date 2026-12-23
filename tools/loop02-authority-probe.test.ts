import test from 'node:test';
import assert from 'node:assert/strict';
import {
  probeHermesSync, probeHermesAsync, type ProbeDeps,
} from '../apps/desktop/electron/authority-probe-service.ts';

function deps(overrides: Partial<ProbeDeps> = {}): ProbeDeps {
  return {
    env: {},
    pathExists: () => false,
    exec: () => { throw new Error('ENOENT'); },
    httpReachable: async () => false,
    ...overrides,
  };
}

test('LOOP02-A1 无 CLI 无配置 → UNAVAILABLE，不伪造 REACHABLE', () => {
  const r = probeHermesSync(deps());
  assert.equal(r.availability, 'UNAVAILABLE');
  assert.equal(r.adapter, 'NONE');
  assert.equal(r.agentExecution, 'BLOCKED');
  assert.equal(r.secondAuthorityCreated, false);
  assert.equal(r.selectedAuthority, null);
  assert.ok(r.evidence.some((e) => e.includes('CLI 未安装')));
  assert.ok(r.detail.includes('不创建第二套 Agent Authority'));
});

test('LOOP02-A2 有 CLI 无端点 → 仍 UNAVAILABLE，agentExecution 不启用', () => {
  const r = probeHermesSync(deps({
    exec: (cmd, args) => (cmd === 'where' && args[0] === 'hermes' ? 'C:\\tools\\hermes.exe' : ''),
  }));
  assert.equal(r.adapter, 'HERMES_CLI');
  assert.equal(r.availability, 'UNAVAILABLE');
  assert.equal(r.agentExecution, 'BLOCKED');
});

test('LOOP02-A2b installed per-user Hermes CLI is discovered read-only', () => {
  const installed = 'X:\\TestProfile\\AppData\\Local\\hermes\\bin\\hermes.exe';
  const r = probeHermesSync(deps({
    env: { LOCALAPPDATA: 'X:\\TestProfile\\AppData\\Local' },
    pathExists: (p) => p === installed,
  }));
  assert.equal(r.adapter, 'HERMES_CLI');
  assert.equal(r.availability, 'UNAVAILABLE');
  assert.equal(r.agentExecution, 'BLOCKED');
  assert.equal(r.selectedAuthority, 'HERMES');
  assert.ok(r.evidence.some((e) => e.includes(installed)));
});

test('LOOP02-A3 端点+凭证齐备 → UNKNOWN，必须异步探测后才可变更', () => {
  const r = probeHermesSync(deps({
    env: { LION_HERMES_ENDPOINT: 'http://127.0.0.1:8765', LION_HERMES_TOKEN: 'dummy-for-test' },
  }));
  assert.equal(r.availability, 'UNKNOWN');
  assert.equal(r.selectedAuthority, 'HERMES');
  assert.equal(r.agentExecution, 'BLOCKED');
  assert.ok(r.evidence.some((e) => e.includes('值未读取/未回显')));
  assert.ok(!JSON.stringify(r).includes('dummy-for-test'), '凭证值不得出现在探测结果');
});

test('LOOP02-A4 非法端点不进入探测', () => {
  const r = probeHermesSync(deps({
    env: { LION_HERMES_ENDPOINT: 'ftp://evil', LION_HERMES_TOKEN: 'x' },
  }));
  assert.equal(r.availability, 'UNAVAILABLE');
  assert.equal(r.selectedAuthority, null);
});

test('LOOP02-A5 异步探测失败 → UNAVAILABLE，不假设可用', async () => {
  const sync = probeHermesSync(deps({
    env: { LION_HERMES_ENDPOINT: 'http://127.0.0.1:8765', LION_HERMES_TOKEN: 'x' },
  }));
  const r = await probeHermesAsync(sync, deps({
    env: { LION_HERMES_ENDPOINT: 'http://127.0.0.1:8765', LION_HERMES_TOKEN: 'x' },
    httpReachable: async () => false,
  }));
  assert.equal(r.availability, 'UNAVAILABLE');
  assert.ok(r.evidence.some((e) => e.includes('探测失败')));
});

test('LOOP02-A6 异步探测通过 → REACHABLE，但 agentExecution 仍需能力验证', async () => {
  const env = { LION_HERMES_ENDPOINT: 'http://127.0.0.1:8765', LION_HERMES_TOKEN: 'x' };
  const sync = probeHermesSync(deps({ env }));
  const r = await probeHermesAsync(sync, deps({ env, httpReachable: async () => true }));
  assert.equal(r.availability, 'REACHABLE');
  assert.equal(r.agentExecution, 'BLOCKED');
  assert.equal(r.capabilities.agentExecution, false);
});

test('LOOP02-A7 探测异常 → UNAVAILABLE 且带人话原因', async () => {
  const env = { LION_HERMES_ENDPOINT: 'http://127.0.0.1:8765', LION_HERMES_TOKEN: 'x' };
  const sync = probeHermesSync(deps({ env }));
  const r = await probeHermesAsync(sync, deps({
    env,
    httpReachable: async () => { throw new Error('ECONNREFUSED'); },
  }));
  assert.equal(r.availability, 'UNAVAILABLE');
  assert.ok(r.detail.includes('ECONNREFUSED'));
});
