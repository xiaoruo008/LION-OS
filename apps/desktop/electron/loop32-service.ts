/**
 * LOOP32 正式产品服务：客户/品牌/Specimen/Founder 媒体/Outcome/知识生命周期。
 * 所有写入使用主进程唯一 WorksDb 连接；权限由 SecurityService 在调用方校验。
 */

import crypto from 'node:crypto';
import type { OutcomeWork32 } from '../../../packages/core/src/loop32/contracts.ts';
import type { WorksDb } from './works-db.ts';
import type { Principal, Role } from './security.ts';

type Row = Record<string, unknown>;

function str(value: unknown, fallback = ''): string {
  return value === null || value === undefined ? fallback : String(value);
}
function nstr(value: unknown): string | null {
  return value === null || value === undefined ? null : String(value);
}
function num(value: unknown): number {
  const n = Number(value);
  return Number.isFinite(n) ? n : 0;
}
function newId(prefix: string): string {
  return `${prefix}_${crypto.randomUUID().replace(/-/g, '').slice(0, 20)}`;
}

export interface CustomerView {
  readonly customerId: string;
  readonly workspaceId: string;
  readonly name: string;
  readonly market: string | null;
  readonly createdAt: string;
}

export interface BrandView {
  readonly brandId: string;
  readonly workspaceId: string;
  readonly customerId: string | null;
  readonly brandName: string;
  readonly notes: string | null;
  readonly createdAt: string;
}

export interface SpecimenView {
  readonly specimenId: string;
  readonly workspaceId: string;
  readonly skuId: string;
  readonly label: string;
  readonly notes: string | null;
  readonly status: string;
  readonly createdAt: string;
}

export interface FounderMediaInput {
  readonly projectId: string;
  readonly skuId: string | null;
  readonly mediaKind: 'IMAGE' | 'VIDEO' | 'AUDIO' | 'FRAME';
  readonly sourceCategory: string;
  readonly relPath: string;
  readonly sha256: string;
  readonly bytes: number;
  readonly width: number | null;
  readonly height: number | null;
  readonly durationMs: number | null;
  readonly transcript: string | null;
  readonly note: string | null;
}

export interface FounderMediaView extends FounderMediaInput {
  readonly mediaId: string;
  readonly createdAt: string;
}

export interface FounderRegionInput {
  readonly mediaId: string;
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
  readonly sourceW: number;
  readonly sourceH: number;
  readonly note: string | null;
}

export interface OutcomeInput {
  readonly projectId: string;
  readonly exportId: string | null;
  readonly metric: string;
  readonly value: number | null;
  readonly measuredAt: string;
  readonly note: string | null;
  readonly source: string;
  /** Only automated imports supply a stable event key. Source must identify the store/account. */
  readonly importEventId?: string;
}

export interface OutcomeView extends OutcomeInput {
  readonly outcomeId: string;
  readonly workspaceId: string;
  readonly createdAt: string;
}

export interface KnowledgeAuditInput {
  readonly targetKind: string;
  readonly targetId: string;
  readonly action: 'CREATE' | 'USE' | 'EVALUATE' | 'SUPERSEDE' | 'ARCHIVE' | 'DELETE';
  readonly fromStatus?: string | null;
  readonly toStatus?: string | null;
  readonly reason?: string | null;
}

export interface VerifiedRuleLike {
  readonly knowledgeId: string;
  readonly content: string;
  readonly scope: string;
  readonly version: number;
  readonly status: string;
  readonly productRef: string | null;
}

export interface LearningBundle {
  readonly schema: 'lion.learning-bundle.v1';
  readonly workspaceId: string;
  readonly projectId: string;
  readonly skuId: string;
  readonly productFacts: Readonly<Record<string, unknown>>;
  readonly specimens: readonly SpecimenView[];
  readonly rules: readonly VerifiedRuleLike[];
  readonly applied: Readonly<{
    productSource: string;
    preserveProductPixels: true;
    qaGate: 'REALITY_DELTA_MANDATORY';
    ruleSignature: string;
  }>;
  readonly excluded: readonly string[];
}

export class Loop32Service {
  readonly #db: WorksDb;

  constructor(db: WorksDb) {
    this.#db = db;
  }

