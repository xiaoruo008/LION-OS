/**
 * Works 仓库 —— 所有 SQL 访问集中在此文件。
 * 主进程之外的任何代码都不得直接持有数据库连接。
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type {
  AnalysisRow,
  AssetRow,
  CorrectionRow,
  CreatorProfileRow,
  ProductTruthRow,
  ProductSkuView,
  ProjectRow,
  QaReport,
  ReferenceRow,
  ShotRow,
  StrategyRow,
  TimelineDoc,
  WorkspaceRow,
} from '@lion-os/core';
import { WorksDb } from './works-db.ts';

type Raw = Record<string, unknown>;

function str(v: unknown): string {
  return v === null || v === undefined ? '' : String(v);
}
function nstr(v: unknown): string | null {
  return v === null || v === undefined ? null : String(v);
}
function num(v: unknown): number | null {
  return v === null || v === undefined ? null : Number(v);
}

export function newId(prefix: string): string {
  return `${prefix}_${crypto.randomUUID().replace(/-/g, '').slice(0, 20)}`;
}

/** generation_request 行。provider_task_id 只在真实提交拿到 task 后才有值。 */
export interface GenerationRequestRow {
  requestId: string;
  projectId: string;
  providerId: string;
  modelId: string;
  kind: string;
  prompt: string;
  paramsJson: string;
  estimatedCost: number | null;
  actualCost: number | null;
  providerTaskId: string | null;
  state: string;
  error: string | null;
  createdAt: string;
  updatedAt: string;
}

export class WorksRepo {
  readonly #db: WorksDb;

  constructor(db: WorksDb) {
    this.#db = db;
  }

  get db(): WorksDb {
    return this.#db;
  }

  // ---------------------------------------------------------------- workspace
  createWorkspace(name: string): WorkspaceRow {
    const row: WorkspaceRow = {
      workspaceId: newId('ws'),
      name: name.trim() || 'Untitled Workspace',
      createdAt: this.#db.now(),
    };
    this.#db.raw
      .prepare('INSERT INTO workspace (workspace_id, name, created_at) VALUES (?, ?, ?)')
      .run(row.workspaceId, row.name, row.createdAt);
    return row;
  }

  listWorkspaces(): WorkspaceRow[] {
    const rows = this.#db.raw
      .prepare('SELECT workspace_id, name, created_at FROM workspace ORDER BY created_at DESC')
      .all() as Raw[];
    return rows.map((r) => ({
      workspaceId: str(r.workspace_id),
      name: str(r.name),
      createdAt: str(r.created_at),
    }));
  }

  ensureDefaultWorkspace(): WorkspaceRow {
    const existing = this.listWorkspaces();
    const first = existing[0];
    if (first) return first;
    return this.createWorkspace('LION Commerce');
  }

