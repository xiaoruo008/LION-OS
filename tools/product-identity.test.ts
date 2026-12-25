import assert from 'node:assert/strict';
import test from 'node:test';
import { boundPhoto } from '../apps/desktop/electron/comfyui.ts';
import { confirmCandidate, toCandidateFact } from '../apps/desktop/electron/product-intelligence.ts';
import { ProductIntelligenceRepo } from '../apps/desktop/electron/product-intelligence-repo.ts';
import { openWorksDb } from '../apps/desktop/electron/works-db.ts';
import fixture from './fixtures/product-identity.json' with { type: 'json' };

// Synthetic data for discussion #10. For this fixture only, each store has its own
// tenant and project. Each variantId is already resolved and serves as the photo skuId.
const { items, photos, warehouse } = fixture;

test('seller SKU text survives confirmation and a scoped SQLite round trip', (t) => {
  const db = openWorksDb({ dbPath: ':memory:' });
  t.after(() => db.close());
  const repo = new ProductIntelligenceRepo(db);
  for (const { store, variantId, sellerSku } of items) {
    const candidate = toCandidateFact({
      tenantId: store, productId: 'cup', variantId,
      attributeKey: 'seller_sku', attributeValue: sellerSku,
      sourceType: 'OWN_LISTING', sourceReference: store,
      extractionMethod: 'fixture', confidence: 1,
    });
    repo.upsertFact(confirmCandidate(candidate, 'CONFIRM', {
      factId: `${store}-${variantId}`, approvedBy: 'fixture', now: '2026-12-01T00:00:00Z',
    }));
  }

  for (const item of items) {
    const facts = repo.listFacts({ tenantId: item.store, productId: 'cup', variantId: item.variantId });
    assert.deepEqual(facts.map(f => [f.attributeValue, f.tenantId, f.variantId]),
      [[item.sellerSku, item.store, item.variantId]], `${item.store} / ${item.variantId}`);
  }
  assert.deepEqual(repo.listFacts({ tenantId: 'east', productId: 'cup', variantId: '01' }), []);
});

test('only the intended product photo binds even with every asset ID supplied', () => {
  const refs = photos.map(photo => photo.assetId);
  for (const item of items) {
    const selected = photos.filter(photo => boundPhoto(
      { ...photo, kind: 'IMAGE', role: 'PRODUCT_REFERENCE' }, item.store, item.variantId, refs,
    ));
    assert.deepEqual(selected.map(photo => photo.assetId), [item.expectedPhoto]);
  }
});

// Fixture consistency only. No CSV importer or warehouse integration runs here.
// A repeated source line within a store/order needs review. Two distinct lines
// of two units each are both valid. Delta = shipped once per line minus ordered.
test('split shipments and replayed lines have distinct expected results', () => {
  const seen = new Map<string, (typeof warehouse)[number]>();
  const replays = [];
  const shipped = new Map(items.map(item => [item, 0]));
  for (const row of warehouse) {
    const { store, order, lineId } = row;
    const key = JSON.stringify([store, order, lineId]);
    const previous = seen.get(key);
    if (previous) {
      assert.deepEqual(row, previous, 'conflicting rows must not be treated as an exact replay');
      replays.push({ store, order, lineId });
      continue;
    }
    seen.set(key, row);
    const matches = items.filter(item =>
      item.store === store && item.order === order && item.variantId === row.variantId);
    assert.equal(matches.length, 1, key);
    const item = matches[0];
    shipped.set(item, shipped.get(item)! + row.units);
  }
  assert.deepEqual(replays, fixture.expectedReplays);
  for (const [item, units] of shipped) {
    assert.equal(units - item.ordered, item.expectedDelta, `${item.store} / ${item.order} / ${item.variantId}`);
  }
});
