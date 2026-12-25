import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openWorksDb, SCHEMA_VERSION } from '../apps/desktop/electron/works-db.ts';
import { ProductIntelligenceRepo } from '../apps/desktop/electron/product-intelligence-repo.ts';
import {
  confirmCandidate,
  proposeDefect,
  approveDefect,
  buildShotContract,
  type ProductFact,
} from '../apps/desktop/electron/product-intelligence.ts';

function tempDb(): { db: ReturnType<typeof openWorksDb>; path: string } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-repo-'));
  const p = path.join(dir, 'works.db');
  return { db: openWorksDb({ dbPath: p }), path: p };
}

const NOW = '2026-11-29T00:00:00.000Z';
const LEAL = { tenantId: 't_leal', productId: 'p_seat' };
const MOTO = { tenantId: 't_moto', productId: 'p_bike' };

test('migration v13 应用后 SCHEMA_VERSION=13，三张新表存在且旧数据不丢', () => {
  const { db, path: p } = tempDb();
  try {
    assert.equal(SCHEMA_VERSION, 13);
    assert.equal(db.userVersion(), 13);
    const tables = db.raw
      .prepare("SELECT name FROM sqlite_master WHERE type='table'")
      .all()
      .map((r: Record<string, unknown>) => String(r.name));
    for (const t of ['product_fact', 'defect_memory', 'shot_contract']) {
      assert.ok(tables.includes(t), `${t} 应存在`);
    }
    for (const t of ['product_truth', 'human_correction', 'reusable_learning']) {
      assert.ok(tables.includes(t), `${t} 旧表必须保留`);
    }
    assert.equal(db.integrity().ok, true);
  } finally {
    db.close();
    fs.rmSync(path.dirname(p), { recursive: true, force: true });
  }
});

test('seller_sku 始终按文本持久化，其他字段仍按值推断类型', (t) => {
  const db = openWorksDb({ dbPath: ':memory:' });
  t.after(() => db.close());
  const repo = new ProductIntelligenceRepo(db);
  for (const [attributeKey, attributeValue, expected] of [
    ['seller_sku', '001', 'STRING'],
    ['seller_sku', '1', 'STRING'],
    ['seller_sku', 'false', 'STRING'],
    [' Seller_SKU ', '0007', 'STRING'],
    ['quantity', '1', 'NUMBER'],
    ['available', 'false', 'BOOLEAN'],
  ]) {
    const variantId = `${attributeKey}-${attributeValue}`;
    const fact = confirmCandidate({
      ...LEAL, variantId, attributeKey, attributeValue, layer: 'INSTANCE',
      sourceType: 'OWN_LISTING', sourceReference: 'fixture', extractionMethod: 'fixture', confidence: 1,
    }, 'CONFIRM', { factId: variantId, approvedBy: 'fixture', now: NOW });
    repo.upsertFact(fact);
    const [stored] = repo.listFacts({ ...LEAL, variantId });
    assert.deepEqual([stored.attributeValue, stored.dataType], [attributeValue, expected], variantId);
  }
});

