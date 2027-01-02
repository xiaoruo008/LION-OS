import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { boundPhoto } from '../apps/desktop/electron/comfyui.ts';
import { confirmCandidate, toCandidateFact } from '../apps/desktop/electron/product-intelligence.ts';
import { ProductIntelligenceRepo } from '../apps/desktop/electron/product-intelligence-repo.ts';
import { openWorksDb } from '../apps/desktop/electron/works-db.ts';

// Only the unquoted synthetic fixture is supported. Production CSV parsing is unverified.
function importFixture(dbPath: string, csv = readFileSync(new URL('./fixtures/product-identity.csv', import.meta.url), 'utf8')) {
  const [header, ...rows] = csv.trimEnd().split(/\r?\n/);
  assert.equal(header, 'importBatchId,sourceRowId,store,productId,variantId,sellerSku');
  const db = openWorksDb({ dbPath });
  try {
    const repo = new ProductIntelligenceRepo(db);
    for (const row of rows) {
      const fields = row.split(',');
      assert.equal(fields.length, 6);
      const [batch, rowId, tenantId, productId, variantId, sellerSku] = fields;
      assert.ok(batch && rowId && tenantId && productId && variantId && sellerSku, 'all fixture columns must be present');
      const candidate = toCandidateFact({
        tenantId, productId, variantId, attributeKey: 'seller_sku', attributeValue: sellerSku,
        sourceType: 'OWN_LISTING', sourceReference: JSON.stringify([batch, rowId]),
        extractionMethod: 'fixture', confidence: 1,
      });
      repo.upsertFact(confirmCandidate(candidate, 'CONFIRM', {
        factId: `sku-${productId}`, approvedBy: 'fixture', now: '2026-12-01T00:00:00Z',
      }));
    }
  } finally {
    db.close();
  }
}

function reloadIdentities(dbPath: string) {
  const db = openWorksDb({ dbPath });
  try {
    const repo = new ProductIntelligenceRepo(db);
    // Discover scopes from the reopened fixture database, in a different order from the CSV.
    const scopes = db.raw.prepare(
      'SELECT tenant_id, product_id, variant_id FROM product_fact ORDER BY product_id',
    ).all();
    return scopes.map(({ tenant_id, product_id, variant_id }) => {
      const saved = repo.listFacts({
        tenantId: String(tenant_id), productId: String(product_id), variantId: String(variant_id),
      });
      assert.equal(saved.length, 1);
      const [fact] = saved;
      assert.ok(fact, 'expected exactly one reopened SKU fact');
      assert.equal(fact.status, 'CONFIRMED');
      assert.equal(fact.attributeKey, 'seller_sku');
      assert.equal(fact.dataType, 'STRING');
      return fact;
    });
  } finally {
    db.close();
  }
}

test('A-27 keeps each seller SKU and source row after restart, even without a matching photo', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'lion-a27-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const dbPath = join(dir, 'works.sqlite');
  importFixture(dbPath);
  const facts = reloadIdentities(dbPath);

  // Stores share v-a. Only the saved store and internal variant together identify a photo.
  const photos = [
    { projectId: 'west', skuId: 'v-a', assetId: 'striped' },
    { projectId: 'east', skuId: 'v-b', assetId: 'short' },
    { projectId: 'east', skuId: 'v-a', assetId: 'tall' },
  ];
  function review(pool: typeof photos) {
    return facts.map(fact => {
      const matches = pool.filter(photo => boundPhoto(
        { ...photo, kind: 'IMAGE', role: 'PRODUCT_REFERENCE' }, fact.tenantId, fact.variantId ?? '', [],
      ));
      return [
        fact.tenantId, fact.productId, fact.variantId, fact.attributeValue,
        JSON.parse(fact.sourceReference), matches.map(photo => photo.assetId),
      ];
    });
  }

  const short = ['east', 'p10', 'v-b', '1', ['A-27', 'r02'], ['short']];
  const striped = ['west', 'p30', 'v-a', '001', ['A-27', 'r03'], ['striped']];
  assert.deepEqual(review(photos), [
    short,
    ['east', 'p20', 'v-a', '001', ['A-27', 'r01'], ['tall']],
    striped,
  ]);
  assert.deepEqual(review(photos.filter(photo => photo.assetId !== 'tall')), [
    short,
    ['east', 'p20', 'v-a', '001', ['A-27', 'r01'], []],
    striped,
  ]);
});

test('Adjacent long SKUs and delimiter collisions survive reversed import and SQLite reopen', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'lion-opaque-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const header = 'importBatchId,sourceRowId,store,productId,variantId,sellerSku';
  // Synthetic values only. The last two store/variant pairs collapse under colon concatenation.
  const rows = [
    'B,r01,east,p01,v1,12345678901234567890',
    'B,r02,east,p02,v2,12345678901234567891',
    'B,r03,a:b,p03,c,001',
    'B,r04,a,p04,b:c,001',
  ];
  for (const [index, order] of [rows, [...rows].reverse()].entries()) {
    const path = join(dir, index + '.sqlite');
    importFixture(path, [header, ...order].join('\n'));
    const facts = reloadIdentities(path);
    const photo = { projectId: 'a', skuId: 'b:c', assetId: 'remaining',
      kind: 'IMAGE' as const, role: 'PRODUCT_REFERENCE' as const };
    assert.deepEqual(facts.map(f => [
      f.productId, f.attributeValue, JSON.parse(f.sourceReference),
      boundPhoto(photo, f.tenantId, f.variantId ?? '', []) ? photo.assetId : null,
    ]), [
      ['p01', '12345678901234567890', ['B', 'r01'], null],
      ['p02', '12345678901234567891', ['B', 'r02'], null],
      ['p03', '001', ['B', 'r03'], null],
      ['p04', '001', ['B', 'r04'], 'remaining'],
    ]);
  }
});
