/**
 * LOOP05 客户可见积分账本。
 *
 * 规则（用户指定）：
 * - 200 元 = 6000 积分 → 1 元 = 30 积分。
 * - 外部付费调用按服务商实际成本 2 倍扣积分。
 * - 内置本地能力不显示、不扣积分。
 *
 * 硬规则：积分只由真实已完成且已结算的调用扣减；request_id 唯一，刷新不重复扣。
 */
import type { WorksDb } from './works-db.ts';

export const OPENING_CREDITS = 6000;
export const CNY_TO_CREDITS = 30;
export const EXTERNAL_MULTIPLIER = 2;
export const CREDITS_PER_CNY = CNY_TO_CREDITS * EXTERNAL_MULTIPLIER;

export type ProviderKind = 'IMAGE' | 'VIDEO' | 'LLM';

export interface CreditEntryView {
  readonly entryId: string;
  readonly requestId: string;
  readonly providerId: string;
  readonly modelId: string;
  readonly providerKind: ProviderKind;
  readonly costCny: number;
  readonly points: number;
  readonly createdAt: string;
  readonly note: string;
}

export interface CreditStatusView {
  readonly balance: number;
  readonly openingBalance: number;
  readonly spentPoints: number;
  readonly spentCny: number;
  readonly cnyEquivalent: number;
  readonly creditsPerCny: number;
  readonly entryCount: number;
  readonly entries: readonly CreditEntryView[];
}

/** 成本转积分：向上取整，避免把成本扣少。成本缺失时返回 null，绝不记 0。 */
export function quotePoints(costCny: number | null | undefined): number | null {
  if (typeof costCny !== 'number' || !Number.isFinite(costCny) || costCny <= 0) return null;
  const points = Math.ceil(costCny * CREDITS_PER_CNY);
  return Number.isSafeInteger(points) ? points : null;
}

function mapRow(row: Record<string, unknown>): CreditEntryView {
  return {
    entryId: String(row.entry_id ?? ''),
    requestId: String(row.request_id ?? ''),
    providerId: String(row.provider_id ?? ''),
    modelId: String(row.model_id ?? ''),
    providerKind: String(row.provider_kind ?? 'LLM') as ProviderKind,
    costCny: Number(row.cost_cny ?? 0),
    points: Number(row.points ?? 0),
    createdAt: String(row.created_at ?? ''),
    note: String(row.note ?? ''),
  };
}

export function creditStatus(db: WorksDb): CreditStatusView {
  const account = db.raw.prepare(
    "SELECT balance, opening_balance FROM credit_account WHERE account_id = 'local'",
  ).get() as { balance?: number; opening_balance?: number } | undefined;
  const entries = (db.raw.prepare(
    'SELECT entry_id, request_id, provider_id, model_id, provider_kind, cost_cny, points, created_at, note ' +
    'FROM credit_entry ORDER BY created_at DESC LIMIT 50',
  ).all() as Record<string, unknown>[]).map(mapRow);
  const totals = db.raw.prepare(
    'SELECT COALESCE(SUM(points),0) AS points, COALESCE(SUM(cost_cny),0) AS cny FROM credit_entry',
  ).get() as { points?: number; cny?: number } | undefined;
  const opening = Number(account?.opening_balance ?? OPENING_CREDITS);
  const balance = Number(account?.balance ?? OPENING_CREDITS);
  return {
    balance,
    openingBalance: opening,
    spentPoints: Number(totals?.points ?? 0),
    spentCny: Number(totals?.cny ?? 0),
    cnyEquivalent: Math.round((balance / CNY_TO_CREDITS) * 100) / 100,
    creditsPerCny: CREDITS_PER_CNY,
    entryCount: entries.length,
    entries,
  };
}

export interface CreditChargeInput {
  readonly requestId: string;
  readonly providerId: string;
  readonly modelId: string;
  readonly providerKind: ProviderKind;
  readonly costCny: number;
  readonly note?: string;
}