test('持久化 Product Fact + Defect + Contract，并按 scope 隔离', () => {
  const { db, path: p } = tempDb();
  try {
    const repo = new ProductIntelligenceRepo(db);

    const fact: ProductFact = confirmCandidate(
      {
        tenantId: LEAL.tenantId,
        productId: LEAL.productId,
        variantId: null,
        attributeKey: 'zipper',
        attributeValue: 'none',
        sourceType: 'CEO_DIRECTIVE',
        sourceReference: 'CEO',
        extractionMethod: 'HUMAN',
        confidence: 1,
        layer: 'INSTANCE',
        forbiddenExpressions: ['zipper', 'unzip', 'zip off'],
      },
      'REJECT',
      { factId: 'f_zip', approvedBy: 'CEO', now: NOW },
    );
    repo.upsertFact(fact);
    assert.equal(repo.listFacts(LEAL).length, 1);
    assert.equal(repo.listFacts(MOTO).length, 0, '摩托车 scope 不得看到拉链事实');

    const d = approveDefect(
      proposeDefect({
        defectId: 'd_zip',
        tenantId: LEAL.tenantId,
        productId: LEAL.productId,
        variantId: null,
        defectType: 'FEATURE_MIGRATION',
        sourceAssetId: 'a1',
        sourceVideoId: 'v1',
        timestamp: '00:01',
        observedError: 'zipper migrated from benchmark',
        reason: 'CEO',
        relatedProductFacts: ['f_zip'],
        correctReplacement: 'open design, no zipper',
        evidence: 'CEO_DIRECTIVE',
      }),
      'CONFIRM',
      'CEO',
    );
    repo.upsertDefect(d);
    assert.equal(repo.listDefects(LEAL).filter((x) => x.status === 'CONFIRMED').length, 1);
    assert.equal(repo.listDefects(MOTO).length, 0);

    const contract = buildShotContract({
      contractId: 'sc_repo_1',
      tenantId: LEAL.tenantId,
      productId: LEAL.productId,
      variantId: null,
      benchmarkReference: 'example-reference',
      benchmarkTimestamp: '00:00-00:03',
      benchmarkIntent: 'hook',
      replicationDecision: 'ADAPT',
      preservedElements: ['hook'],
      adaptedElements: ['no zipper'],
      productFactRefs: ['f_zip'],
      defectRuleRefs: ['d_zip'],
      visualIdentityInvariants: [],
      allowedActions: [],
      allowedCameraMotion: [],
      allowedProductMotion: [],
      forbiddenStructureChanges: [],
      unsupportedClaims: [],
      replacementShot: '',
      generationReferenceAssets: [],
      lineage: {
        benchmarkId: 'example-reference',
        benchmarkTimestamp: '00:00-00:03',
        benchmarkEvidenceGrade: 'E2',
        originalExpression: 'x',
        aiRewrite: 'y',
        rewriteReason: 'z',
        productFactRefs: [],
        benchmarkValidated: false,
      },
    });
    repo.saveContract(contract);
    assert.equal(repo.listContracts(LEAL).length, 1);
    assert.equal(repo.listContracts(MOTO).length, 0);

    const isolation = repo.assertIsolation(LEAL, MOTO);
    assert.equal(isolation.ok, true, isolation.violations.join(','));
  } finally {
    db.close();
    fs.rmSync(path.dirname(p), { recursive: true, force: true });
  }
});

test('SUPERSEDE 持久化后历史版本保留，查询取最新', () => {
  const { db, path: p } = tempDb();
  try {
    const repo = new ProductIntelligenceRepo(db);
    const old = confirmCandidate(
      {
        tenantId: LEAL.tenantId,
        productId: LEAL.productId,
        variantId: null,
        attributeKey: 'color',
        attributeValue: 'black',
        sourceType: 'CLIENT_DOCUMENT',
        sourceReference: 'doc1',
        extractionMethod: 'HUMAN',
        confidence: 1,
        layer: 'INSTANCE',
      },
      'CONFIRM',
      { factId: 'f_color_old', approvedBy: 'CEO', now: NOW },
    );
    repo.upsertFact(old);
    const replacement: ProductFact = {
      ...old,
      factId: 'f_color_new',
      attributeValue: 'grey',
      status: 'CONFIRMED',
      supersedes: 'f_color_old',
      version: 2,
      createdAt: '2026-11-29T01:00:00.000Z',
    };
    repo.upsertFact(replacement);
    const all = repo.listFacts(LEAL).filter((f) => f.attributeKey === 'color');
    assert.equal(all.length, 2, '历史不能被删除');
    assert.ok(all.some((f) => f.supersedes === 'f_color_old'));
  } finally {
    db.close();
    fs.rmSync(path.dirname(p), { recursive: true, force: true });
  }
});