  /** v7 客户级 ACL：OWNER 全放行，其余成员只可见被显式授权的客户。 */
  #aclArgs(principal: Principal): readonly [number, string, string] {
    return [principal.role === 'OWNER' ? 1 : 0, principal.userId, principal.workspaceId];
  }

  listCustomers(principal: Principal): readonly CustomerView[] {
    const acl = this.#aclArgs(principal);
    const rows = this.#db.raw
      .prepare(
        `SELECT c.* FROM customer c
         WHERE c.workspace_id = ?
           AND (? = 1 OR EXISTS (
             SELECT 1 FROM customer_acl a
             WHERE a.customer_id = c.customer_id AND a.user_id = ? AND a.workspace_id = ?
           ))
         ORDER BY c.created_at DESC`,
      )
      .all(principal.workspaceId, acl[0], acl[1], acl[2]) as Row[];
    return rows.map((r) => ({
      customerId: str(r.customer_id),
      workspaceId: str(r.workspace_id),
      name: str(r.name),
      market: nstr(r.market),
      createdAt: str(r.created_at),
    }));
  }

  createCustomer(principal: Principal, name: string, market: string | null): CustomerView {
    const row = {
      customerId: newId('cus'),
      workspaceId: principal.workspaceId,
      name: name.trim(),
      market,
      createdAt: this.#db.now(),
    };
    if (!row.name) throw new Error('客户名称不能为空');
    this.#db.raw
      .prepare('INSERT INTO customer (customer_id, workspace_id, name, market, created_at) VALUES (?,?,?,?,?)')
      .run(row.customerId, row.workspaceId, row.name, row.market, row.createdAt);
    // 新客户默认只对该创建者可见；不会自动广播给同工作区其它成员。
    this.#db.raw
      .prepare(
        `INSERT OR IGNORE INTO customer_acl
         (acl_id, workspace_id, customer_id, user_id, permission, granted_by, created_at)
         VALUES (?,?,?,?,?,?,?)`,
      )
      .run(
        `acl_${crypto.randomUUID().replace(/-/g, '').slice(0, 20)}`,
        principal.workspaceId, row.customerId, principal.userId, 'WRITE', principal.userId, row.createdAt,
      );
    return row;
  }

  listBrands(principal: Principal, customerId?: string): readonly BrandView[] {
    const acl = this.#aclArgs(principal);
    const scope =
      `(? = 1 OR EXISTS (\n         SELECT 1 FROM customer_acl a\n         WHERE a.customer_id = b.customer_id AND a.user_id = ? AND a.workspace_id = ?\n       ))`;
    const rows = customerId
      ? (this.#db.raw
          .prepare(
            `SELECT b.* FROM brand_profile b\n             WHERE b.workspace_id = ? AND b.customer_id = ? AND ${scope}\n             ORDER BY b.created_at DESC`,
          )
          .all(principal.workspaceId, customerId, acl[0], acl[1], acl[2]) as Row[])
      : (this.#db.raw
          .prepare(
            `SELECT b.* FROM brand_profile b\n             WHERE b.workspace_id = ? AND ${scope} ORDER BY b.created_at DESC`,
          )
          .all(principal.workspaceId, acl[0], acl[1], acl[2]) as Row[]);
    return rows.map((r) => ({
      brandId: str(r.brand_id),
      workspaceId: str(r.workspace_id),
      customerId: nstr(r.customer_id),
      brandName: str(r.brand_name),
      notes: nstr(r.notes),
      createdAt: str(r.created_at),
    }));
  }

  createBrand(principal: Principal, customerId: string, brandName: string, notes: string | null): BrandView {
    const ts = this.#db.now();
    const row: BrandView = {
      brandId: newId('brd'),
      workspaceId: principal.workspaceId,
      customerId,
      brandName: brandName.trim(),
      notes,
      createdAt: ts,
    };
    if (!row.brandName) throw new Error('品牌名称不能为空');
    this.#db.raw
      .prepare(
        `INSERT INTO brand_profile (brand_id, workspace_id, customer_id, brand_name, notes, created_at, updated_at)
         VALUES (?,?,?,?,?,?,?)`,
      )
      .run(row.brandId, row.workspaceId, row.customerId, row.brandName, row.notes, ts, ts);
    return row;
  }

  listSpecimens(principal: Principal, skuId: string): readonly SpecimenView[] {
    const acl = this.#aclArgs(principal);
    const rows = this.#db.raw
      .prepare(
        `SELECT s.* FROM specimen s JOIN product_truth p ON p.sku_id = s.sku_id
         WHERE s.workspace_id = ? AND s.sku_id = ?
           AND (? = 1 OR EXISTS (
             SELECT 1 FROM customer_acl a
             WHERE a.customer_id = p.customer_id AND a.user_id = ? AND a.workspace_id = ?
           ))
         ORDER BY s.created_at DESC`,
      )
      .all(principal.workspaceId, skuId, acl[0], acl[1], acl[2]) as Row[];
    return rows.map((r) => this.#specimenOf(r));
  }

  createSpecimen(principal: Principal, skuId: string, label: string, notes: string | null): SpecimenView {
    const ts = this.#db.now();
    const row: SpecimenView = {
      specimenId: newId('spc'),
      workspaceId: principal.workspaceId,
      skuId,
      label: label.trim(),
      notes,
      status: 'ACTIVE',
      createdAt: ts,
    };
    if (!row.label) throw new Error('实物标签不能为空');
    this.#db.raw
      .prepare(
        `INSERT INTO specimen (specimen_id, workspace_id, sku_id, label, notes, status, created_at, updated_at)
         VALUES (?,?,?,?,?,?,?,?)`,
      )
      .run(row.specimenId, row.workspaceId, row.skuId, row.label, row.notes, row.status, ts, ts);
    return row;
  }

  recordFounderMedia(principal: Principal, input: FounderMediaInput, forcedMediaId?: string): FounderMediaView {
    const row: FounderMediaView = { ...input, mediaId: forcedMediaId ?? newId('fmd'), createdAt: this.#db.now() };
    this.#db.raw
      .prepare(
        `INSERT INTO founder_media
         (media_id, project_id, sku_id, media_kind, source_category, rel_path, sha256, bytes,
          width, height, duration_ms, transcript, note, created_at)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      )
      .run(
        row.mediaId, row.projectId, row.skuId, row.mediaKind, row.sourceCategory, row.relPath,
        row.sha256, row.bytes, row.width, row.height, row.durationMs, row.transcript, row.note, row.createdAt,
      );
    return row;
  }

  listFounderMedia(principal: Principal, projectId: string): readonly FounderMediaView[] {
    const acl = this.#aclArgs(principal);
    const rows = this.#db.raw
      .prepare(
        `SELECT m.* FROM founder_media m JOIN project p ON p.project_id = m.project_id
         WHERE m.project_id = ? AND p.workspace_id = ?
           AND (? = 1 OR EXISTS (
             SELECT 1 FROM customer_acl a
             WHERE a.customer_id = p.customer_id AND a.user_id = ? AND a.workspace_id = ?
           ))
         ORDER BY m.created_at DESC`,
      )
      .all(projectId, principal.workspaceId, acl[0], acl[1], acl[2]) as Row[];
    return rows.map((r) => ({
      mediaId: str(r.media_id),
      projectId: str(r.project_id),
      skuId: nstr(r.sku_id),
      mediaKind: str(r.media_kind) as FounderMediaInput['mediaKind'],
      sourceCategory: str(r.source_category),
      relPath: str(r.rel_path),
      sha256: str(r.sha256),
      bytes: num(r.bytes),
      width: r.width === null ? null : num(r.width),
      height: r.height === null ? null : num(r.height),
      durationMs: r.duration_ms === null ? null : num(r.duration_ms),
      transcript: nstr(r.transcript),
      note: nstr(r.note),
      createdAt: str(r.created_at),
    }));
  }

  addFounderRegion(principal: Principal, input: FounderRegionInput): { regionId: string; createdAt: string } {
    const ts = this.#db.now();
    const regionId = newId('frg');
    this.#db.raw
      .prepare(
        `INSERT INTO founder_region
         (region_id, media_id, x, y, w, h, source_w, source_h, note, created_at)
         VALUES (?,?,?,?,?,?,?,?,?,?)`,
      )
      .run(regionId, input.mediaId, input.x, input.y, input.w, input.h, input.sourceW, input.sourceH, input.note, ts);
    return { regionId, createdAt: ts };
  }

  listFounderRegions(principal: Principal, mediaId: string): readonly Record<string, unknown>[] {
    return this.#db.raw
      .prepare('SELECT * FROM founder_region WHERE media_id = ? ORDER BY created_at ASC')
      .all(mediaId) as Row[];
  }

  createOutcome(principal: Principal, input: OutcomeInput): OutcomeView {
    if (input.exportId !== null && !this.#db.raw.prepare(
      'SELECT 1 FROM final_export WHERE export_id = ? AND project_id = ?',
    ).get(input.exportId, input.projectId)) {
      throw new Error('该作品版本不属于当前项目');
    }
    const { importEventId, ...payload } = input;
    if (importEventId !== undefined && (
      typeof importEventId !== 'string' || !importEventId.trim() ||
      typeof input.source !== 'string' || !input.source.trim() ||
      typeof input.metric !== 'string' || !input.metric.trim()
    )) throw new Error('OUTCOME_IMPORT_KEY_INVALID');
    // Deduplicate one metric per scoped import. A changed version or amount is a conflict.
    const outcomeId = importEventId === undefined ? newId('out') : 'out_' + crypto.createHash('sha256')
      .update(JSON.stringify([principal.workspaceId, input.projectId, input.source, input.metric, importEventId]))
      .digest('hex');
    const ts = this.#db.now();
    const row: OutcomeView = { ...payload, outcomeId, workspaceId: principal.workspaceId, createdAt: ts };
    const inserted = this.#db.raw
      .prepare(
        `INSERT INTO outcome_record
         (outcome_id, project_id, export_id, metric, value, measured_at, note, created_at, source)
         VALUES (?,?,?,?,?,?,?,?,?) ON CONFLICT(outcome_id) DO NOTHING`,
      )
      .run(outcomeId, row.projectId, row.exportId, row.metric, row.value, row.measuredAt, row.note, ts, row.source);
    if (!inserted.changes) {
      const prior = this.#db.raw.prepare(
        `SELECT created_at FROM outcome_record WHERE outcome_id=? AND project_id=? AND export_id IS ?
         AND metric=? AND value IS ? AND measured_at=? AND note IS ? AND source=?`,
      ).get(outcomeId, row.projectId, row.exportId, row.metric, row.value, row.measuredAt, row.note, row.source) as Row | undefined;
      if (!prior || importEventId === undefined) throw new Error('OUTCOME_IMPORT_CONFLICT');
      return { ...row, createdAt: str(prior.created_at) };
    }
    this.#auditKnowledge(principal, {
      targetKind: 'OUTCOME', targetId: row.outcomeId, action: 'CREATE', toStatus: 'RECORDED', reason: input.source,
    });
    return row;
  }

  listOutcomeWorks(projectId: string): readonly OutcomeWork32[] {
    const rows = this.#db.raw.prepare(`
      SELECT export_id, channel, created_at, duration_ms, clean_export
      FROM final_export WHERE project_id = ? ORDER BY created_at DESC, export_id DESC
    `).all(projectId) as Row[];
    return rows.map(row => ({
      exportId: str(row.export_id), channel: str(row.channel), createdAt: str(row.created_at),
      durationMs: num(row.duration_ms), cleanExport: Boolean(row.clean_export),
    }));
  }

  updateOutcome(principal: Principal, outcomeId: string, value: number | null, note: string | null, measuredAt: string): OutcomeView {
    const row = this.#db.raw.prepare('SELECT * FROM outcome_record WHERE outcome_id = ?').get(outcomeId) as Row | undefined;
    if (!row) throw new Error('结果记录不存在');
    this.#db.raw
      .prepare('UPDATE outcome_record SET value = ?, note = ?, measured_at = ? WHERE outcome_id = ?')
      .run(value, note, measuredAt, outcomeId);
    this.#auditKnowledge(principal, {
      targetKind: 'OUTCOME', targetId: outcomeId, action: 'EVALUATE', fromStatus: 'RECORDED', toStatus: 'UPDATED', reason: '人工更新真实结果',
    });
    return {
      outcomeId,
      projectId: str(row.project_id),
      exportId: nstr(row.export_id),
      metric: str(row.metric),
      value,
      measuredAt,
      note,
      source: nstr(row.source) ?? 'UNSPECIFIED',
      workspaceId: principal.workspaceId,
      createdAt: str(row.created_at),
    };
  }

  listOutcomes(principal: Principal, projectId?: string): readonly OutcomeView[] {
    const acl = this.#aclArgs(principal);
    const scope = `AND (? = 1 OR EXISTS (
       SELECT 1 FROM customer_acl a
       WHERE a.customer_id = p.customer_id AND a.user_id = ? AND a.workspace_id = ?
     ))`;
    const rows = projectId
      ? (this.#db.raw
          .prepare(
            `SELECT o.*, p.workspace_id FROM outcome_record o
             JOIN project p ON p.project_id = o.project_id
             WHERE p.workspace_id = ? AND o.project_id = ? ${scope}
             ORDER BY julianday(o.measured_at) DESC, o.created_at DESC, o.outcome_id DESC`,
          )
          .all(principal.workspaceId, projectId, acl[0], acl[1], acl[2]) as Row[])
      : (this.#db.raw
          .prepare(
            `SELECT o.*, p.workspace_id FROM outcome_record o
             JOIN project p ON p.project_id = o.project_id
             WHERE p.workspace_id = ? ${scope} ORDER BY julianday(o.measured_at) DESC, o.created_at DESC, o.outcome_id DESC`,
          )
          .all(principal.workspaceId, acl[0], acl[1], acl[2]) as Row[]);
    return rows.map((r) => ({
      outcomeId: str(r.outcome_id),
      projectId: str(r.project_id),
      exportId: nstr(r.export_id),
      metric: str(r.metric),
      value: r.value === null ? null : num(r.value),
      measuredAt: str(r.measured_at),
      note: nstr(r.note),
      source: nstr(r.source) ?? 'UNSPECIFIED',
      workspaceId: str(r.workspace_id),
      createdAt: str(r.created_at),
    }));
  }

  auditKnowledge(principal: Principal, input: KnowledgeAuditInput): void {
    this.#auditKnowledge(principal, input);
  }

  prepareLearningBundle(
    principal: Principal,
    projectId: string,
    skuId: string,
    rules: readonly VerifiedRuleLike[],
  ): LearningBundle {
    const product = this.#db.raw
      .prepare('SELECT attributes_json, forbidden_claims, provenance, verified FROM product_truth WHERE sku_id = ?')
      .get(skuId) as Row | undefined;
    const specimens = this.listSpecimens(principal, skuId);
    const scoped = rules.filter((r) => r.status === 'VERIFIED' && (r.productRef === null || r.productRef === skuId));
    const excluded = rules
      .filter((r) => r.status !== 'VERIFIED' || (r.productRef !== null && r.productRef !== skuId))
      .map((r) => `${r.knowledgeId}:v${r.version}`);
    const signature = scoped.length
      ? scoped.map((r) => `${r.knowledgeId}:v${r.version}`).sort().join('|')
      : 'no-verified-rule';
    return {
      schema: 'lion.learning-bundle.v1',
      workspaceId: principal.workspaceId,
      projectId,
      skuId,
      productFacts: {
        attributes: JSON.parse(str(product?.attributes_json) || '{}') as Record<string, unknown>,
        forbiddenClaims: JSON.parse(str(product?.forbidden_claims) || '[]') as string[],
        provenance: str(product?.provenance),
        verified: num(product?.verified) === 1,
      },
      specimens,
      rules: scoped,
      applied: {
        productSource: '04_MASKS/Transparent_Product/product_rgba_52s.png',
        preserveProductPixels: true,
        qaGate: 'REALITY_DELTA_MANDATORY',
        ruleSignature: signature,
      },
      excluded,
    };
  }

  #specimenOf(r: Row): SpecimenView {
    return {
      specimenId: str(r.specimen_id),
      workspaceId: str(r.workspace_id),
      skuId: str(r.sku_id),
      label: str(r.label),
      notes: nstr(r.notes),
      status: str(r.status),
      createdAt: str(r.created_at),
    };
  }

  #auditKnowledge(principal: Principal, input: KnowledgeAuditInput): void {
    this.#db.raw
      .prepare(
        `INSERT INTO knowledge_audit
         (audit_id, target_kind, target_id, action, actor_id, from_status, to_status, reason, created_at)
         VALUES (?,?,?,?,?,?,?,?,?)`,
      )
      .run(
        newId('aud'), input.targetKind, input.targetId, input.action, principal.userId,
        input.fromStatus ?? null, input.toStatus ?? null, input.reason ?? null, this.#db.now(),
      );
  }
}

export const ROLE_LABELS: Readonly<Record<Role, string>> = {
  OWNER: '所有者',
  ADMIN: '管理员',
  EDITOR: '编辑者',
  VIEWER: '只读',
};
