/**
 * PHASE3-4 测试：镜头三类分流 + 通用研究参数化 + 版权边界。
 * 不发起真实网络请求、不付费、不下载受版权保护素材。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { classifyShot, classifyShots, summarizeShotPlan } from '../apps/desktop/electron/shot-classifier.ts';
import { sourceStatuses, type SearchRequest } from '../apps/desktop/electron/sources.ts';
import fs from 'node:fs';
import path from 'node:path';

test('镜头分流：已有素材优先复用', () => {
  const r = classifyShot({ shotId: 's1', description: '产品外观', hasCustomerAsset: true, assetId: 'as_x' });
  assert.equal(r.source, 'EXISTING_ASSET');
  assert.equal(r.confidence, 'HIGH');
});

test('镜头分流：真实产品细节必须实拍', () => {
  const r = classifyShot({ shotId: 's2', description: '展示材质纹理与接口细节' });
  assert.equal(r.source, 'CUSTOMER_SHOOT');
  assert.equal(r.confidence, 'HIGH');
  assert.match(r.reason, /事实/);
});

test('镜头分流：抽象背景可 AI 生成', () => {
  const r = classifyShot({ shotId: 's3', description: '渐变天空与光效粒子空镜' });
  assert.equal(r.source, 'AI_GENERATED');
  assert.equal(r.requiresHuman, false);
});

test('镜头分流：未知描述默认低置信并要求人工确认，不自动 VERIFIED', () => {
  const r = classifyShot({ shotId: 's4', description: '某个无法判断的画面' });
  assert.equal(r.source, 'AI_GENERATED');
  assert.equal(r.confidence, 'LOW');
  assert.equal(r.requiresHuman, true);
});

test('镜头分流汇总覆盖三类', () => {
  const shots = classifyShots([
    { shotId: 'a', description: '产品材质特写' },
    { shotId: 'b', description: '抽象光效背景' },
    { shotId: 'c', description: '已有素材', assetId: 'as_1' },
    { shotId: 'd', description: '无法判断' },
  ]);
  const s = summarizeShotPlan(shots);
  assert.equal(s.total, 4);
  assert.equal(s.bySource.CUSTOMER_SHOOT, 1);
  assert.equal(s.bySource.AI_GENERATED, 2);
  assert.equal(s.bySource.EXISTING_ASSET, 1);
  assert.equal(s.needsHuman, 1);
});

test('通用研究参数化：query/region/language 全由调用方提供，无行业绑定', () => {
  const req: SearchRequest = { query: '任意品类 开箱', region: 'US', language: 'en', limit: 10, adStatus: 'ORGANIC' };
  assert.equal(req.query, '任意品类 开箱');
  assert.equal(req.region, 'US');
  // 与研究模块同源断言：源码不含任何单一行业词
  const src = fs.readFileSync(path.join(import.meta.dirname ?? path.dirname(new URL(import.meta.url).pathname), '../apps/desktop/electron/sources.ts'), 'utf8');
  for (const word of ['FRP', 'GMB100', '摩托车', 'motorcycle', 'eyewear', '眼镜']) {
    assert.equal(src.toLowerCase().includes(word.toLowerCase()), false, `研究模块不应绑定行业：${word}`);
  }
});

test('研究源声明只读公开数据，不声明登录/绕过能力', () => {
  const statuses = sourceStatuses();
  assert.ok(statuses.length > 0);
  for (const s of statuses) {
    assert.ok(typeof s.sourceId === 'string' && typeof s.label === 'string');
    assert.ok(typeof s.limitation === 'string' && s.limitation.length > 0, `${s.sourceId} 必须声明限制`);
    assert.ok(
      ['AUTH_REQUIRED', 'AUTHORIZED', 'NOT_SUPPORTED', 'DEGRADED'].includes(s.auth),
      `${s.sourceId} 认证状态必须是枚举值`,
    );
  }
});
