/** LOOP26.1 ComfyUI Adapter 的确定性单测（零网络、零费用）。 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { imageIntentKey, LOCAL_COST_CNY, COMFYUI_IMAGE_MODEL, COMFYUI_MODEL_LICENSE } from '../apps/desktop/electron/comfyui.ts';

test('图片意图键：同一意图稳定复现', () => {
  const a = imageIntentKey({ projectId: 'p1', prompt: 'a bike', ratio: '9:16', seed: 42, workflowVersion: 'v1' });
  const b = imageIntentKey({ projectId: 'p1', prompt: 'a bike', ratio: '9:16', seed: 42, workflowVersion: 'v1' });
  assert.equal(a, b);
  assert.equal(a.length, 32);
});

test('图片意图键：空白归一，不因空格换行产生新意图', () => {
  const a = imageIntentKey({ projectId: 'p1', prompt: 'a  bike', ratio: '9:16', seed: null, workflowVersion: 'v1' });
  const b = imageIntentKey({ projectId: 'p1', prompt: 'a bike', ratio: '9:16', seed: null, workflowVersion: 'v1' });
  assert.equal(a, b);
});

test('图片意图键：改 prompt / 画幅 / 创作方向 / 工作流版本都换键', () => {
  const base = { projectId: 'p1', prompt: 'a bike', ratio: '9:16' as const, seed: 42, workflowVersion: 'v1' };
  const k = imageIntentKey(base);
  assert.notEqual(k, imageIntentKey({ ...base, prompt: 'a red bike' }));
  assert.notEqual(k, imageIntentKey({ ...base, ratio: '1:1' }));
  assert.notEqual(k, imageIntentKey({ ...base, creativeDirection: '真人感 UGC' }));
  assert.notEqual(k, imageIntentKey({ ...base, workflowVersion: 'v2' }));
});

test('本地推理费用恒为 0，模型与许可证可追溯', () => {
  assert.equal(LOCAL_COST_CNY, 0);
  assert.equal(COMFYUI_IMAGE_MODEL, 'v1-5-pruned-emaonly.safetensors');
  assert.equal(COMFYUI_MODEL_LICENSE, 'CreativeML OpenRAIL-M');
});
