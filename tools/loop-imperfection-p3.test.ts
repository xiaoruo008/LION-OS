/** LOOP-IMPERFECTION-01 P3：场景由商品类目驱动，去除摩托车/车库硬编码。 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { scenesForCategory } from '../apps/desktop/src/product-scenes.ts';

test('无类目时用通用电商场景，不含车库/户外硬编码', () => {
  const s = scenesForCategory(null);
  assert.ok(s.length >= 3);
  assert.ok(!s.some((x) => /车库|户外|摩托/.test(x.label + x.hint)));
});

test('服饰类目给出上身/面料场景', () => {
  const s = scenesForCategory('女装 / 连衣裙');
  assert.ok(s.some((x) => /上身/.test(x.label)));
  assert.ok(s.some((x) => /面料/.test(x.label)));
});

test('数码类目给出桌面/接口场景', () => {
  const s = scenesForCategory('3C 数码配件');
  assert.ok(s.some((x) => /桌面/.test(x.label)));
});

test('未知类目回退通用场景，不抛错', () => {
  const s = scenesForCategory('某个没见过的冷门类目');
  assert.ok(s.length >= 3);
  assert.ok(!s.some((x) => /车库|摩托/.test(x.label + x.hint)));
});

test('场景中立：任何类目都不出现具体商品名', () => {
  const all = [
    ...scenesForCategory(null), ...scenesForCategory('服饰'), ...scenesForCategory('家居'),
    ...scenesForCategory('电子'), ...scenesForCategory('美妆'), ...scenesForCategory('其他'),
  ];
  assert.ok(!all.some((x) => /GMB100|座垫|车架|越野粗胎|摩托车/i.test(x.label + x.hint)));
});
