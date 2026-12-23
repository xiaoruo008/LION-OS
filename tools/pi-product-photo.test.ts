import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { observePiProductPhoto } from '../apps/desktop/electron/pi-product-photo.ts';

test('PI uses project assets, requires an exact digest, and returns observations without approving the brand', async () => {
  const bytes = Buffer.from('fixture used only for the digest and ownership gate');
  const file = path.join(await mkdtemp(path.join(os.tmpdir(), 'lion-pi-')), 'photo.bin');
  await writeFile(file, bytes);
  const digest = createHash('sha256').update(bytes).digest('hex');
  const asset = { projectId:'project-a', kind:'image', role:'workbench_attachment', relPath:'photo.bin', digest };
  const invocation: string[] = [];
  const deps = { repo:{ getAsset:()=>asset }, assetPath:()=>file, worker:{ request:async (operation: string) => {
    invocation.push(operation);
    return { status:'OK', result:operation === 'vlm' ? { response:'Black frame with red markings.', model:'local-vision', device:'CPU' } : { texts:[] } };
  } } } as unknown as Parameters<typeof observePiProductPhoto>[2];
  await assert.rejects(observePiProductPhoto('project-b', 'photo', deps), /当前订单/);
  await writeFile(file, 'changed');
  await assert.rejects(observePiProductPhoto('project-a', 'photo', deps), /校验不一致/);
  assert.deepEqual(invocation, []);
  await writeFile(file, bytes);
  const result = await observePiProductPhoto('project-a', 'photo', deps);
  assert.deepEqual(invocation, ['vlm','ocr']);
  assert.equal(result.ok, true);
  assert.equal(result.sha256, digest);
  assert.equal(result.brandIdentity, 'UNCONFIRMED');
  assert.equal(result.verified, false);
});