  // ------------------------------------------------------------------ project
  /** LOOP32 v7：项目可显式归属客户；不传则保持 NULL（仅 OWNER 可见）。 */
  createProject(workspaceId: string, name: string, objective?: string, customerId?: string | null): ProjectRow {
    const ts = this.#db.now();
    const row: ProjectRow = {
      projectId: newId('prj'),
      workspaceId,
      customerId: customerId ?? null,
      name: name.trim() || 'Untitled Project',
      objective: objective ?? null,
      status: 'ACTIVE',
      createdAt: ts,
      updatedAt: ts,
    };
    this.#db.raw
      .prepare(
        `INSERT INTO project (project_id, workspace_id, customer_id, name, objective, status, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        row.projectId,
        row.workspaceId,
        row.customerId,
        row.name,
        row.objective,
        row.status,
        row.createdAt,
        row.updatedAt,
      );
    return row;
  }

  listProjects(workspaceId?: string): ProjectRow[] {
    const sql = workspaceId
      ? 'SELECT * FROM project WHERE workspace_id = ? ORDER BY created_at DESC'
      : 'SELECT * FROM project ORDER BY created_at DESC';
    const rows = (
      workspaceId ? this.#db.raw.prepare(sql).all(workspaceId) : this.#db.raw.prepare(sql).all()
    ) as Raw[];
    return rows.map((r) => ({
      projectId: str(r.project_id),
      workspaceId: str(r.workspace_id),
      customerId: nstr(r.customer_id),
      name: str(r.name),
      objective: nstr(r.objective),
      status: str(r.status),
      createdAt: str(r.created_at),
      updatedAt: str(r.updated_at),
    }));
  }

  // ----------------------------------------------------------- product truth
  private toProductTruth(r: Raw): ProductTruthRow {
    return {
      skuId: str(r.sku_id),
      projectId: str(r.project_id),
      skuCode: str(r.sku_code),
      name: str(r.name),
      category: nstr(r.category),
      market: nstr(r.market),
      language: nstr(r.language),
      attributes: JSON.parse(str(r.attributes_json) || '{}') as Record<string, string>,
      coreSellingPoints: JSON.parse(str(r.core_selling_points) || '[]') as string[],
      forbiddenClaims: JSON.parse(str(r.forbidden_claims) || '[]') as string[],
      dimensionNote: nstr(r.dimension_note),
      materialNote: nstr(r.material_note),
      provenance: str(r.provenance),
      verified: Number(r.verified) === 1,
      createdAt: str(r.created_at),
      updatedAt: str(r.updated_at),
    };
  }

  /** 历史行为：按 project 取最新 SKU，供既有 UI 展示使用，不用于生成审核。 */
  getProductTruth(projectId: string): ProductTruthRow | null {
    const r = this.#db.raw
      .prepare('SELECT * FROM product_truth WHERE project_id = ? ORDER BY updated_at DESC LIMIT 1')
      .get(projectId) as Raw | undefined;
    return r ? this.toProductTruth(r) : null;
  }

  /** 精确按 SKU 读取：生成前审核必须使用当前选择的 SKU，禁止用最新记录顶替。 */
  getProductTruthBySku(projectId: string, skuId: string): ProductTruthRow | null {
    const r = this.#db.raw
      .prepare('SELECT * FROM product_truth WHERE project_id = ? AND sku_id = ? LIMIT 1')
      .get(projectId, skuId) as Raw | undefined;
    return r ? this.toProductTruth(r) : null;
  }

  /**
   * PI-GATE-03：只读列出项目真实 SKU。选择器的唯一数据来源，
   * 前端不得硬编码 SKU；图片只在存在 PRODUCT_REFERENCE 资产时返回 assetId。
   */
  listProductSkus(projectId: string): ProductSkuView[] {
    const rows = this.#db.raw
      .prepare(
        `SELECT t.sku_id, t.sku_code, t.name, t.category, t.verified, t.attributes_json,
                (SELECT a.asset_id FROM asset a
                  WHERE a.project_id = t.project_id AND a.sku_id = t.sku_id
                    AND a.kind = 'image' AND a.role = 'PRODUCT_REFERENCE'
                  ORDER BY a.created_at ASC LIMIT 1) AS image_asset_id
           FROM product_truth t
          WHERE t.project_id = ?
          ORDER BY t.created_at ASC, t.sku_id ASC`,
      )
      .all(projectId) as Raw[];
    return rows.map((r) => ({
      skuId: str(r.sku_id),
      skuCode: str(r.sku_code),
      name: str(r.name),
      category: nstr(r.category),
      verified: Number(r.verified) === 1,
      referenceIds: (() => {
        try {
          const raw=JSON.parse(str(r.attributes_json)).visual_reference_asset_ids;
          const ids=typeof raw==='string'?JSON.parse(raw):raw;
          return Array.isArray(ids)?ids.filter(id=>typeof id==='string'):[];
        } catch {return [];}
      })(),
      imageAssetId: nstr(r.image_asset_id),
    }));
  }

  saveProductTruth(input: Omit<ProductTruthRow, 'createdAt' | 'updatedAt'>): ProductTruthRow {
    const ts = this.#db.now();
    const exists = this.#db.raw
      .prepare('SELECT project_id FROM product_truth WHERE sku_id = ?')
      .get(input.skuId) as Raw | undefined;

    if (exists) {
      if (exists.project_id !== input.projectId) throw new Error('SKU_PROJECT_MISMATCH');
      this.#db.raw
        .prepare(
          `UPDATE product_truth SET sku_code=?, name=?, category=?, market=?, language=?,
             attributes_json=?, core_selling_points=?, forbidden_claims=?, dimension_note=?,
             material_note=?, provenance=?, verified=?, updated_at=?
           WHERE sku_id=? AND project_id=?`,
        )
        .run(
          input.skuCode,
          input.name,
          input.category,
          input.market,
          input.language,
          JSON.stringify(input.attributes),
          JSON.stringify(input.coreSellingPoints),
          JSON.stringify(input.forbiddenClaims),
          input.dimensionNote,
          input.materialNote,
          input.provenance,
          input.verified ? 1 : 0,
          ts,
          input.skuId,
          input.projectId,
        );
    } else {
      this.#db.raw
        .prepare(
          `INSERT INTO product_truth (sku_id, project_id, sku_code, name, category, market, language,
             attributes_json, core_selling_points, forbidden_claims, dimension_note, material_note,
             provenance, verified, created_at, updated_at)
           VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
        )
        .run(
          input.skuId,
          input.projectId,
          input.skuCode,
          input.name,
          input.category,
          input.market,
          input.language,
          JSON.stringify(input.attributes),
          JSON.stringify(input.coreSellingPoints),
          JSON.stringify(input.forbiddenClaims),
          input.dimensionNote,
          input.materialNote,
          input.provenance,
          input.verified ? 1 : 0,
          ts,
          ts,
        );
    }
    const out = this.getProductTruthBySku(input.projectId,input.skuId);
    if (!out) throw new Error('保存 Product Truth 后无法读回');
    return out;
  }

  // -------------------------------------------------------------------- asset
  insertAsset(row: AssetRow): AssetRow {
    this.#db.raw
      .prepare(
        `INSERT INTO asset (asset_id, project_id, sku_id, kind, role, digest, rel_path, bytes,
           width, height, duration_ms, created_at, source_category)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      )
      .run(
        row.assetId,
        row.projectId,
        row.skuId,
        row.kind,
        row.role,
        row.digest,
        row.relPath,
        row.bytes,
        row.width,
        row.height,
        row.durationMs,
        row.createdAt,
        assetCategory(row.role),
      );
    return row;
  }


  /** Repair only derived media whose default capture label predates role-aware inserts. */
  reconcileDerivedSources(projectId:string,skuId:string):void {
    const update=this.#db.raw.prepare("UPDATE asset SET source_category=? WHERE project_id=? AND (sku_id=? OR (sku_id IS NULL AND role='voiceover')) AND role=? AND source_category='ORIGINAL_CAPTURE'");
    for (const role of ['voiceover','MOTION_GRAPHIC','MOTION_GUIDE','AI_SHOT','review_draft','LOCAL_EDIT_SOURCE'])
      update.run(assetCategory(role),projectId,skuId,role);
  }

  listAssets(projectId: string): AssetRow[] {
    const rows = this.#db.raw
      .prepare('SELECT * FROM asset WHERE project_id = ? ORDER BY created_at DESC')
      .all(projectId) as Raw[];
    return rows.map((r) => ({
      assetId: str(r.asset_id),
      projectId: str(r.project_id),
      skuId: nstr(r.sku_id),
      kind: str(r.kind),
      role: nstr(r.role),
      digest: str(r.digest),
      relPath: str(r.rel_path),
      bytes: Number(r.bytes),
      width: num(r.width),
      height: num(r.height),
      durationMs: num(r.duration_ms),
      createdAt: str(r.created_at),
    }));
  }

  /* ---------------------------- creator profile --------------------------- */

  listCreators(projectId: string): CreatorProfileRow[] {
    const rows = this.#db.raw
      .prepare('SELECT * FROM creator_profile WHERE project_id = ? ORDER BY created_at DESC')
      .all(projectId) as Raw[];
    return rows.map((r) => ({
      creatorId: str(r.creator_id),
      projectId: str(r.project_id),
      mode: str(r.mode) as CreatorProfileRow['mode'],
      displayName: str(r.display_name),
      referenceAssetId: nstr(r.reference_asset_id),
      consentNote: nstr(r.consent_note),
      disclosureRequired: Number(r.disclosure_required) === 1,
      createdAt: str(r.created_at),
    }));
  }

  saveCreator(c: Omit<CreatorProfileRow, 'createdAt'>): CreatorProfileRow {
    const ts = this.#db.now();
    const existing = this.#db.raw
      .prepare('SELECT created_at FROM creator_profile WHERE creator_id = ?')
      .get(c.creatorId) as Raw | undefined;
    const createdAt = existing ? str(existing.created_at) : ts;
    this.#db.raw
      .prepare(
        `INSERT INTO creator_profile (creator_id, project_id, mode, display_name,
           reference_asset_id, consent_note, disclosure_required, created_at)
         VALUES (?,?,?,?,?,?,?,?)
         ON CONFLICT(creator_id) DO UPDATE SET
           mode=excluded.mode, display_name=excluded.display_name,
           reference_asset_id=excluded.reference_asset_id, consent_note=excluded.consent_note,
           disclosure_required=excluded.disclosure_required`,
      )
      .run(
        c.creatorId,
        c.projectId,
        c.mode,
        c.displayName,
        c.referenceAssetId,
        c.consentNote,
        c.disclosureRequired ? 1 : 0,
        createdAt,
      );
    return { ...c, createdAt };
  }

  /* ------------------------------- project ------------------------------- */

  getProject(projectId: string): ProjectRow | null {
    const r = this.#db.raw.prepare('SELECT * FROM project WHERE project_id = ?').get(projectId) as
      | Raw
      | undefined;
    if (!r) return null;
    return {
      projectId: str(r.project_id),
      workspaceId: str(r.workspace_id),
      customerId: nstr(r.customer_id),
      name: str(r.name),
      objective: nstr(r.objective),
      status: str(r.status),
      createdAt: str(r.created_at),
      updatedAt: str(r.updated_at),
    };
  }

  setProjectStatus(projectId: string, status: string): ProjectRow {
    const ts = this.#db.now();
    this.#db.raw
      .prepare('UPDATE project SET status = ?, updated_at = ? WHERE project_id = ?')
      .run(status, ts, projectId);
    const p = this.getProject(projectId);
    if (!p) throw new Error(`项目不存在：${projectId}`);
    return p;
  }

  getAsset(assetId: string): AssetRow | null {
    const r = this.#db.raw.prepare('SELECT * FROM asset WHERE asset_id = ?').get(assetId) as
      | Raw
      | undefined;
    if (!r) return null;
    return {
      assetId: str(r.asset_id),
      projectId: str(r.project_id),
      skuId: nstr(r.sku_id),
      kind: str(r.kind),
      role: nstr(r.role),
      digest: str(r.digest),
      relPath: str(r.rel_path),
      bytes: Number(r.bytes),
      width: num(r.width),
      height: num(r.height),
      durationMs: num(r.duration_ms),
      createdAt: str(r.created_at),
    };
  }

  // --------------------------------------------------------------- correction
  addCorrection(input: {
    projectId: string;
    targetKind: string;
    targetId: string;
    before: unknown;
    after: unknown;
    reason?: string;
    source?: string;
    actorId?: string | null;
    status?: string;
    skuId?: string | null;
    subject?: string;
    expiresAt?: string;
    rule?: string;
    workspaceId?: string | null;
    customerId?: string | null;
  }): CorrectionRow {
    const row: CorrectionRow = {
      correctionId: newId('cor'),
      projectId: input.projectId,
      targetKind: input.targetKind,
      targetId: input.targetId,
      before: input.before,
      after: input.after,
      reason: input.reason ?? null,
      createdAt: this.#db.now(),
    };
    // UI 来源与用户身份由主进程可信注入；Renderer 传入的同名字段不得替代。
    const learningMeta = {
      source: input.source ?? 'UNKNOWN',
      actorId: input.actorId ?? null,
      status: input.status ?? 'PENDING_VERIFICATION',
      skuId: input.skuId ?? null,
      subject: input.subject ?? input.targetKind,
      rule: input.rule ?? input.reason ?? '',
      ...(input.expiresAt ? {expiresAt:input.expiresAt} : {}),
      workspaceId: input.workspaceId ?? null,
      customerId: input.customerId ?? null,
    };
    const afterBase =
      input.after && typeof input.after === 'object' && !Array.isArray(input.after)
        ? input.after
        : { value: input.after };
    const afterJson = JSON.stringify({ ...afterBase, __lionLearning: learningMeta });
    this.#db.raw
      .prepare(
        `INSERT INTO human_correction (correction_id, project_id, target_kind, target_id,
           before_json, after_json, reason, created_at, actor_id, status, knowledge_scope)
         VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
      )
      .run(
        row.correctionId,
        row.projectId,
        row.targetKind,
        row.targetId,
        JSON.stringify(input.before),
        afterJson,
        row.reason,
        row.createdAt,
        learningMeta.actorId,
        learningMeta.status,
        learningMeta.skuId ? 'PRIVATE' : 'FOUNDER',
      );
    return row;
  }

  listCorrections(projectId: string): CorrectionRow[] {
    const rows = this.#db.raw
      .prepare('SELECT * FROM human_correction WHERE project_id = ? ORDER BY created_at DESC, rowid DESC')
      .all(projectId) as Raw[];
    return rows.map((r) => ({
      correctionId: str(r.correction_id),
      projectId: str(r.project_id),
      targetKind: str(r.target_kind),
      targetId: str(r.target_id),
      before: JSON.parse(str(r.before_json) || 'null'),
      after: JSON.parse(str(r.after_json) || 'null'),
      reason: nstr(r.reason),
      createdAt: str(r.created_at),
    }));
  }

  // ------------------------------------------------------------- competitor
  insertReference(row: ReferenceRow, sourceId?: string): ReferenceRow {
    this.#db.raw
      .prepare(
        `INSERT INTO reference_video (ref_id, project_id, source_id, platform, source_url, title, creator,
           published_at, collected_at, duration_ms, views, likes, comments, shares, engagement_rate,
           ad_status, metrics_available, collection_method, confidence, raw_json, local_asset_id)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      )
      .run(
        row.refId,
        row.projectId,
        sourceId ?? null,
        row.platform,
        row.sourceUrl,
        row.title,
        row.creator,
        row.publishedAt,
        row.collectedAt,
        row.durationMs,
        row.views,
        row.likes,
        row.comments,
        row.shares,
        row.engagementRate,
        row.adStatus,
        row.metricsAvailable,
        row.collectionMethod,
        row.confidence,
        '{}',
        row.localAssetId,
      );
    return row;
  }

  approveWorkspaceSources(projectId: string, skuId: string, assetIds: readonly string[]): void {
    if (!assetIds.length) return;
    const sql = this.db.raw;
    const update = sql.prepare("UPDATE asset SET sku_id=?, role='workbench_source' WHERE project_id=? AND asset_id=? AND role='workbench_attachment'");
    sql.exec('BEGIN IMMEDIATE');
    try {
      for (const id of assetIds) update.run(skuId, projectId, id);
      sql.exec('COMMIT');
    } catch (error) {
      sql.exec('ROLLBACK');
      throw error;
    }
  }

  listReferences(projectId: string): ReferenceRow[] {
    const rows = this.#db.raw
      .prepare('SELECT * FROM reference_video WHERE project_id = ? ORDER BY collected_at DESC')
      .all(projectId) as Raw[];
    return rows.map((r) => ({
      refId: str(r.ref_id),
      projectId: str(r.project_id),
      platform: str(r.platform),
      sourceUrl: str(r.source_url),
      title: nstr(r.title),
      creator: nstr(r.creator),
      publishedAt: nstr(r.published_at),
      collectedAt: str(r.collected_at),
      durationMs: num(r.duration_ms),
      views: num(r.views),
      likes: num(r.likes),
      comments: num(r.comments),
      shares: num(r.shares),
      engagementRate: num(r.engagement_rate),
      adStatus: str(r.ad_status),
      metricsAvailable: str(r.metrics_available),
      collectionMethod: str(r.collection_method),
      confidence: num(r.confidence),
      localAssetId: nstr(r.local_asset_id),
    }));
  }

  getReference(refId: string): ReferenceRow | null {
    const r = this.#db.raw.prepare('SELECT * FROM reference_video WHERE ref_id = ?').get(refId) as
      | Raw
      | undefined;
    if (!r) return null;
    return {
      refId: str(r.ref_id),
      projectId: str(r.project_id),
      platform: str(r.platform),
      sourceUrl: str(r.source_url),
      title: nstr(r.title),
      creator: nstr(r.creator),
      publishedAt: nstr(r.published_at),
      collectedAt: str(r.collected_at),
      durationMs: num(r.duration_ms),
      views: num(r.views),
      likes: num(r.likes),
      comments: num(r.comments),
      shares: num(r.shares),
      engagementRate: num(r.engagement_rate),
      adStatus: str(r.ad_status),
      metricsAvailable: str(r.metrics_available),
      collectionMethod: str(r.collection_method),
      confidence: num(r.confidence),
      localAssetId: nstr(r.local_asset_id),
    };
  }

  setReferenceLocalAsset(refId: string, assetId: string): void {
    this.#db.raw
      .prepare('UPDATE reference_video SET local_asset_id = ? WHERE ref_id = ?')
      .run(assetId, refId);
  }

  // --------------------------------------------------------------- analysis
  saveAnalysis(
    analysis: Omit<AnalysisRow, 'createdAt'> & { createdAt?: string },
  ): AnalysisRow {
    const ts = analysis.createdAt ?? this.#db.now();
    this.#db.transaction(() => {
      this.#db.raw
        .prepare(
          `INSERT INTO reference_analysis (analysis_id, ref_id, model_id, created_at, duration_ms,
             shot_count, hook_text, structure_json, summary_json) VALUES (?,?,?,?,?,?,?,?,?)`,
        )
        .run(
          analysis.analysisId,
          analysis.refId,
          analysis.modelId,
          ts,
          analysis.durationMs,
          analysis.shotCount,
          analysis.hookText,
          JSON.stringify(analysis.shots.map((s) => s.shotId)),
          JSON.stringify(analysis.summary),
        );

      const stmt = this.#db.raw.prepare(
        `INSERT INTO reference_shot (shot_id, analysis_id, idx, start_ms, end_ms, shot_type,
           visual_desc, camera_motion, creator_action, product_action, product_visibility,
           on_screen_text, spoken_dialogue, audio_note, hook_role, emotional_tone, transition, frame_ref)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      );
      for (const s of analysis.shots) {
        stmt.run(
          s.shotId,
          analysis.analysisId,
          s.idx,
          s.startMs,
          s.endMs,
          s.shotType,
          s.visualDesc,
          s.cameraMotion,
          s.creatorAction,
          s.productAction,
          s.productVisibility,
          s.onScreenText,
          s.spokenDialogue,
          s.audioNote,
          s.hookRole,
          s.emotionalTone,
          s.transition,
          s.frameRef,
        );
      }
    });
    return { ...analysis, createdAt: ts };
  }

  /**
   * 读取参考分析。优先按 analysis_id 命中（strategy:generate 的契约字段 refAnalysisId），
   * 未命中再按 ref_id 回退（analysis:get 的历史调用）。两者是不同标识，不能混用后仍声称已加载。
   */
  getAnalysis(analysisIdOrRefId: string): AnalysisRow | null {
    const byId = this.#db.raw
      .prepare('SELECT * FROM reference_analysis WHERE analysis_id = ?')
      .get(analysisIdOrRefId) as Raw | undefined;
    const a = byId ?? this.#db.raw
      .prepare('SELECT * FROM reference_analysis WHERE ref_id = ? ORDER BY created_at DESC LIMIT 1')
      .get(analysisIdOrRefId) as Raw | undefined;
    if (!a) return null;
    const shots = this.#db.raw
      .prepare('SELECT * FROM reference_shot WHERE analysis_id = ? ORDER BY idx ASC')
      .all(str(a.analysis_id)) as Raw[];
    return {
      analysisId: str(a.analysis_id),
      refId: str(a.ref_id),
      modelId: str(a.model_id),
      createdAt: str(a.created_at),
      durationMs: Number(a.duration_ms),
      shotCount: Number(a.shot_count),
      hookText: nstr(a.hook_text),
      shots: shots.map(
        (s): ShotRow => ({
          shotId: str(s.shot_id),
          idx: Number(s.idx),
          startMs: Number(s.start_ms),
          endMs: Number(s.end_ms),
          shotType: nstr(s.shot_type),
          visualDesc: nstr(s.visual_desc),
          cameraMotion: nstr(s.camera_motion),
          creatorAction: nstr(s.creator_action),
          productAction: nstr(s.product_action),
          productVisibility: nstr(s.product_visibility),
          onScreenText: nstr(s.on_screen_text),
          spokenDialogue: nstr(s.spoken_dialogue),
          audioNote: nstr(s.audio_note),
          hookRole: nstr(s.hook_role),
          emotionalTone: nstr(s.emotional_tone),
          transition: nstr(s.transition),
          frameRef: nstr(s.frame_ref),
        }),
      ),
      summary: JSON.parse(str(a.summary_json) || '{}') as Record<string, unknown>,
    };
  }

  // --------------------------------------------------------------- strategy
  saveStrategy(s: Omit<StrategyRow, 'createdAt'>): StrategyRow {
    const ts = this.#db.now();
    this.#db.raw
      .prepare(
        `INSERT INTO creative_strategy (strategy_id, project_id, ref_analysis_id, model_id, persona,
           hook, script, shot_plan_json, voice_strategy, subtitle_style, cta, risk_notes, truth_check, created_at)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      )
      .run(
        s.strategyId,
        s.projectId,
        null,
        s.modelId,
        s.persona,
        s.hook,
        s.script,
        JSON.stringify(s.shotPlan),
        s.voiceStrategy,
        s.subtitleStyle,
        s.cta,
        s.riskNotes,
        s.truthCheck,
        ts,
      );
    return { ...s, createdAt: ts };
  }

  latestStrategy(projectId: string): StrategyRow | null {
    const r = this.#db.raw
      .prepare('SELECT * FROM creative_strategy WHERE project_id = ? ORDER BY created_at DESC LIMIT 1')
      .get(projectId) as Raw | undefined;
    if (!r) return null;
    return {
      strategyId: str(r.strategy_id),
      projectId: str(r.project_id),
      modelId: str(r.model_id),
      persona: nstr(r.persona),
      hook: nstr(r.hook),
      script: nstr(r.script),
      shotPlan: JSON.parse(str(r.shot_plan_json) || '[]') as Record<string, unknown>[],
      voiceStrategy: nstr(r.voice_strategy),
      subtitleStyle: nstr(r.subtitle_style),
      cta: nstr(r.cta),
      riskNotes: nstr(r.risk_notes),
      truthCheck: nstr(r.truth_check),
      createdAt: str(r.created_at),
    };
  }

  // --------------------------------------------------------------- timeline
  saveTimeline(doc: Omit<TimelineDoc, 'timelineId' | 'versionNo' | 'createdAt'>): TimelineDoc {
    const prev = this.latestTimeline(doc.projectId);
    const versionNo = prev ? prev.versionNo + 1 : 1;
    const row: TimelineDoc = {
      ...doc,
      timelineId: newId('tl'),
      versionNo,
      createdAt: this.#db.now(),
    };
    this.#db.raw
      .prepare(
        `INSERT INTO timeline_version (timeline_id, project_id, version_no, width, height, fps, duration_ms, tracks_json, created_at)
         VALUES (?,?,?,?,?,?,?,?,?)`,
      )
      .run(
        row.timelineId,
        row.projectId,
        row.versionNo,
        row.width,
        row.height,
        row.fps,
        row.durationMs,
        JSON.stringify(row.clips),
        row.createdAt,
      );
    return row;
  }

  latestTimeline(projectId: string, assetId?: string, timelineId?: string): TimelineDoc | null {
    const r = (timelineId ? this.#db.raw.prepare('SELECT * FROM timeline_version WHERE project_id = ? AND timeline_id = ?').get(projectId,timelineId)
      : assetId ? this.#db.raw.prepare(`
      SELECT t.* FROM timeline_version t JOIN final_export e ON e.timeline_id=t.timeline_id AND e.project_id=t.project_id
      WHERE t.project_id=? AND e.asset_id=? ORDER BY t.version_no DESC LIMIT 1`).get(projectId, assetId)
      : this.#db.raw.prepare('SELECT * FROM timeline_version WHERE project_id = ? ORDER BY version_no DESC LIMIT 1').get(projectId)) as Raw | undefined;
    if (!r) return null;
    return {
      timelineId: str(r.timeline_id),
      projectId: str(r.project_id),
      versionNo: Number(r.version_no),
      width: Number(r.width),
      height: Number(r.height),
      fps: Number(r.fps),
      durationMs: Number(r.duration_ms),
      clips: JSON.parse(str(r.tracks_json) || '[]') as TimelineDoc['clips'],
      createdAt: str(r.created_at),
    };
  }

  // -------------------------------------------------------------------- qa
  saveQa(report: QaReport & { projectId?: string; targetAssetId?:string }): QaReport {
    this.#db.raw
      .prepare(
        `INSERT INTO qa_result (qa_id, project_id, target_asset_id, preset, passed, score_json,
           findings_json, model_scores, human_approved, created_at) VALUES (?,?,?,?,?,?,?,?,?,?)`,
      )
      .run(
        report.qaId,
        // projectId 由调用方以 targetAbsPath 关联；这里用参数注入
        report.projectId ?? '',
        report.targetAssetId ?? null,
        report.preset,
        report.passed ? 1 : 0,
        JSON.stringify(report.technical),
        JSON.stringify(report.findings),
        null,
        0,
        report.createdAt,
      );
    return report;
  }

  latestQa(projectId: string): QaReport | null {
    const r = this.#db.raw
      .prepare('SELECT * FROM qa_result WHERE project_id = ? ORDER BY created_at DESC LIMIT 1')
      .get(projectId) as Raw | undefined;
    if (!r) return null;
    return {
      qaId: str(r.qa_id),
      targetAbsPath: '',
      preset: str(r.preset),
      passed: Number(r.passed) === 1,
      technical: JSON.parse(str(r.score_json) || '{}') as Record<string, unknown>,
      findings: JSON.parse(str(r.findings_json) || '[]') as QaReport['findings'],
      createdAt: str(r.created_at),
    };
  }

  // ---------------------------------------------------------------- export
  recordExport(input: {
    projectId: string;
    timelineId: string | null;
    assetId: string | null;
    channel: string;
    width: number;
    height: number;
    durationMs: number;
    codec: string;
    digest: string;
    relPath: string;
    qaId: string | null;
    cleanExport: boolean;
  }): string {
    const id = newId('exp');
    this.#db.raw
      .prepare(
        `INSERT INTO final_export (export_id, project_id, timeline_id, asset_id, channel, width, height,
           duration_ms, codec, digest, rel_path, qa_id, clean_export, created_at)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      )
      .run(
        id,
        input.projectId,
        input.timelineId,
        input.assetId,
        input.channel,
        input.width,
        input.height,
        input.durationMs,
        input.codec,
        input.digest,
        input.relPath,
        input.qaId,
        input.cleanExport ? 1 : 0,
        this.#db.now(),
      );
    return id;
  }

  /**
   * 素材血缘：应用数据层的唯一写入口。
   * 用于把 clean-review 版本与其来源镜头绑定，不另建外部版本系统。
   */
  insertAssetLineage(row: {
    lineageId: string;
    childAssetId: string;
    parentAssetId: string;
    relation: string;
    taskId?: string | null;
    note?: string | null;
    createdAt?: string;
  }): void {
    this.#db.raw
      .prepare(
        `INSERT INTO asset_lineage (lineage_id, child_asset_id, parent_asset_id, relation, task_id, note, created_at)
         VALUES (?,?,?,?,?,?,?)`,
      )
      .run(
        row.lineageId,
        row.childAssetId,
        row.parentAssetId,
        row.relation,
        row.taskId ?? null,
        row.note ?? null,
        row.createdAt ?? this.#db.now(),
      );
  }

  /**
   * 重建 clean-review 版本前的幂等清理。
   * 只清理 role='CLEAN_REVIEW' 的资产及其 final_export / asset_lineage 子记录，
   * 不触碰历史成片、原始镜头、字幕或任何人工决策。用于修正渲染参数后重渲染，
   * 保证 assetId 唯一、版本关系干净。返回值报告实际清理行数，便于审计。
   */
  clearCleanReviewAsset(assetId: string): {
    assetId: string;
    exports: number;
    lineages: number;
    assets: number;
  } {
    const a = this.getAsset(assetId);
    if (!a) return { assetId, exports: 0, lineages: 0, assets: 0 };
    if (a.role !== 'CLEAN_REVIEW') {
      throw new Error(`拒绝清理非 clean-review 资产：${assetId}（role=${a.role}）`);
    }
    const ex = this.#db.raw.prepare('DELETE FROM final_export WHERE asset_id = ?').run(assetId);
    const lin = this.#db.raw
      .prepare('DELETE FROM asset_lineage WHERE child_asset_id = ?')
      .run(assetId);
    const ass = this.#db.raw.prepare('DELETE FROM asset WHERE asset_id = ?').run(assetId);
    return {
      assetId,
      exports: Number(ex.changes),
      lineages: Number(lin.changes),
      assets: Number(ass.changes),
    };
  }

  // -------------------------------------- BenchmarkToProductTruth（通用能力，复用现有领域表）
  /** 变体矩阵：写入 product_dna_ext（每个 SKU 一行，颜色/尺寸/材质均为 JSON）。 */
  saveProductDnaExt(input: {
    skuId: string;
    structureNote?: string;
    features?: unknown[];
    accessories?: unknown[];
    usageNote?: string;
    colors?: unknown[];
    dimensions?: unknown[];
    materials?: unknown[];
    referenceAssetIds?: string[];
    completeness?: number;
  }): void {
    this.#db.raw
      .prepare(
        `INSERT INTO product_dna_ext (sku_id, structure_note, features_json, accessories_json,
           usage_note, colors_json, dimensions_json, materials_json, reference_asset_ids_json,
           completeness, updated_at)
         VALUES (?,?,?,?,?,?,?,?,?,?,?)
         ON CONFLICT(sku_id) DO UPDATE SET structure_note=excluded.structure_note,
           features_json=excluded.features_json, accessories_json=excluded.accessories_json,
           usage_note=excluded.usage_note, colors_json=excluded.colors_json,
           dimensions_json=excluded.dimensions_json, materials_json=excluded.materials_json,
           reference_asset_ids_json=excluded.reference_asset_ids_json,
           completeness=excluded.completeness, updated_at=excluded.updated_at`,
      )
      .run(
        input.skuId,
        input.structureNote ?? null,
        JSON.stringify(input.features ?? []),
        JSON.stringify(input.accessories ?? []),
        input.usageNote ?? null,
        JSON.stringify(input.colors ?? []),
        JSON.stringify(input.dimensions ?? []),
        JSON.stringify(input.materials ?? []),
        JSON.stringify(input.referenceAssetIds ?? []),
        input.completeness ?? 0,
        this.#db.now(),
      );
  }

  getProductDnaExt(skuId: string): Record<string, unknown> | null {
    const r = this.#db.raw.prepare('SELECT * FROM product_dna_ext WHERE sku_id = ?').get(skuId) as
      | Raw
      | undefined;
    if (!r) return null;
    return {
      skuId: str(r.sku_id),
      structureNote: nstr(r.structure_note),
      features: JSON.parse(str(r.features_json) || '[]'),
      accessories: JSON.parse(str(r.accessories_json) || '[]'),
      usageNote: nstr(r.usage_note),
      colors: JSON.parse(str(r.colors_json) || '[]'),
      dimensions: JSON.parse(str(r.dimensions_json) || '[]'),
      materials: JSON.parse(str(r.materials_json) || '[]'),
      referenceAssetIds: JSON.parse(str(r.reference_asset_ids_json) || '[]'),
      completeness: num(r.completeness),
    };
  }

  /** Claim Mapping + 复刻计划：写入 replication_plan（keep/borrow/replace/forbid 四类）。 */
  saveReplicationPlan(input: {
    planId: string;
    projectId: string;
    customerId?: string | null | undefined;
    refId: string;
    keep?: unknown[];
    borrow?: unknown[];
    replace?: unknown[];
    forbid?: unknown[];
    ipNote?: string;
  }): void {
    const workspace = this.ensureDefaultWorkspace();
    this.#db.raw
      .prepare(
        `INSERT INTO replication_plan (plan_id, workspace_id, customer_id, project_id, ref_id,
           keep_json, borrow_json, replace_json, forbid_json, ip_note, created_at)
         VALUES (?,?,?,?,?,?,?,?,?,?,?)
         ON CONFLICT(plan_id) DO UPDATE SET keep_json=excluded.keep_json,
           borrow_json=excluded.borrow_json, replace_json=excluded.replace_json,
           forbid_json=excluded.forbid_json, ip_note=excluded.ip_note`,
      )
      .run(
        input.planId,
        workspace.workspaceId,
        input.customerId ?? null,
        input.projectId,
        input.refId,
        JSON.stringify(input.keep ?? []),
        JSON.stringify(input.borrow ?? []),
        JSON.stringify(input.replace ?? []),
        JSON.stringify(input.forbid ?? []),
        input.ipNote ?? null,
        this.#db.now(),
      );
  }

  getReplicationPlan(planId: string): Record<string, unknown> | null {
    const r = this.#db.raw.prepare('SELECT * FROM replication_plan WHERE plan_id = ?').get(planId) as
      | Raw
      | undefined;
    if (!r) return null;
    return {
      planId: str(r.plan_id),
      projectId: str(r.project_id),
      refId: str(r.ref_id),
      keep: JSON.parse(str(r.keep_json) || '[]'),
      borrow: JSON.parse(str(r.borrow_json) || '[]'),
      replace: JSON.parse(str(r.replace_json) || '[]'),
      forbid: JSON.parse(str(r.forbid_json) || '[]'),
      ipNote: nstr(r.ip_note),
      createdAt: str(r.created_at),
    };
  }

  /** 单条迭代编辑计划：写入 creative_brief（预检结论 + 证据）。 */
  saveCreativeBrief(input: {
    briefId: string;
    projectId: string;
    skuId: string;
    refAnalysisId?: string | null;
    objective?: string;
    keep?: unknown[];
    borrow?: unknown[];
    replace?: unknown[];
    forbid?: unknown[];
    promptSkeleton?: string;
    promptVariables?: unknown;
    qcCriteria?: unknown;
    generator?: string;
  }): void {
    this.#db.raw
      .prepare(
        `INSERT INTO creative_brief (brief_id, project_id, workflow_type, ref_analysis_id, sku_id,
           brand_id, objective, keep_json, borrow_json, replace_json, forbid_json,
           prompt_skeleton, prompt_variables_json, qc_criteria_json, generator, created_at)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
         ON CONFLICT(brief_id) DO UPDATE SET objective=excluded.objective,
           qc_criteria_json=excluded.qc_criteria_json`,
      )
      .run(
        input.briefId,
        input.projectId,
        'BENCHMARK_TO_PRODUCT_TRUTH',
        input.refAnalysisId ?? null,
        input.skuId,
        null,
        input.objective ?? null,
        JSON.stringify(input.keep ?? []),
        JSON.stringify(input.borrow ?? []),
        JSON.stringify(input.replace ?? []),
        JSON.stringify(input.forbid ?? []),
        input.promptSkeleton ?? null,
        JSON.stringify(input.promptVariables ?? {}),
        JSON.stringify(input.qcCriteria ?? {}),
        input.generator ?? 'lionos-cli',
        this.#db.now(),
      );
  }

  getCreativeBrief(briefId: string): Record<string, unknown> | null {
    const r = this.#db.raw.prepare('SELECT * FROM creative_brief WHERE brief_id = ?').get(briefId) as
      | Raw
      | undefined;
    if (!r) return null;
    return {
      briefId: str(r.brief_id),
      projectId: str(r.project_id),
      skuId: str(r.sku_id),
      refAnalysisId: nstr(r.ref_analysis_id),
      promptVariables: JSON.parse(str(r.prompt_variables_json) || '{}'),
      objective: nstr(r.objective),
      keep: JSON.parse(str(r.keep_json) || '[]'),
      borrow: JSON.parse(str(r.borrow_json) || '[]'),
      replace: JSON.parse(str(r.replace_json) || '[]'),
      forbid: JSON.parse(str(r.forbid_json) || '[]'),
      qcCriteria: JSON.parse(str(r.qc_criteria_json) || '{}'),
      createdAt: str(r.created_at),
    };
  }

  /**
   * BenchmarkToProductTruth 原子落库：plan + brief + task 同一事务。
   * 避免 FK 失败时留下孤儿 plan/brief（真实缺陷修复）。
   */
  saveBenchmarkPlanAtomically(input: {
    planId: string;
    briefId: string;
    taskId: string;
    projectId: string;
    customerId?: string | null;
    skuId: string;
    refId: string;
    keep: string[];
    borrow: string[];
    replace: string[];
    forbid: unknown[];
    objective: string;
    promptSkeleton: string;
    promptVariables: unknown;
    qcCriteria: unknown;
    state: string;
  }): void {
    this.#db.transaction(() => {
      this.saveReplicationPlan({
        planId: input.planId,
        projectId: input.projectId,
        customerId: input.customerId,
        refId: input.refId,
        keep: input.keep,
        borrow: input.borrow,
        replace: input.replace,
        forbid: input.forbid,
        ipNote: '仅复刻表达形式；不复制竞品视频/Logo/逐字台词/配乐',
      });
      this.saveCreativeBrief({
        briefId: input.briefId,
        projectId: input.projectId,
        skuId: input.skuId,
        refAnalysisId: null,
        objective: input.objective,
        keep: input.keep,
        borrow: input.borrow,
        replace: input.replace,
        forbid: input.forbid,
        promptSkeleton: input.promptSkeleton,
        promptVariables: input.promptVariables,
        qcCriteria: input.qcCriteria,
        generator: 'benchmark-truth-engine',
      });
      this.saveProductionTask({
        taskId: input.taskId,
        projectId: input.projectId,
        skuId: input.skuId,
        refAnalysisId: null,
        briefId: input.briefId,
        state: input.state,
        attempts: 0,
        generationCost: 0,
        processingCost: 0,
      });
    });
  }

  /** 清理本轮 FK 失败遗留的孤儿 plan/brief（无 task 引用），经应用服务受约束执行。 */
  clearOrphanBenchmarkRecords(
    projectId: string,
    planIds: string[],
    briefIds: string[],
  ): { plans: number; briefs: number } {
    let plans = 0;
    let briefs = 0;
    this.#db.transaction(() => {
      for (const id of planIds) {
        const r = this.#db.raw
          .prepare('DELETE FROM replication_plan WHERE plan_id = ? AND project_id = ?')
          .run(id, projectId);
        plans += Number(r.changes);
      }
      for (const id of briefIds) {
        const refs = this.#db.raw
          .prepare('SELECT count(*) AS n FROM production_task WHERE brief_id = ?')
          .get(id) as { n: number };
        if (Number(refs.n) > 0) continue;
        const r = this.#db.raw
          .prepare('DELETE FROM creative_brief WHERE brief_id = ? AND project_id = ?')
          .run(id, projectId);
        briefs += Number(r.changes);
      }
    });
    return { plans, briefs };
  }

  /** 删除纯验证用途的 task（未绑定 accepted_asset_id）及其 brief/plan，事务内完成。 */
  clearVerificationTask(
    projectId: string,
    taskId: string,
  ): { tasks: number; briefs: number; plans: number } {
    let tasks = 0;
    let briefs = 0;
    const plans = 0;
    this.#db.transaction(() => {
      const task = this.#db.raw
        .prepare('SELECT brief_id, accepted_asset_id FROM production_task WHERE task_id = ? AND project_id = ?')
        .get(taskId, projectId) as { brief_id: string | null; accepted_asset_id: string | null } | undefined;
      if (!task) return;
      if (task.accepted_asset_id) {
        throw new Error(`拒绝删除已绑定资产的 production_task：${taskId}`);
      }
      const briefId = task.brief_id;
      const t = this.#db.raw
        .prepare('DELETE FROM production_task WHERE task_id = ? AND project_id = ?')
        .run(taskId, projectId);
      tasks = Number(t.changes);
      if (briefId) {
        const b = this.#db.raw
          .prepare('DELETE FROM creative_brief WHERE brief_id = ? AND project_id = ?')
          .run(briefId, projectId);
        briefs = Number(b.changes);
      }
    });
    return { tasks, briefs, plans };
  }

  /** 单条生产任务状态机：写入/更新 production_task。 */
  saveProductionTask(input: {
    taskId: string;
    projectId: string;
    skuId: string | null;
    workflowType?: string;
    refAnalysisId?: string | null;
    briefId?: string | null;
    providerId?: string | null;
    modelId?: string | null;
    state: string;
    attempts?: number;
    generationCost?: number | null;
    processingCost?: number | null;
    acceptedAssetId?: string | null;
  }): void {
    this.#db.raw
      .prepare(
        `INSERT INTO production_task (task_id, project_id, workflow_type, sku_id, brand_id,
           ref_analysis_id, brief_id, provider_id, model_id, prompt_version, tool_version,
           state, attempts, rejected_json, accepted_asset_id, accepted_export_id,
           generation_cost, processing_cost, created_at, updated_at)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
         ON CONFLICT(task_id) DO UPDATE SET state=excluded.state, attempts=excluded.attempts,
           accepted_asset_id=excluded.accepted_asset_id, generation_cost=excluded.generation_cost,
           processing_cost=excluded.processing_cost, updated_at=excluded.updated_at`,
      )
      .run(
        input.taskId,
        input.projectId,
        input.workflowType ?? 'BENCHMARK_TO_PRODUCT_TRUTH',
        input.skuId,
        null,
        input.refAnalysisId ?? null,
        input.briefId ?? null,
        input.providerId ?? null,
        input.modelId ?? null,
        '1',
        'lionos-cli-v1',
        input.state,
        input.attempts ?? 0,
        '[]',
        input.acceptedAssetId ?? null,
        null,
        input.generationCost ?? null,
        input.processingCost ?? null,
        this.#db.now(),
        this.#db.now(),
      );
  }

  getProductionTask(taskId: string): Record<string, unknown> | null {
    const r = this.#db.raw.prepare('SELECT * FROM production_task WHERE task_id = ?').get(taskId) as
      | Raw
      | undefined;
    if (!r) return null;
    return {
      taskId: str(r.task_id),
      projectId: str(r.project_id),
      skuId: str(r.sku_id),
      state: str(r.state),
      attempts: num(r.attempts),
      acceptedAssetId: nstr(r.accepted_asset_id),
      generationCost: r.generation_cost === null ? null : num(r.generation_cost),
      createdAt: str(r.created_at),
      updatedAt: str(r.updated_at),
    };
  }

  /** 版本回读：只查真实 timeline_version / final_export，不推断、不补造。 */
  listAssetVersions(assetId: string): Record<string, unknown>[] {
    return this.#db.raw
      .prepare(
        `SELECT e.export_id, e.timeline_id, e.channel, e.clean_export, e.width, e.height,
                e.duration_ms, e.codec, e.digest, e.rel_path, e.created_at AS export_created_at,
                t.version_no, t.tracks_json, t.created_at AS timeline_created_at
         FROM final_export e
         LEFT JOIN timeline_version t ON t.timeline_id = e.timeline_id
         WHERE e.asset_id = ?
         ORDER BY e.created_at DESC, e.export_id DESC`,
      )
      .all(assetId) as Record<string, unknown>[];
  }

  // ------------------------------------------------------------------ stats
  stats(): Record<string, number> {
    const tables = [
      'workspace',
      'project',
      'product_truth',
      'asset',
      'reference_video',
      'reference_analysis',
      'creative_strategy',
      'timeline_version',
      'qa_result',
      'final_export',
      'human_correction',
    ];
    const out: Record<string, number> = {};
    for (const t of tables) {
      const row = this.#db.raw.prepare(`SELECT COUNT(*) AS c FROM ${t}`).get() as Raw;
      out[t] = Number(row.c);
    }
    return out;
  }

  /**
   * LOOP27 工作台业务聚合（只读）。从现有 Authority 表取真实数据，
   * 不暴露 Provider / Worker / 凭证等技术状态；无数据时返回空数组与引导文案。
   */
  dashboardWorkspace(projectId?: string): {
    projectCount: number;
    activeTasks: { taskId: string; label: string; state: string; updatedAt: string }[];
    pendingReview: { assetId: string; label: string; createdAt: string }[];
    recentResults: { exportId: string; label: string; channel: string; createdAt: string }[];
    nextAction: string;
  } {
    const db = this.#db.raw;
    const projectCount = Number((db.prepare('SELECT COUNT(*) AS c FROM project').get() as Raw).c);
    // 只显示真正在执行的任务：BLOCKED/FAILED/EXPORTED 是历史终态，
    // 当成"进行中"会误导用户（LOOP27 UI 迭代第一轮抓到此问题）。
    const tasks = db.prepare(
      `SELECT task_id, workflow_type, state, updated_at FROM production_task
       WHERE state IN ('RUNNING','SUBMITTED','IN_PROGRESS','GENERATING','QUEUED')
       ORDER BY updated_at DESC LIMIT 5`,
    ).all() as Raw[];
    const activeTasks = tasks.map((t) => ({
      taskId: str(t.task_id), label: `${str(t.workflow_type || '创作任务')}`,
      state: str(t.state), updatedAt: str(t.updated_at),
    }));
    const assets = db.prepare(
      `SELECT asset_id, role, created_at FROM asset WHERE role IN ('AI_IMAGE','AI_SHOT')
       ORDER BY created_at DESC LIMIT 6`,
    ).all() as Raw[];
    const pendingReview = assets.map((a) => ({
      assetId: str(a.asset_id), label: str(a.role) === 'AI_IMAGE' ? '生成的商品图片' : '生成的视频镜头',
      createdAt: str(a.created_at),
    }));
    const exports = db.prepare(
      `SELECT export_id, channel, created_at FROM final_export ORDER BY created_at DESC LIMIT 4`,
    ).all() as Raw[];
    const recentResults = exports.map((e) => ({
      exportId: str(e.export_id), label: '成品导出', channel: str(e.channel),
      createdAt: str(e.created_at),
    }));
    const nextAction = activeTasks.length
      ? '查看正在进行的创作任务'
      : pendingReview.length
        ? '审核刚生成的图片和视频'
        : projectCount === 0
          ? '先创建一个项目并录入商品资料'
          : '从商品资料开始，生成一组商品营销图片';
    return { projectCount, activeTasks, pendingReview, recentResults, nextAction };
  }

  /**
   * LOOP27.1 AI 员工状态（只读）。从真实任务/生成/质检数据推导岗位状态，
   * 不新建员工表、不新建第二任务中心。无真实任务时 honest 返回 IDLE。
   */
  dashboardEmployees(): {
    employeeId: string | null; roleId: string; displayName: string; responsibility: string;
    status: 'IDLE' | 'RUNNING' | 'WAITING_APPROVAL' | 'DONE' | 'ERROR' | 'NOT_CONNECTED';
    isRealInstance: boolean;
    taskId: string | null; projectId: string | null; lastActivityAt: string | null;
    lastOutput: string | null; failureReason: string | null;
  }[] {
    const db = this.#db.raw;
    // LOOP27.1-FINAL：这是"岗位视图"，不是"真实员工实例"。
    // 数据库没有 employee Authority → employeeId 必须为 null，禁止虚构 emp_xxx。
    const roles = [
      { roleId: 'product_researcher', displayName: '商品研究员', responsibility: '商品事实与竞品研究', kinds: [] as string[], connected: false },
      { roleId: 'image_designer', displayName: '图片设计师', responsibility: '商品场景图与保真合成', kinds: ['IMAGE_GENERATION'], connected: true },
      { roleId: 'video_director', displayName: '视频导演', responsibility: '参考视频分析与镜头方案', kinds: ['VIDEO_ANALYSIS', 'CREATIVE_PLANNING'], connected: false },
      { roleId: 'video_producer', displayName: '视频制作员', responsibility: '生成动态镜头与导出成片', kinds: ['VIDEO_SHOT_GENERATION'], connected: true },
      { roleId: 'qa_inspector', displayName: '内容质检员', responsibility: '商品一致性与成片质检', kinds: ['QUALITY_CHECK'], connected: false },
      { roleId: 'creator_bd', displayName: '达人 BD', responsibility: '达人研究与建联', kinds: [] as string[], connected: false },
      { roleId: 'store_operator', displayName: '店铺运营', responsibility: 'TikTok Shop / 独立站运营', kinds: [] as string[], connected: false },
    ];
    return roles.map((r) => {
      const base = {
        employeeId: null as string | null, roleId: r.roleId, displayName: r.displayName,
        responsibility: r.responsibility, isRealInstance: false,
        taskId: null as string | null, projectId: null as string | null,
        lastActivityAt: null as string | null, lastOutput: null as string | null,
        failureReason: null as string | null,
      };
      if (!r.connected || r.kinds.length === 0) {
        return { ...base, status: 'NOT_CONNECTED' as const }; // 无真实后端→暂未接入
      }
      const marks = r.kinds.map(() => '?').join(',');
      const gr = db.prepare(
        `SELECT request_id, project_id, state, params_json, error, updated_at
         FROM generation_request WHERE kind IN (${marks}) ORDER BY updated_at DESC LIMIT 1`,
      ).get(...r.kinds) as Raw | undefined;
      if (!gr) return { ...base, status: 'IDLE' as const };
      const st = str(gr.state);
      // 状态语义修正：SUCCEEDED=已完成(DONE)，不是等待审核；BLOCKED/FAILED 才异常。
      const status: 'IDLE' | 'RUNNING' | 'WAITING_APPROVAL' | 'DONE' | 'ERROR' =
        ['SUBMITTED', 'RUNNING', 'IN_PROGRESS'].includes(st) ? 'RUNNING'
        : st === 'SUCCEEDED' ? 'DONE'
        : st === 'AWAITING_REVIEW' ? 'WAITING_APPROVAL'
        : ['FAILED', 'BLOCKED'].includes(st) ? 'ERROR' : 'IDLE';
      let output: string | null = null;
      try { output = (JSON.parse(str(gr.params_json) || '{}') as { outputAssetId?: string }).outputAssetId ?? null; } catch { /* ignore */ }
      return {
        ...base, status,
        taskId: str(gr.request_id), projectId: str(gr.project_id || '') || null,
        lastActivityAt: str(gr.updated_at) || null, lastOutput: output,
        failureReason: status === 'ERROR' ? (str(gr.error) || '处理失败') : null,
      };
    });
  }

  // ------------------------------------------------------- generation_request
  /** 记录一次生成请求（含被闸门拦下的）。state 只写真实状态，不写乐观值。 */
  saveGenerationRequest(row: GenerationRequestRow): GenerationRequestRow {
    const existing = this.#db.raw
      .prepare('SELECT request_id FROM generation_request WHERE request_id = ?')
      .get(row.requestId) as Raw | undefined;
    if (existing) {
      this.#db.raw
        .prepare(
          `UPDATE generation_request SET estimated_cost=?, actual_cost=?, provider_task_id=?,
             state=?, error=?, params_json=?, updated_at=? WHERE request_id=?`,
        )
        .run(
          row.estimatedCost,
          row.actualCost,
          row.providerTaskId,
          row.state,
          row.error,
          row.paramsJson,
          row.updatedAt,
          row.requestId,
        );
      return row;
    }
    if (!this.insertGenerationRequest(row)) {
      throw new Error(`生成请求编号已存在：${row.requestId}`);
    }
    return row;
  }

  /** Claim the request ID atomically before an external process is invoked. */
  insertGenerationRequest(row: GenerationRequestRow): boolean {
    const inserted = this.#db.raw
      .prepare(
        `INSERT INTO generation_request (request_id, project_id, provider_id, model_id, kind, prompt,
           params_json, estimated_cost, actual_cost, provider_task_id, state, error, created_at, updated_at)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(request_id) DO NOTHING`,
      )
      .run(
        row.requestId,
        row.projectId,
        row.providerId,
        row.modelId,
        row.kind,
        row.prompt,
        row.paramsJson,
        row.estimatedCost,
        row.actualCost,
        row.providerTaskId,
        row.state,
        row.error,
        row.createdAt,
        row.updatedAt,
      );
    return inserted.changes === 1;
  }

  listGenerationRequests(projectId: string): GenerationRequestRow[] {
    const rows = this.#db.raw
      .prepare('SELECT * FROM generation_request WHERE project_id = ? ORDER BY created_at DESC')
      .all(projectId) as Raw[];
    return rows.map((r) => ({
      requestId: str(r.request_id),
      projectId: str(r.project_id),
      providerId: str(r.provider_id),
      modelId: str(r.model_id),
      kind: str(r.kind),
      prompt: str(r.prompt),
      paramsJson: str(r.params_json),
      estimatedCost: num(r.estimated_cost),
      actualCost: num(r.actual_cost),
      providerTaskId: nstr(r.provider_task_id),
      state: str(r.state),
      error: nstr(r.error),
      createdAt: str(r.created_at),
      updatedAt: str(r.updated_at),
    }));
  }

  /**
   * 幂等查询：同一生成意图是否已经有一个仍然有效的 Provider Task。
   * 只认「已经拿到 provider_task_id」的行——没有 task_id 的失败尝试不算数。
   */
  findReusableGenerationByIntent(projectId: string, intentKey: string): GenerationRequestRow | null {
    const ACTIVE = new Set(['SUBMITTED', 'SUCCEEDED', 'IN_PROGRESS']);
    const hits: GenerationRequestRow[] = [];
    for (const row of this.listGenerationRequests(projectId)) {
      if (!row.providerTaskId || !ACTIVE.has(row.state)) continue;
      try {
        const p = JSON.parse(row.paramsJson || '{}') as { intentKey?: string };
        if (p.intentKey === intentKey) hits.push(row);
      } catch {
        // params_json 坏了就当这条不匹配，绝不让它挡住新提交
      }
    }
    if (hits.length === 0) return null;
    // 同一毫秒可能写入多条，created_at 会打平；必须再按 request_id 兜底排序，
    // 否则"最新版本"不确定，forceNew 重生成后可能复用回旧任务。
    hits.sort((a, b) =>
      a.createdAt === b.createdAt ? a.requestId.localeCompare(b.requestId) : a.createdAt.localeCompare(b.createdAt),
    );
    return hits[hits.length - 1]!;
  }

  getGenerationRequest(requestId: string): GenerationRequestRow | null {
    const r = this.#db.raw.prepare('SELECT * FROM generation_request WHERE request_id = ?').get(requestId) as
      | Raw
      | undefined;
    if (!r) return null;
    return {
      requestId: str(r.request_id),
      projectId: str(r.project_id),
      providerId: str(r.provider_id),
      modelId: str(r.model_id),
      kind: str(r.kind),
      prompt: str(r.prompt),
      paramsJson: str(r.params_json),
      estimatedCost: num(r.estimated_cost),
      actualCost: num(r.actual_cost),
      providerTaskId: nstr(r.provider_task_id),
      state: str(r.state),
      error: nstr(r.error),
      createdAt: str(r.created_at),
      updatedAt: str(r.updated_at),
    };
  }

  // 供主进程把绝对路径映射到 Works 相对路径
  workspaceDirFor(projectId: string): string {
    return path.join('projects', projectId);
  }

  ensureDir(absDir: string): void {
    fs.mkdirSync(absDir, { recursive: true });
  }
}

function assetCategory(role:string|null):string {
 switch(role){
   case 'voiceover':return 'GENERATED_VOICE';
   case 'MOTION_GRAPHIC':return 'ILLUSTRATED_DEMO';
   case 'MOTION_GUIDE':return 'PRODUCT_OPERATION_REFERENCE';
   case 'AI_SHOT':return 'GENERATED_VIDEO';
   case 'review_draft':return 'REVIEW_DRAFT';
   case 'LOCAL_EDIT_SOURCE':return 'EDIT_COPY';
   case 'BENCHMARK':return 'COMPETITOR_REFERENCE';
   case 'PRODUCT_REFERENCE':return 'PRODUCT_REFERENCE';
   case 'MOTION_REFERENCE':return 'PRODUCT_OPERATION_REFERENCE';
   default:return 'ORIGINAL_CAPTURE';
 }
}
