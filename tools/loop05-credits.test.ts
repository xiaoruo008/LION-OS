import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import {
  CREDITS_PER_CNY,
  OPENING_CREDITS,
  chargeCredit,
  creditStatus,
  quotePoints,
} from '../apps/desktop/electron/credit-service.ts';
import { openWorksDb, type WorksDb } from '../apps/desktop/electron/works-db.ts';

function tempDb(): { db: WorksDb; cleanup: () => void } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lion-loop05-credits-'));
  const db = openWorksDb({ dbPath: path.join(dir, 'works.db') });
  return {
    db,
    cleanup: () => {
      db.close();
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}

test('拒绝透支和冲突结算，保留原余额和流水', () => {
  const {db,cleanup}=tempDb();
  try {
    const row={requestId:'limit',providerId:'test',modelId:'test',providerKind:'LLM' as const,costCny:100};
    assert.equal(quotePoints(Number.MAX_VALUE),null);
    assert.throws(()=>chargeCredit(db,{...row,costCny:101}),/余额不足/);
    assert.equal(creditStatus(db).entryCount,0);
    assert.equal(chargeCredit(db,row).balance,0);
    assert.equal(chargeCredit(db,row).balance,0);
    assert.throws(()=>chargeCredit(db,{...row,costCny:1}),/冲突/);
    assert.throws(()=>chargeCredit(db,{...row,requestId:'next'}),/余额不足/);
    assert.equal(creditStatus(db).entryCount,1);
  } finally { cleanup(); }
});

test('独立 SQLite 连接的结算仍按余额条件原子化', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lion-loop05-race-'));
  const dbPath = path.join(dir, 'works.db');
  const firstDb = openWorksDb({ dbPath });
  const secondDb = openWorksDb({ dbPath });
  try {
    const input = {
      providerId: 'test', modelId: 'test', providerKind: 'LLM' as const, costCny: 100,
    };
    const first = chargeCredit(firstDb, { ...input, requestId: 'race-1' });
    assert.equal(first.balance, 0);
    assert.throws(() => chargeCredit(secondDb, { ...input, requestId: 'race-2' }), /余额不足/);
    assert.equal(creditStatus(firstDb).entryCount, 1);
    assert.equal(creditStatus(secondDb).entryCount, 1);
  } finally {
    firstDb.close();
    secondDb.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('LOOP05 积分换算固定为 200 元 = 6000 积分，外部调用 2 倍', () => {
  assert.equal(OPENING_CREDITS, 6000);
  assert.equal(CREDITS_PER_CNY, 60);
  assert.equal(quotePoints(0.25), 15);
  assert.equal(quotePoints(0.01), 1);
  assert.equal(quotePoints(0), null);
  assert.equal(quotePoints(null), null);
  assert.equal(quotePoints(Number.NaN), null);
});

test('LOOP05 成本缺失或为 0 时拒绝记账', () => {
  const { db, cleanup } = tempDb();
  try {
    assert.throws(
      () => chargeCredit(db, {
        requestId: 'req_zero',
        providerId: 'moyu',
        modelId: 'seedance',
        providerKind: 'VIDEO',
        costCny: 0,
      }),
      /实际成本不可用/,
    );
    assert.equal(creditStatus(db).balance, OPENING_CREDITS);
  } finally {
    cleanup();
  }
});

test('LOOP05 外部调用按真实成本扣积分，同一 request_id 幂等', () => {
  const { db, cleanup } = tempDb();
  try {
    const first = chargeCredit(db, {
      requestId: 'req_video_001',
      providerId: 'moyu',
      modelId: 'doubao-seedance-2-0-mini-260615',
      providerKind: 'VIDEO',
      costCny: 0.25,
      note: 'SETTLED',
    });
    assert.equal(first.balance, OPENING_CREDITS - 15);
    assert.equal(first.spentPoints, 15);
    assert.equal(first.entryCount, 1);

    const second = chargeCredit(db, {
      requestId: 'req_video_001',
      providerId: 'moyu',
      modelId: 'doubao-seedance-2-0-mini-260615',
      providerKind: 'VIDEO',
      costCny: 0.25,
      note: 'SETTLED',
    });
    assert.equal(second.balance, OPENING_CREDITS - 15);
    assert.equal(second.spentPoints, 15);
    assert.equal(second.entryCount, 1);
    assert.equal(second.entries[0]?.requestId, 'req_video_001');
  } finally {
    cleanup();
  }
});
