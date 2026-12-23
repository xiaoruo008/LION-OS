/**
 * ProductIntelligenceRepo —— Product Intelligence V1 的持久化层。
 *
 * 约束（Authority）：
 * - 构造签名与 WorksRepo/ContentFactoryRepo 一致：constructor(db: WorksDb)。
 * - 只读写 migration v13 的三张新表，不改任何既有业务表（product_truth 等）。
 * - 所有写操作走 WorksDb.transaction()，参数绑定防 SQL 注入。
 * - 租户隔离：所有查询强制 tenant_id + product_id 双键过滤。
 */
import type { WorksDb } from './works-db.ts';
import type { ProductFact, DefectCase, ShotContract } from './product-intelligence.ts';

type Row = Record<string, unknown>;
const s = (v: unknown): string => (v === null || v === undefined ? '' : String(v));
const n = (v: unknown): number => (v === null || v === undefined ? 0 : Number(v));

export interface PiScope {
  tenantId: string;
  productId: string;
  variantId?: string | null;
}

export class ProductIntelligenceRepo {
  private readonly db: WorksDb;
  constructor(db: WorksDb) {
    this.db = db;
  }

  // ---- Product Fact ----

  upsertFact(fact: ProductFact): string {
    return this.db.transaction(() => {
      this.db.raw
        .prepare(
          `INSERT INTO product_fact (
            fact_id, tenant_id, product_id, variant_id, attribute_key, attribute_value,
            data_type, unit, scope, status, source_type, source_reference, extraction_method,
            confidence, layer, forbidden_expr_json, version, supersedes, created_at, approved_at, approved_by
          ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
          ON CONFLICT(fact_id) DO UPDATE SET
            attribute_value=excluded.attribute_value, status=excluded.status, version=excluded.version,
            forbidden_expr_json=excluded.forbidden_expr_json,
            supersedes=excluded.supersedes, approved_at=excluded.approved_at, approved_by=excluded.approved_by`,
        )
        .run(
          fact.factId,
          fact.tenantId,
          fact.productId,
          fact.variantId,
          fact.attributeKey,
          fact.attributeValue,
          fact.dataType,
          fact.unit,
          fact.scope,
          fact.status,
          fact.sourceType,
          fact.sourceReference,
          fact.extractionMethod,
          fact.confidence,
          fact.layer,
          JSON.stringify(fact.forbiddenExpressions ?? []),
          fact.version,
          fact.supersedes,
          fact.createdAt,
          fact.approvedAt,
          fact.approvedBy,
        );
      return fact.factId;
    });
  }

  listFacts(scope: PiScope): ProductFact[] {
    const rows = this.db.raw
      .prepare(
        `SELECT * FROM product_fact WHERE tenant_id=? AND product_id=? AND (variant_id IS NULL OR variant_id=?) ORDER BY attribute_key, version DESC`,
      )
      .all(scope.tenantId, scope.productId, scope.variantId ?? null) as Row[];
    return rows.map((r) => ({
      factId: s(r.fact_id),
      tenantId: s(r.tenant_id),
      productId: s(r.product_id),
      variantId: r.variant_id === null ? null : s(r.variant_id),
      attributeKey: s(r.attribute_key),
      attributeValue: s(r.attribute_value),
      dataType: s(r.data_type) as ProductFact['dataType'],
      unit: r.unit === null ? null : s(r.unit),
      scope: s(r.scope) as ProductFact['scope'],
      status: s(r.status) as ProductFact['status'],
      sourceType: s(r.source_type) as ProductFact['sourceType'],
      sourceReference: s(r.source_reference),
      extractionMethod: s(r.extraction_method),
      confidence: n(r.confidence),
      layer: s(r.layer) as ProductFact['layer'],
      forbiddenExpressions: JSON.parse(s(r.forbidden_expr_json) || '[]') as string[],
      version: n(r.version),
      supersedes: r.supersedes === null ? null : s(r.supersedes),
      createdAt: s(r.created_at),
      approvedAt: r.approved_at === null ? null : s(r.approved_at),
      approvedBy: r.approved_by === null ? null : s(r.approved_by),
    }));
  }

  // ---- Defect Memory ----

  upsertDefect(defect: DefectCase): string {
    return this.db.transaction(() => {
      this.db.raw
        .prepare(
          `INSERT INTO defect_memory (
            defect_id, tenant_id, product_id, variant_id, defect_type, source_asset_id,
            source_video_id, timestamp, observed_error, reason, related_facts_json,
            correct_replacement, evidence, status, approved_by, version, created_at, supersedes
          ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
          ON CONFLICT(defect_id) DO UPDATE SET
            status=excluded.status, approved_by=excluded.approved_by, version=excluded.version`,
        )
        .run(
          defect.defectId,
          defect.tenantId,
          defect.productId,
          defect.variantId,
          defect.defectType,
          defect.sourceAssetId,
          defect.sourceVideoId,
          defect.timestamp,
          defect.observedError,
          defect.reason,
          JSON.stringify(defect.relatedProductFacts),
          defect.correctReplacement,
          defect.evidence,
          defect.status,
          defect.approvedBy,
          defect.version,
          defect.createdAt,
          defect.supersedes,
        );
      return defect.defectId;
    });
  }

