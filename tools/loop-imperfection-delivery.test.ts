/** LOOP-IMPERFECTION-01 · P4 交付目录真实复制测试 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildDelivery, DELIVERY_FOLDERS } from '../apps/desktop/electron/listing-delivery-service.ts';

test('P4: 交付目录创建 9 个分类文件夹并写入清单', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'lion-delivery-'));
  try {
    const result = await buildDelivery(tmp, '客户A', '品牌B', '商品C', []);
    assert.equal(result.folders.length, 9);
    for (const folder of DELIVERY_FOLDERS) {
      assert.ok(fs.existsSync(path.join(result.root, folder)), `${folder} 未创建`);
    }
    assert.ok(fs.existsSync(result.manifestPath));
    const manifest = JSON.parse(fs.readFileSync(result.manifestPath, 'utf-8')) as {
      written: unknown[]; missing: unknown[];
    };
    assert.equal(manifest.written.length, 0);
    assert.equal(manifest.missing.length, 0);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('P4: 真实存在的资产被复制到对应交付位，文件名不含内部ID', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'lion-delivery-'));
  try {
    const source = path.join(tmp, 'as_temp123.png');
    fs.writeFileSync(source, Buffer.from('fake-but-real-bytes'));
    const result = await buildDelivery(tmp, '客户', '品牌', '商品', [
      { assetId: 'as_temp123', slotId: 'listing-01', group: 'LISTING', absPath: source, ext: 'png', digest: 'abc' },
      { assetId: 'as_temp456', slotId: 'aplus-04', group: 'APLUS', absPath: path.join(tmp, 'missing.png'), ext: 'png', digest: 'def' },
    ]);
    assert.equal(result.written.length, 1);
    assert.equal(result.written[0]?.slotId, 'listing-01');
    assert.equal(result.written[0]?.relPath, '04_Listing_Images/listing-01.png');
    assert.deepEqual(result.missing, ['aplus-04']);
    assert.ok(fs.existsSync(path.join(result.root, '04_Listing_Images', 'listing-01.png')));
    const manifest = JSON.parse(fs.readFileSync(result.manifestPath, 'utf-8')) as {
      note: string; missing: readonly string[];
    };
    assert.match(manifest.note, /MISSING/);
    assert.deepEqual(manifest.missing, ['aplus-04']);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('P4: 交付路径清洗非法字符，不产生目录穿越', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'lion-delivery-'));
  try {
    const result = await buildDelivery(tmp, '../evil', 'a/b', 'c:d', []);
    assert.ok(!result.root.includes('..'));
    assert.ok(result.root.startsWith(tmp));
    assert.ok(fs.existsSync(result.root));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
