/**
 * ADR-002 契约验证。
 *
 * 目的不是"跑通代码"，而是**证明架构禁令被执行**：
 *   - NullAuthorityAdapter 不会假装有 Authority
 *   - 没有本地任务队列
 *   - Works 边界守卫真的会拦下任务类字段
 *
 * 运行：node --experimental-strip-types --test tools/verify-authority-contract.test.ts
 * 零外部依赖，不联网。
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  AuthorityError,
  AuthorityAvailabilityMonitor,
  NullAuthorityAdapter,
  WorksBoundaryViolation,
  assertAssetOnly,
  assertDigest,
  assertRelativePath,
  scanForAuthorityFields,
  type AssetRecord,
  type IntentDraft,
  type TaskAuthorityPort,
  type HealthReport,
} from '../packages/core/src/index.ts';

// ---------------------------------------------------------------------------
// 1. NullAuthorityAdapter 的诚实性
// ---------------------------------------------------------------------------

test('NullAuthorityAdapter: 所有能力均为 false', () => {
  const caps = new NullAuthorityAdapter().capabilities();
  const truthy = Object.entries(caps).filter(([, v]) => v !== false);
  assert.deepEqual(truthy, [], `不应有任何能力为 true，实际：${JSON.stringify(caps)}`);
});

test('NullAuthorityAdapter: health 报告不可用并给出明确原因', async () => {
  const health = await new NullAuthorityAdapter().health();
  assert.equal(health.available, false);
  assert.match(health.detail, /未选定任务 Authority/);
});

test('NullAuthorityAdapter: submit 抛出 AUTHORITY_UNAVAILABLE，不排队', async () => {
  const adapter = new NullAuthorityAdapter();
  const goal = {
    workId: 'LION-EYE-001',
    intentId: 'intent-1',
    projectId: 'proj-1',
    goal: 'produce 15s ad',
    constraints: [],
    acceptanceCriteria: [],
  };

  for (let i = 0; i < 2; i += 1) {
    await assert.rejects(
      () => adapter.submit(goal),
      (err: unknown) => {
        assert.ok(err instanceof AuthorityError);
        assert.equal(err.code, 'AUTHORITY_UNAVAILABLE');
        return true;
      },
    );
  }
});

test('NullAuthorityAdapter: 不存在本地队列或隐藏缓冲', () => {
  const adapter = new NullAuthorityAdapter();
  const own = Object.getOwnPropertyNames(adapter).map((n) => n.toLowerCase());
  const forbidden = ['queue', 'pending', 'buffer', 'enqueue', 'dequeue', 'jobs', 'tasks'];
  const hits = own.filter((n) => forbidden.some((f) => n.includes(f)));
  assert.deepEqual(hits, [], `适配器不应持有任何队列类成员，实际：${hits.join(',')}`);
});

test('NullAuthorityAdapter: events 在无能力时报 CAPABILITY_MISSING', async () => {
  await assert.rejects(
    () => new NullAuthorityAdapter().events(null),
    (err: unknown) => {
      assert.ok(err instanceof AuthorityError);
      assert.equal(err.code, 'CAPABILITY_MISSING');
      return true;
    },
  );
});

// ---------------------------------------------------------------------------
// 2. 可用性监视器（LION OS 内部唯一状态机）
// ---------------------------------------------------------------------------

test('监视器: 未达阈值不误报，达到阈值才判不可用', async () => {
  const monitor = new AuthorityAvailabilityMonitor(new NullAuthorityAdapter(), {
    failureThreshold: 3,
    now: () => 0,
    stamp: () => '1970-01-01T00:00:00.000Z',
  });

  assert.equal(monitor.getState(), 'UNKNOWN');

  await monitor.probeOnce();
  assert.equal(monitor.getState(), 'UNKNOWN', '单次失败不应立刻判 UNAVAILABLE');

  await monitor.probeOnce();
  assert.equal(monitor.getState(), 'UNKNOWN');

  await monitor.probeOnce();
  assert.equal(monitor.getState(), 'UNAVAILABLE', '连续 3 次失败应判 UNAVAILABLE');

  assert.equal(monitor.getHistory().length, 1, '只应记录一次状态跃迁');
  const first = monitor.getHistory()[0];
  assert.ok(first, '应当存在一条跃迁记录');
  assert.equal(first.from, 'UNKNOWN');
  assert.equal(first.to, 'UNAVAILABLE');
});

test('监视器: REACHABLE 下容忍单次抖动，恢复后清零计数', async () => {
  let available = true;
  const flaky: TaskAuthorityPort = {
    capabilities: () => new NullAuthorityAdapter().capabilities(),
    health: async (): Promise<HealthReport> => ({
      available,
      latencyMs: 1,
      version: 'fake-1',
      detail: available ? 'ok' : 'down',
    }),
    submit: async () => {
      throw new Error('not used');
    },
    status: async () => {
      throw new Error('not used');
    },
    cancel: async () => {
      throw new Error('not used');
    },
    result: async () => {
      throw new Error('not used');
    },
    events: async () => {
      throw new Error('not used');
    },
    approve: async () => {
      throw new Error('not used');
    },
  };

  const monitor = new AuthorityAvailabilityMonitor(flaky, {
    failureThreshold: 3,
    now: () => 0,
    stamp: () => '1970-01-01T00:00:00.000Z',
  });

  await monitor.probeOnce();
  assert.equal(monitor.getState(), 'REACHABLE');

  available = false;
  await monitor.probeOnce();
  await monitor.probeOnce();
  assert.equal(monitor.getState(), 'REACHABLE', '两次失败仍在容忍范围内');

  await monitor.probeOnce();
  assert.equal(monitor.getState(), 'UNAVAILABLE');

  available = true;
  await monitor.probeOnce();
  assert.equal(monitor.getState(), 'REACHABLE', '恢复后应回到 REACHABLE');
});

test('监视器: 文案必须点明"未选定 Authority"，不得含糊', async () => {
  const monitor = new AuthorityAvailabilityMonitor(new NullAuthorityAdapter(), {
    failureThreshold: 1,
    now: () => 0,
    stamp: () => '1970-01-01T00:00:00.000Z',
  });

  // 探测前：只允许说"正在确认"，不允许暗示已连接
  assert.match(monitor.describe(), /正在确认/);
  assert.doesNotMatch(monitor.describe(), /已连接/);

  // 探测后：必须明确点出"未选定任务 Authority"
  await monitor.probeOnce();
  assert.match(monitor.describe(), /未选定任务 Authority/);
});

// ---------------------------------------------------------------------------
// 3. Works 边界守卫
// ---------------------------------------------------------------------------

const validAsset: AssetRecord = {
  assetId: 'asset-1',
  workId: 'LION-EYE-001',
  kind: 'image',
  digest: `sha256-${'a'.repeat(64)}`,
  relPath: 'works/LION-EYE-001/assets/frame-01.png',
  bytes: 1024,
  createdAt: '2026-11-21T00:00:00.000Z',
  tags: ['hero'],
  trace: { authorityTaskId: 'task-abc', producedAt: '2026-11-21T00:00:00.000Z' },
};

test('守卫: 合法资产记录通过', () => {
  assert.deepEqual(scanForAuthorityFields(validAsset), []);
  assert.equal(assertAssetOnly(validAsset), validAsset);
});

test('守卫: 溯源外键 authorityTaskId 被允许', () => {
  const findings = scanForAuthorityFields({ trace: { authorityTaskId: 't-1' } });
  assert.deepEqual(findings, []);
});

test('守卫: taskStatus 被拦下，且路径精确', () => {
  const bad = { ...validAsset, taskStatus: 'RUNNING' } as unknown;
  assert.throws(
    () => assertAssetOnly(bad),
    (err: unknown) => {
      assert.ok(err instanceof WorksBoundaryViolation);
      assert.equal(err.findings.length, 1);
      const f = err.findings[0];
      assert.ok(f, '应当至少有一条 finding');
      assert.equal(f.key, 'taskStatus');
      assert.equal(f.path, '$');
      return true;
    },
  );
});

test('守卫: 嵌套结构中的 status 也能被抓到（大小写与分隔符无关）', () => {
  const project = {
    projectId: 'p-1',
    clips: [{ clipId: 'c-1', queue_position: 3 }],
  };
  const findings = scanForAuthorityFields(project, 'timeline');
  assert.equal(findings.length, 1);
  const hit = findings[0];
  assert.ok(hit, '应当命中一条违规');
  assert.equal(hit.path, 'timeline.clips[0]');
  assert.match(hit.reason, /队列/);
});

test('守卫: 重试/心跳/审批字段全部拦截', () => {
  const bad = {
    retryCount: 1,
    heartbeatAt: 'x',
    approvalStatus: 'PENDING',
    assignedAgent: 'claude',
    gateId: 'G-1',
  };
  const findings = scanForAuthorityFields(bad);
  assert.equal(findings.length, 5);
});

test('守卫: 相对路径与 digest 格式强制', () => {
  assert.equal(assertRelativePath('works/a/b.png'), 'works/a/b.png');
  assert.throws(() => assertRelativePath('C:\\abs\\b.png'));
  assert.throws(() => assertRelativePath('/abs/b.png'));
  assert.throws(() => assertRelativePath('../escape/b.png'));

  const good = `sha256-${'b'.repeat(64)}`;
  assert.equal(assertDigest(good), good);
  assert.throws(() => assertDigest('md5-123'));
  assert.throws(() => assertDigest(`sha256-${'z'.repeat(64)}`));
});

// ---------------------------------------------------------------------------
// 4. 草稿不是任务
// ---------------------------------------------------------------------------

test('IntentDraft: 未提交时不含任何任务身份', () => {
  const draft: IntentDraft = {
    intentId: 'intent-1',
    workId: 'LION-EYE-001',
    text: '做一条 15 秒尼日利亚 TikTok 广告',
    createdAt: '2026-11-21T00:00:00.000Z',
  };
  assert.equal(draft.submittedAuthorityTaskId, undefined);
  assert.deepEqual(scanForAuthorityFields(draft), [], '草稿里也不允许出现状态类字段');
});

// ---------------------------------------------------------------------------
// 5. 定时器注入：健康探测节拍可测，且不依赖真实时间
// ---------------------------------------------------------------------------

test('监视器: 注入定时器后 start/stop 不残留真实定时器', async () => {
  const calls: Array<{ cb: () => void; ms: number }> = [];
  const cleared: unknown[] = [];
  const handle = { fake: true };

  const monitor = new AuthorityAvailabilityMonitor(new NullAuthorityAdapter(), {
    failureThreshold: 1,
    now: () => 0,
    stamp: () => '1970-01-01T00:00:00.000Z',
    timers: {
      set: (cb, ms) => {
        calls.push({ cb, ms });
        return handle;
      },
      clear: (h) => {
        cleared.push(h);
      },
    },
  });

  const stop = monitor.start(1000);
  assert.equal(calls.length, 1);
  const registration = calls[0];
  assert.ok(registration, '应当注册一个定时器');
  assert.equal(registration.ms, 1000);

  // 手动驱动节拍：应当触发一次健康探测并推进到 UNAVAILABLE（阈值=1）
  registration.cb();
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(monitor.getState(), 'UNAVAILABLE');

  stop();
  assert.deepEqual(cleared, [handle], 'stop 必须清理注入的定时器');
});

test('监视器: start 幂等，不会叠加多个定时器', () => {
  const calls: number[] = [];
  const monitor = new AuthorityAvailabilityMonitor(new NullAuthorityAdapter(), {
    timers: { set: (_cb, ms) => (calls.push(ms), {}), clear: () => {} },
  });
  monitor.start(500);
  monitor.start(500);
  assert.equal(calls.length, 1);
  monitor.stop();
});