// First-party credit only. BYOK never enters this path. The reservation and
// its eventual debit/refund share the same IMMEDIATE transaction and request id.
function hold(db:WorksDb,id:string){
  if(!db.raw.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='credit_reservation'").get())return undefined;
  return db.raw.prepare('SELECT * FROM credit_reservation WHERE request_id=?').get(id) as
    {identity:string;points:number;state:string;max_cny:number}|undefined;
}
const binding=(x:CreditChargeInput)=>JSON.stringify([x.providerId,x.modelId,x.providerKind]);
export function reserveCredit(db:WorksDb,input:CreditChargeInput){
  const points=quotePoints(input.costCny);
  if(!points||!input.requestId.trim())throw Error('未确定费用上界');
  return db.transaction(()=>{
    db.raw.exec("CREATE TABLE IF NOT EXISTS credit_reservation(request_id TEXT PRIMARY KEY, identity TEXT NOT NULL, points INTEGER NOT NULL CHECK(points>0), max_cny REAL NOT NULL, state TEXT NOT NULL CHECK(state IN ('HELD','RELEASED','SETTLED')), updated_at TEXT NOT NULL)");
    const prior=hold(db,input.requestId);
    if(!prior&&lastAdjustment(db)?.paused)throw Error('本机已暂停新积分预留');
    if(prior){
      if(prior.identity!==binding(input)||prior.max_cny!==input.costCny||prior.state!=='HELD')throw Error('预留不匹配或已结束');
      return creditStatus(db);
    }
    if(db.raw.prepare('SELECT 1 FROM credit_entry WHERE request_id=?').get(input.requestId))throw Error('已入账');
    if(!db.raw.prepare("UPDATE credit_account SET balance=balance-?,updated_at=? WHERE account_id='local' AND balance>=?").run(points,db.now(),points).changes)throw Error('积分不足');
    db.raw.prepare("INSERT INTO credit_reservation VALUES(?,?,?,?,'HELD',?)").run(input.requestId,binding(input),points,input.costCny,db.now());
    return creditStatus(db);
  });
}
export function releaseCredit(db:WorksDb,input:CreditChargeInput){
  return db.transaction(()=>{
    const prior=hold(db,input.requestId);
    if(!prior||prior.identity!==binding(input))throw Error('找不到原预留');
    if(prior.state==='HELD'){
      db.raw.prepare("UPDATE credit_reservation SET state='RELEASED',updated_at=? WHERE request_id=?").run(db.now(),input.requestId);
      db.raw.prepare("UPDATE credit_account SET balance=balance+?,updated_at=? WHERE account_id='local'").run(prior.points,db.now());
    }
    return creditStatus(db);
  });
}
/** 幂等扣分。同一 requestId 已在账本时直接返回，不重复扣。 */
export function chargeCredit(db: WorksDb, input: CreditChargeInput): CreditStatusView {
  const points = quotePoints(input.costCny);
  if (!points) throw new Error('实际成本不可用，拒绝记 0 分');
  if (!input.requestId?.trim()) throw new Error('缺少 requestId，拒绝扣分');

  return db.transaction(() => {
    const existing = db.raw.prepare('SELECT * FROM credit_entry WHERE request_id = ?').get(input.requestId) as Record<string, unknown> | undefined;
    if (existing) {
      if (existing.provider_id !== input.providerId || existing.model_id !== input.modelId ||
          existing.provider_kind !== input.providerKind || existing.cost_cny !== input.costCny) {
        throw new Error('相同 requestId 的结算信息冲突');
      }
      return creditStatus(db);
    }
    const now = db.now();
    const reserved=hold(db,input.requestId);
    if(reserved){
      if(reserved.state!=='HELD'||reserved.identity!==binding(input)||input.costCny>reserved.max_cny)
        throw Error('结算超出预留或授权无效');
      db.raw.prepare("UPDATE credit_reservation SET state='SETTLED',updated_at=? WHERE request_id=?").run(now,input.requestId);
    }
    const due=points-(reserved?.points??0);
    const updated = db.raw.prepare(
      'UPDATE credit_account SET balance = balance - ?, updated_at = ? WHERE account_id = ? AND balance >= ?',
    ).run(due, now, 'local', due);
    if (updated.changes !== 1) throw new Error('积分余额不足或账户不可用');
    db.raw.prepare(
      'INSERT INTO credit_entry (entry_id, request_id, provider_id, model_id, provider_kind, cost_cny, points, created_at, note) ' +
      'VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
    ).run(
      `ce_${input.requestId.slice(-16)}_${Date.now().toString(36)}`,
      input.requestId,
      input.providerId,
      input.modelId,
      input.providerKind,
      input.costCny,
      points,
      now,
      input.note ?? '',
    );
    return creditStatus(db);
  });
}

// Operator-only offline adjustments. Do not expose a grant RPC to the renderer.
// Existing holds always settle even if subsequent reservations are suspended.
type Adjustment={customerId:string;requestId:string;delta:number;note:string;paused?:boolean};
type LocalEntry={customer_id:string;request_id:string;delta:number;note:string;paused:number;created_at:string};
function lastAdjustment(db:WorksDb){
  if(!db.raw.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='credit_adjustment'").get())return;
  return db.raw.prepare('SELECT * FROM credit_adjustment ORDER BY rowid DESC LIMIT 1').get() as LocalEntry|undefined;
}
export function creditAdminStatus(db:WorksDb){
  const last=lastAdjustment(db);
  return {customerId:last?.customer_id,paused:Boolean(last?.paused),status:creditStatus(db),
    entries:last?db.raw.prepare('SELECT * FROM credit_adjustment ORDER BY rowid DESC LIMIT 100').all():[]};
}
export function administerCredit(db:WorksDb,a:Adjustment){
  if(![a.customerId,a.requestId].every(x=>typeof x==='string'&&/^[a-zA-Z0-9._-]{1,80}$/.test(x))||
     !Number.isSafeInteger(a.delta)||Math.abs(a.delta)>10000000||(!a.delta&&a.paused===undefined)||
     (a.paused!==undefined&&typeof a.paused!=='boolean')||!a.note?.trim()||a.note.length>140)throw Error('参数无效');
  return db.transaction(()=>{
    db.raw.exec('CREATE TABLE IF NOT EXISTS credit_adjustment(request_id TEXT PRIMARY KEY, customer_id TEXT NOT NULL, delta INTEGER NOT NULL, paused INTEGER NOT NULL, note TEXT NOT NULL, created_at TEXT NOT NULL, command TEXT NOT NULL)');
    const last=lastAdjustment(db);
    if(last&&last.customer_id!==a.customerId)throw Error('客户不匹配');
    const command=JSON.stringify([a.customerId,a.delta,a.paused,a.note]);
    const prior=db.raw.prepare('SELECT command FROM credit_adjustment WHERE request_id=?').get(a.requestId) as {command:string}|undefined;
    if(prior&&command!==prior.command)throw Error('重复编号内容不符');
    if(!prior){
      const at=db.now();
      if(!db.raw.prepare("UPDATE credit_account SET balance=balance+?,updated_at=? WHERE account_id='local' AND balance+? BETWEEN 0 AND 2147483647").run(a.delta,at,a.delta).changes)throw Error('调整后余额越界');
      db.raw.prepare('INSERT INTO credit_adjustment VALUES(?,?,?,?,?,?,?)').run(a.requestId,a.customerId,a.delta,Number(a.paused??!!last?.paused),a.note,at,command);
    }
    return creditAdminStatus(db);
  });
}
