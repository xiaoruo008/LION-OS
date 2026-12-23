/** PHASE6 圈画几何纯函数单测（确定性，无 DOM）。 */
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  toNormalized, toPixels, normalizedRect, isDegenerate,
  secondsToFrame, frameToSeconds, frameInRange,
} from '../apps/desktop/src/annotation-geometry.ts';

test('像素→归一化→像素可逆且钳制越界', () => {
  const n = toNormalized({ x: 50, y: 100 }, 200, 400);
  assert.deepEqual(n, { x: 0.25, y: 0.25 });
  const p = toPixels(n, 200, 400);
  assert.deepEqual(p, { x: 50, y: 100 });
  assert.deepEqual(toNormalized({ x: -10, y: 999 }, 200, 400), { x: 0, y: 1 });
  assert.deepEqual(toNormalized({ x: 5, y: 5 }, 0, 0), { x: 0, y: 0 });
});

test('反向拖拽也生成正的 w/h', () => {
  const r = normalizedRect({ x: 0.8, y: 0.7 }, { x: 0.2, y: 0.3 });
  assert.ok(Math.abs(r.x - 0.2) < 1e-9);
  assert.ok(Math.abs(r.y - 0.3) < 1e-9);
  assert.ok(Math.abs(r.w - 0.6) < 1e-9);
  assert.ok(Math.abs(r.h - 0.4) < 1e-9);
});

test('退化矩形被识别', () => {
  assert.equal(isDegenerate({ x: 0, y: 0, w: 0.001, h: 0.5 }), true);
  assert.equal(isDegenerate({ x: 0, y: 0, w: 0.2, h: 0.2 }), false);
});

test('帧号换算确定且非法输入返回 0', () => {
  assert.equal(secondsToFrame(1.5, 30), 45);
  assert.equal(frameToSeconds(45, 30), 1.5);
  assert.equal(secondsToFrame(1, 0), 0);
  assert.equal(secondsToFrame(-1, 30), 0);
  assert.equal(frameToSeconds(10, -1), 0);
});

test('帧区间闭区间判断', () => {
  assert.equal(frameInRange(30, 30, 45), true);
  assert.equal(frameInRange(45, 30, 45), true);
  assert.equal(frameInRange(29, 30, 45), false);
  assert.equal(frameInRange(46, 30, 45), false);
});