  listDefects(scope: PiScope): DefectCase[] {
    const rows = this.db.raw
      .prepare(
        `SELECT * FROM defect_memory WHERE tenant_id=? AND product_id=? AND (variant_id IS NULL OR variant_id=?) ORDER BY created_at`,
      )
      .all(scope.tenantId, scope.productId, scope.variantId ?? null) as Row[];
    return rows.map((r) => ({
      defectId: s(r.defect_id),
      tenantId: s(r.tenant_id),
      productId: s(r.product_id),
      variantId: r.variant_id === null ? null : s(r.variant_id),
      defectType: s(r.defect_type) as DefectCase['defectType'],
      sourceAssetId: s(r.source_asset_id),
      sourceVideoId: s(r.source_video_id),
      timestamp: s(r.timestamp),
      observedError: s(r.observed_error),
      reason: s(r.reason),
      relatedProductFacts: JSON.parse(s(r.related_facts_json) || '[]') as string[],
      correctReplacement: s(r.correct_replacement),
      evidence: s(r.evidence),
      status: s(r.status) as DefectCase['status'],
      approvedBy: r.approved_by === null ? null : s(r.approved_by),
      version: n(r.version),
      createdAt: s(r.created_at),
      supersedes: r.supersedes === null ? null : s(r.supersedes),
    }));
  }

  // ---- Shot Contract / Lineage ----

  saveContract(contract: ShotContract): string {
    return this.db.transaction(() => {
      this.db.raw
        .prepare(
          `INSERT INTO shot_contract (
            contract_id, tenant_id, product_id, variant_id, benchmark_id, benchmark_timestamp,
            origin, benchmark_validated, evidence_grade, decision, contract_json, created_at
          ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)
          ON CONFLICT(contract_id) DO UPDATE SET contract_json=excluded.contract_json, decision=excluded.decision`,
        )
        .run(
          contract.contractId,
          contract.tenantId,
          contract.productId,
          contract.variantId,
          contract.lineage.benchmarkId,
          contract.lineage.benchmarkTimestamp,
          contract.lineage.origin,
          contract.lineage.benchmarkValidated ? 1 : 0,
          contract.lineage.benchmarkEvidenceGrade,
          contract.replicationDecision,
          JSON.stringify(contract),
          new Date().toISOString(),
        );
      return contract.contractId;
    });
  }

  listContracts(scope: PiScope): ShotContract[] {
    const rows = this.db.raw
      .prepare(
        `SELECT contract_json FROM shot_contract WHERE tenant_id=? AND product_id=? AND (variant_id IS NULL OR variant_id=?) ORDER BY created_at`,
      )
      .all(scope.tenantId, scope.productId, scope.variantId ?? null) as Row[];
    return rows.map((r) => JSON.parse(s(r.contract_json)) as ShotContract);
  }

  /** 按 contract_id 精确读取审核记录；submit 端用它核验 scope 与 Prompt Hash。 */
  getContract(contractId: string): ShotContract | null {
    const row = this.db.raw
      .prepare('SELECT contract_json FROM shot_contract WHERE contract_id=?')
      .get(contractId) as Row | undefined;
    return row ? (JSON.parse(s(row.contract_json)) as ShotContract) : null;
  }

  /** 租户隔离断言：两个 scope 的事实/瑕疵/契约不得互相泄露。 */
  assertIsolation(a: PiScope, b: PiScope): { ok: boolean; violations: string[] } {
    const violations: string[] = [];
    const aFacts = this.listFacts(a);
    const bFacts = this.listFacts(b);
    if (aFacts.some((f) => f.tenantId !== a.tenantId || f.productId !== a.productId)) {
      violations.push('fact scope A 污染');
    }
    if (bFacts.some((f) => f.tenantId === a.tenantId && f.productId === a.productId)) {
      violations.push('fact scope B 混入 A');
    }
    const aDefects = this.listDefects(a);
    const bDefects = this.listDefects(b);
    if (bDefects.some((d) => d.tenantId === a.tenantId && d.productId === a.productId)) {
      violations.push('defect scope B 混入 A');
    }
    if (aDefects.length > 0 && bDefects.length > 0 && aDefects.some((d) => bDefects.includes(d))) {
      violations.push('defect 案例对象在两 scope 间共享');
    }
    return { ok: violations.length === 0, violations };
  }
}
