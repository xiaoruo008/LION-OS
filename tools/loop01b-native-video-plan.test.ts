import assert from 'node:assert/strict';
import test from 'node:test';
import type { AnalysisRow, AssetRow, ProductTruthRow, ShotRow } from '../packages/core/src/ipc/contract.ts';
import { compileVideoPlan } from '../apps/desktop/electron/native-video-plan.ts';

const timestamp = '2026-12-06T00:00:00.000Z';
const truth: ProductTruthRow = {
  projectId: 'project', skuId: 'sku', skuCode: 'GMB100', name: 'GMB100', category: null,
  market: null, language: 'en', attributes: {}, coreSellingPoints: ['Pull start'], forbiddenClaims: ['M3'],
  dimensionNote: null, materialNote: null, provenance: 'TEST_FIXTURE', verified: true,
  createdAt: timestamp, updatedAt: timestamp,
};
const asset: Omit<AssetRow, 'assetId' | 'kind' | 'relPath' | 'durationMs'> = {
  projectId: 'project', skuId: 'sku', role: null, digest: '', bytes: 1, width: null, height: null, createdAt: timestamp,
};
const assets: AssetRow[] = [
  { ...asset, assetId: 'approved-video', kind: 'video', relPath: 'video.mp4', durationMs: 4000 },
  { ...asset, assetId: 'approved-photo', kind: 'image', relPath: 'photo.jpg', durationMs: null },
];
const referenceShot: ShotRow = {
  shotId: 'ref-shot-1', idx: 1, startMs: 0, endMs: 2000, shotType: null, visualDesc: null, cameraMotion: null,
  creatorAction: null, productAction: null, productVisibility: null, onScreenText: null, spokenDialogue: null,
  audioNote: null, hookRole: null, emotionalTone: null, transition: null, frameRef: null,
};
const reference: AnalysisRow = {
  analysisId: 'analysis', refId: 'reference', modelId: 'test', createdAt: timestamp,
  durationMs: 4000, shotCount: 2, hookText: null, summary: {},
  shots: [referenceShot, { ...referenceShot, shotId: 'ref-shot-2', idx: 2, startMs: 2000, endMs: 4000 }],
};
const valid = [
  { asset: 1, referenceShot: 2, seconds: 2.25, caption: 'Pull start' },
  { asset: 2, referenceShot: 1, seconds: 2, caption: 'GMB100' },
];

test('the Hermes plan controls shot order, source mapping, timing, and captions', () => {
  const result = compileVideoPlan(JSON.stringify({ clips: valid }), assets, reference, truth, 'task');
  assert.equal(result.doc.durationMs, 4250);
  assert.deepEqual(result.doc.clips.map((clip) => [clip.assetId, clip.startMs, clip.durationMs]), [
    ['approved-video', 0, 2250], ['approved-photo', 2250, 2000],
  ]);
  assert.deepEqual(result.cues.map((cue) => [cue.startMs, cue.endMs, cue.text]), [
    [0, 2250, 'Pull start'], [2250, 4250, 'GMB100'],
  ]);
});

test('out-of-scope assets, reference frames, and claims are rejected before rendering', () => {
  for (const edit of [
    { asset: 3 }, { referenceShot: 3 }, { seconds: 5 }, { caption: '40 mph' },
  ]) {
    assert.throws(() =>
      compileVideoPlan(JSON.stringify({ clips: [{ ...valid[0], ...edit }, valid[1]] }), assets, reference, truth, 'task'));
  }
});
