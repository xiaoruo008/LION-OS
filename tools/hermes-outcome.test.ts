import test from 'node:test';
import assert from 'node:assert/strict';
import { isCapabilityRefusal, verifiedVideoFinish } from '../apps/desktop/electron/hermes-outcome.ts';

test('a production refusal is not presented as completed work', () => {
  assert.equal(isCapabilityRefusal('I cannot execute the creative production. The tools do not support video editing.'), true);
  assert.equal(isCapabilityRefusal('当前不能制作视频，缺少授权。'), true);
  assert.equal(isCapabilityRefusal('The verified clip was rendered and registered.'), false);
});

test('production completion requires an actual registered project asset and export', () => {
  assert.equal(verifiedVideoFinish([], () => true), false);
  assert.equal(verifiedVideoFinish([{tool:'lion_video_finish',result:{assetId:'a'}}], () => true), false);
  assert.equal(verifiedVideoFinish([{tool:'lion_video_finish',result:{assetId:'a',exportId:'e'}}], () => false), false);
  assert.equal(verifiedVideoFinish([{tool:'lion_video_finish',result:{assetId:'a',exportId:'e'}}], id => id === 'a'), true);
});
