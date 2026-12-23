/**
 * Works 数据库（唯一业务资产库）。
 *
 * 位置：%LOCALAPPDATA%\LIONOS\data\works.db
 * 迁移：按 user_version 顺序应用，事务包裹，失败回滚。
 * 特性：WAL、外键、integrity_check、backup、crash recovery。
 *
 * 注意（ADR-002 D10）：本 schema 不存在 task_status / queue / agent 等字段。
 * 任务执行状态属于 Authority；这里只存业务资产与溯源外键。
 */

import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

export interface Migration {
  readonly version: number;
  readonly name: string;
  readonly sql: string;
}

const MIGRATIONS: Migration[] = [
  {
    version: 1,
    name: 'core_entities',
    sql: `
      CREATE TABLE workspace (
        workspace_id   TEXT PRIMARY KEY,
        name           TEXT NOT NULL,
        created_at     TEXT NOT NULL
      );

      CREATE TABLE customer (
        customer_id    TEXT PRIMARY KEY,
        workspace_id   TEXT NOT NULL REFERENCES workspace(workspace_id) ON DELETE CASCADE,
        name           TEXT NOT NULL,
        market         TEXT,
        created_at     TEXT NOT NULL
      );

      CREATE TABLE project (
        project_id     TEXT PRIMARY KEY,
        workspace_id   TEXT NOT NULL REFERENCES workspace(workspace_id) ON DELETE CASCADE,
        customer_id    TEXT REFERENCES customer(customer_id) ON DELETE SET NULL,
        name           TEXT NOT NULL,
        objective      TEXT,
        status         TEXT NOT NULL DEFAULT 'ACTIVE',
        created_at     TEXT NOT NULL,
        updated_at     TEXT NOT NULL
      );

      CREATE TABLE product_truth (
        sku_id              TEXT PRIMARY KEY,
        project_id          TEXT NOT NULL REFERENCES project(project_id) ON DELETE CASCADE,
        sku_code            TEXT NOT NULL,
        name                TEXT NOT NULL,
        category            TEXT,
        market              TEXT,
        language            TEXT,
        attributes_json     TEXT NOT NULL DEFAULT '{}',
        core_selling_points TEXT NOT NULL DEFAULT '[]',
        forbidden_claims    TEXT NOT NULL DEFAULT '[]',
        dimension_note      TEXT,
        material_note       TEXT,
        provenance          TEXT NOT NULL DEFAULT 'USER_SUPPLIED',
        verified            INTEGER NOT NULL DEFAULT 0,
        created_at          TEXT NOT NULL,
        updated_at          TEXT NOT NULL
      );

      CREATE TABLE asset (
        asset_id        TEXT PRIMARY KEY,
        project_id      TEXT NOT NULL REFERENCES project(project_id) ON DELETE CASCADE,
        sku_id          TEXT REFERENCES product_truth(sku_id) ON DELETE SET NULL,
        kind            TEXT NOT NULL,
        role            TEXT,
        digest          TEXT NOT NULL,
        rel_path        TEXT NOT NULL,
        bytes           INTEGER NOT NULL,
        width           INTEGER,
        height          INTEGER,
        duration_ms     INTEGER,
        created_at      TEXT NOT NULL,
        authority_task_id TEXT
      );

      CREATE TABLE human_correction (
        correction_id   TEXT PRIMARY KEY,
        project_id      TEXT NOT NULL REFERENCES project(project_id) ON DELETE CASCADE,
        target_kind     TEXT NOT NULL,
        target_id       TEXT NOT NULL,
        before_json     TEXT,
        after_json      TEXT,
        reason          TEXT,
        created_at      TEXT NOT NULL
      );
    `,
  },
  {
    version: 2,
    name: 'intelligence_and_creative',
    sql: `
      CREATE TABLE competitor_source (
        source_id      TEXT PRIMARY KEY,
        project_id     TEXT NOT NULL REFERENCES project(project_id) ON DELETE CASCADE,
        platform       TEXT NOT NULL,
        query          TEXT,
        region         TEXT,
        collected_at   TEXT NOT NULL,
        collection_method TEXT NOT NULL,
        auth_state     TEXT NOT NULL,
        notes          TEXT
      );

      CREATE TABLE reference_video (
        ref_id          TEXT PRIMARY KEY,
        project_id      TEXT NOT NULL REFERENCES project(project_id) ON DELETE CASCADE,
        source_id       TEXT REFERENCES competitor_source(source_id) ON DELETE SET NULL,
        platform        TEXT NOT NULL,
        source_url      TEXT NOT NULL,
        title           TEXT,
        creator         TEXT,
        published_at    TEXT,
        collected_at    TEXT NOT NULL,
        duration_ms     INTEGER,
        views           INTEGER,
        likes           INTEGER,
        comments        INTEGER,
        shares          INTEGER,
        engagement_rate REAL,
        ad_status       TEXT NOT NULL DEFAULT 'ORGANIC',
        metrics_available TEXT NOT NULL DEFAULT 'UNAVAILABLE',
        collection_method TEXT NOT NULL,
        confidence      REAL,
        raw_json        TEXT NOT NULL DEFAULT '{}',
        local_asset_id  TEXT
      );

      CREATE TABLE reference_analysis (
        analysis_id    TEXT PRIMARY KEY,
        ref_id         TEXT NOT NULL REFERENCES reference_video(ref_id) ON DELETE CASCADE,
        model_id       TEXT NOT NULL,
        created_at     TEXT NOT NULL,
        duration_ms    INTEGER,
        shot_count     INTEGER NOT NULL DEFAULT 0,
        hook_text      TEXT,
        structure_json TEXT NOT NULL DEFAULT '[]',
        summary_json   TEXT NOT NULL DEFAULT '{}'
      );

      CREATE TABLE reference_shot (
        shot_id        TEXT PRIMARY KEY,
        analysis_id    TEXT NOT NULL REFERENCES reference_analysis(analysis_id) ON DELETE CASCADE,
        idx            INTEGER NOT NULL,
        start_ms       INTEGER NOT NULL,
        end_ms         INTEGER NOT NULL,
        shot_type      TEXT,
        visual_desc    TEXT,
        camera_motion  TEXT,
        creator_action TEXT,
        product_action TEXT,
        product_visibility TEXT,
        on_screen_text TEXT,
        spoken_dialogue TEXT,
        audio_note     TEXT,
        hook_role      TEXT,
        emotional_tone TEXT,
        transition     TEXT,
        frame_ref      TEXT
      );

      CREATE TABLE creative_strategy (
        strategy_id    TEXT PRIMARY KEY,
        project_id     TEXT NOT NULL REFERENCES project(project_id) ON DELETE CASCADE,
        ref_analysis_id TEXT REFERENCES reference_analysis(analysis_id) ON DELETE SET NULL,
        model_id       TEXT NOT NULL,
        persona        TEXT,
        hook           TEXT,
        script         TEXT,
        shot_plan_json TEXT NOT NULL DEFAULT '[]',
        voice_strategy TEXT,
        subtitle_style TEXT,
        cta            TEXT,
        risk_notes     TEXT,
        truth_check    TEXT,
        created_at     TEXT NOT NULL
      );

      CREATE TABLE creator_profile (
        creator_id     TEXT PRIMARY KEY,
        project_id     TEXT NOT NULL REFERENCES project(project_id) ON DELETE CASCADE,
        mode           TEXT NOT NULL,
        display_name   TEXT NOT NULL,
        reference_asset_id TEXT,
        consent_note   TEXT,
        disclosure_required INTEGER NOT NULL DEFAULT 1,
        created_at     TEXT NOT NULL
      );

      CREATE TABLE generation_request (
        request_id     TEXT PRIMARY KEY,
        project_id     TEXT NOT NULL REFERENCES project(project_id) ON DELETE CASCADE,
        provider_id    TEXT NOT NULL,
        model_id       TEXT NOT NULL,
        kind           TEXT NOT NULL,
        prompt         TEXT,
        params_json    TEXT NOT NULL DEFAULT '{}',
        estimated_cost REAL NOT NULL DEFAULT 0,
        actual_cost    REAL,
        provider_task_id TEXT,
        state          TEXT NOT NULL,
        error          TEXT,
        created_at     TEXT NOT NULL,
        updated_at     TEXT NOT NULL
      );

      CREATE TABLE model_version (
        model_version_id TEXT PRIMARY KEY,
        component        TEXT NOT NULL,
        model_id         TEXT NOT NULL,
        version          TEXT,
        device           TEXT,
        first_seen_at    TEXT NOT NULL,
        notes            TEXT
      );
    `,
  },
  {
    version: 3,
    name: 'timeline_qa_export',
    sql: `
      CREATE TABLE timeline_version (
        timeline_id    TEXT PRIMARY KEY,
        project_id     TEXT NOT NULL REFERENCES project(project_id) ON DELETE CASCADE,
        version_no     INTEGER NOT NULL,
        width          INTEGER NOT NULL,
        height         INTEGER NOT NULL,
        fps            INTEGER NOT NULL,
        duration_ms    INTEGER NOT NULL,
        tracks_json    TEXT NOT NULL DEFAULT '[]',
        created_at     TEXT NOT NULL
      );

      CREATE TABLE subtitle_version (
        subtitle_id    TEXT PRIMARY KEY,
        project_id     TEXT NOT NULL REFERENCES project(project_id) ON DELETE CASCADE,
        timeline_id    TEXT REFERENCES timeline_version(timeline_id) ON DELETE SET NULL,
        version_no     INTEGER NOT NULL,
        style_preset   TEXT NOT NULL,
        cues_json      TEXT NOT NULL DEFAULT '[]',
        created_at     TEXT NOT NULL
      );

      CREATE TABLE qa_result (
        qa_id          TEXT PRIMARY KEY,
        project_id     TEXT NOT NULL REFERENCES project(project_id) ON DELETE CASCADE,
        target_asset_id TEXT,
        preset         TEXT NOT NULL,
        passed         INTEGER NOT NULL,
        score_json     TEXT NOT NULL DEFAULT '{}',
        findings_json  TEXT NOT NULL DEFAULT '[]',
        model_scores   TEXT,
        human_approved INTEGER NOT NULL DEFAULT 0,
        created_at     TEXT NOT NULL
      );

      CREATE TABLE human_decision (
        decision_id    TEXT PRIMARY KEY,
        project_id     TEXT NOT NULL REFERENCES project(project_id) ON DELETE CASCADE,
        stage          TEXT NOT NULL,
        subject        TEXT,
        decision       TEXT NOT NULL,
        rationale      TEXT,
        created_at     TEXT NOT NULL
      );

      CREATE TABLE final_export (
        export_id      TEXT PRIMARY KEY,
        project_id     TEXT NOT NULL REFERENCES project(project_id) ON DELETE CASCADE,
        timeline_id    TEXT,
        asset_id       TEXT,
        channel        TEXT,
        width          INTEGER,
        height         INTEGER,
        duration_ms    INTEGER,
        codec          TEXT,
        digest         TEXT NOT NULL,
        rel_path       TEXT NOT NULL,
        qa_id          TEXT,
        clean_export   INTEGER NOT NULL DEFAULT 0,
        created_at     TEXT NOT NULL
      );

      CREATE TABLE outcome_record (
        outcome_id     TEXT PRIMARY KEY,
        project_id     TEXT NOT NULL REFERENCES project(project_id) ON DELETE CASCADE,
        export_id      TEXT REFERENCES final_export(export_id) ON DELETE SET NULL,
        metric         TEXT NOT NULL,
        value          REAL,
        measured_at    TEXT NOT NULL,
        note           TEXT
      );

      CREATE INDEX idx_asset_project ON asset(project_id, kind);
      CREATE INDEX idx_ref_project ON reference_video(project_id, platform);
      CREATE INDEX idx_shot_analysis ON reference_shot(analysis_id, idx);
      CREATE INDEX idx_timeline_project ON timeline_version(project_id, version_no);
    `,
  },
  /**
   * v4：estimated_cost 允许 NULL。
   * 语义：NULL = 单价未核实，不是"成本为 0"。用 0 冒充未知会污染成本核算。
   */
  {
    version: 4,
    name: 'generation_request_nullable_estimate',
    sql: `
      ALTER TABLE generation_request RENAME TO generation_request_v3;

      CREATE TABLE generation_request (
        request_id     TEXT PRIMARY KEY,
        project_id     TEXT NOT NULL REFERENCES project(project_id) ON DELETE CASCADE,
        provider_id    TEXT NOT NULL,
        model_id       TEXT NOT NULL,
        kind           TEXT NOT NULL,
        prompt         TEXT,
        params_json    TEXT NOT NULL DEFAULT '{}',
        estimated_cost REAL,
        actual_cost    REAL,
        provider_task_id TEXT,
        state          TEXT NOT NULL,
        error          TEXT,
        created_at     TEXT NOT NULL,
        updated_at     TEXT NOT NULL
      );

      INSERT INTO generation_request (request_id, project_id, provider_id, model_id, kind, prompt,
        params_json, estimated_cost, actual_cost, provider_task_id, state, error, created_at, updated_at)
      SELECT request_id, project_id, provider_id, model_id, kind, prompt,
        params_json, estimated_cost, actual_cost, provider_task_id, state, error, created_at, updated_at
      FROM generation_request_v3;

      DROP TABLE generation_request_v3;

      CREATE INDEX idx_generation_project ON generation_request(project_id, state);
    `,
  },
  /**
   * v5：LOOP22 创意生产引擎。
   *
   * 只新增表，不改动任何既有列 —— 迁移可回滚，老数据零影响。
   * 分包：
   *  - product_dna_ext / brand_dna：商品与品牌事实（不与 product_truth 重复存储，只补其缺字段）
   *  - creative_brief：对标分析 → 创作方案的结构化产物
   *  - production_task / production_shot：生产任务与镜头级状态（镜头级重试/替换的基础）
   *  - edit_template：剪辑经验模板（可复用创作经验）
   *  - asset_lineage：素材血缘（原始 → AI → 人工 → 交付）
   */
  {
    version: 5,
    name: 'creative_production_engine',
    sql: `
      CREATE TABLE product_dna_ext (
        sku_id            TEXT PRIMARY KEY REFERENCES product_truth(sku_id) ON DELETE CASCADE,
        structure_note    TEXT,
        features_json     TEXT NOT NULL DEFAULT '[]',
        accessories_json  TEXT NOT NULL DEFAULT '[]',
        usage_note        TEXT,
        colors_json       TEXT NOT NULL DEFAULT '[]',
        dimensions_json   TEXT NOT NULL DEFAULT '{}',
        materials_json    TEXT NOT NULL DEFAULT '[]',
        reference_asset_ids_json TEXT NOT NULL DEFAULT '[]',
        completeness      REAL NOT NULL DEFAULT 0,
        updated_at        TEXT NOT NULL
      );

      CREATE TABLE brand_dna (
        brand_id          TEXT PRIMARY KEY,
        project_id        TEXT NOT NULL REFERENCES project(project_id) ON DELETE CASCADE,
        brand_name        TEXT NOT NULL,
        logo_asset_id     TEXT REFERENCES asset(asset_id) ON DELETE SET NULL,
        colors_json       TEXT NOT NULL DEFAULT '[]',
        fonts_json        TEXT NOT NULL DEFAULT '[]',
        brand_voice       TEXT,
        description       TEXT,
        target_market     TEXT,
        approved_copy_json TEXT NOT NULL DEFAULT '[]',
        forbidden_copy_json TEXT NOT NULL DEFAULT '[]',
        visual_guidelines TEXT,
        provenance        TEXT NOT NULL DEFAULT 'USER_SUPPLIED',
        completeness      REAL NOT NULL DEFAULT 0,
        created_at        TEXT NOT NULL,
        updated_at        TEXT NOT NULL
      );

      CREATE TABLE creative_brief (
        brief_id          TEXT PRIMARY KEY,
        project_id        TEXT NOT NULL REFERENCES project(project_id) ON DELETE CASCADE,
        workflow_type     TEXT NOT NULL,
        ref_analysis_id   TEXT REFERENCES reference_analysis(analysis_id) ON DELETE SET NULL,
        sku_id            TEXT REFERENCES product_truth(sku_id) ON DELETE SET NULL,
        brand_id          TEXT REFERENCES brand_dna(brand_id) ON DELETE SET NULL,
        objective         TEXT,
        keep_json         TEXT NOT NULL DEFAULT '[]',
        borrow_json       TEXT NOT NULL DEFAULT '[]',
        replace_json      TEXT NOT NULL DEFAULT '[]',
        forbid_json       TEXT NOT NULL DEFAULT '[]',
        prompt_skeleton   TEXT,
        prompt_variables_json TEXT NOT NULL DEFAULT '{}',
        qc_criteria_json  TEXT NOT NULL DEFAULT '[]',
        generator         TEXT NOT NULL DEFAULT 'DETERMINISTIC',
        created_at        TEXT NOT NULL
      );

      CREATE TABLE production_task (
        task_id           TEXT PRIMARY KEY,
        project_id        TEXT NOT NULL REFERENCES project(project_id) ON DELETE CASCADE,
        workflow_type     TEXT NOT NULL,
        sku_id            TEXT REFERENCES product_truth(sku_id) ON DELETE SET NULL,
        brand_id          TEXT REFERENCES brand_dna(brand_id) ON DELETE SET NULL,
        ref_analysis_id   TEXT REFERENCES reference_analysis(analysis_id) ON DELETE SET NULL,
        brief_id          TEXT REFERENCES creative_brief(brief_id) ON DELETE SET NULL,
        provider_id       TEXT,
        model_id          TEXT,
        prompt_version    TEXT,
        tool_version      TEXT,
        state             TEXT NOT NULL,
        attempts          INTEGER NOT NULL DEFAULT 0,
        rejected_json     TEXT NOT NULL DEFAULT '[]',
        accepted_asset_id TEXT REFERENCES asset(asset_id) ON DELETE SET NULL,
        accepted_export_id TEXT REFERENCES final_export(export_id) ON DELETE SET NULL,
        generation_cost   REAL,
        processing_cost   REAL,
        human_time_min    REAL,
        final_status      TEXT NOT NULL DEFAULT 'OPEN',
        customer_feedback TEXT,
        marketing_outcome TEXT,
        created_at        TEXT NOT NULL,
        updated_at        TEXT NOT NULL
      );

      CREATE TABLE production_shot (
        shot_id           TEXT PRIMARY KEY,
        task_id           TEXT NOT NULL REFERENCES production_task(task_id) ON DELETE CASCADE,
        idx               INTEGER NOT NULL,
        start_ms          INTEGER NOT NULL,
        end_ms            INTEGER NOT NULL,
        purpose           TEXT,
        prompt            TEXT,
        ref_asset_ids_json TEXT NOT NULL DEFAULT '[]',
        provider_id       TEXT,
        model_id          TEXT,
        provider_task_id  TEXT,
        state             TEXT NOT NULL DEFAULT 'PLANNED',
        attempts          INTEGER NOT NULL DEFAULT 0,
        output_asset_id   TEXT REFERENCES asset(asset_id) ON DELETE SET NULL,
        qa_id             TEXT REFERENCES qa_result(qa_id) ON DELETE SET NULL,
        error             TEXT,
        created_at        TEXT NOT NULL,
        updated_at        TEXT NOT NULL
      );

      CREATE TABLE edit_template (
        template_id       TEXT PRIMARY KEY,
        name              TEXT NOT NULL,
        version           TEXT NOT NULL,
        workflow_type     TEXT NOT NULL,
        category          TEXT,
        platform          TEXT,
        target_duration_ms INTEGER,
        shot_structure_json TEXT NOT NULL DEFAULT '[]',
        asset_requirements TEXT,
        usage_note        TEXT,
        usage_count       INTEGER NOT NULL DEFAULT 0,
        adopted_count     INTEGER NOT NULL DEFAULT 0,
        avg_human_correction_min REAL,
        created_at        TEXT NOT NULL
      );

      CREATE TABLE asset_lineage (
        lineage_id        TEXT PRIMARY KEY,
        child_asset_id    TEXT NOT NULL REFERENCES asset(asset_id) ON DELETE CASCADE,
        parent_asset_id   TEXT REFERENCES asset(asset_id) ON DELETE SET NULL,
        relation          TEXT NOT NULL,
        task_id           TEXT REFERENCES production_task(task_id) ON DELETE SET NULL,
        note              TEXT,
        created_at        TEXT NOT NULL
      );

      CREATE INDEX idx_brand_project ON brand_dna(project_id);
      CREATE INDEX idx_brief_project ON creative_brief(project_id, workflow_type);
      CREATE INDEX idx_ptask_project ON production_task(project_id, state);
      CREATE INDEX idx_pshot_task ON production_shot(task_id, idx);
      CREATE INDEX idx_lineage_child ON asset_lineage(child_asset_id);
    `,
  },
  {
    version: 6,
    name: 'identity_tenant_and_reality_operations',
    sql: `
      CREATE TABLE identity_user (
        user_id      TEXT PRIMARY KEY,
        display_name TEXT NOT NULL,
        os_user      TEXT,
        created_at   TEXT NOT NULL
      );

      CREATE TABLE user_credential (
        user_id    TEXT PRIMARY KEY REFERENCES identity_user(user_id) ON DELETE CASCADE,
        salt       TEXT NOT NULL,
        hash       TEXT NOT NULL,
        algo       TEXT NOT NULL DEFAULT 'scrypt-sha256-64',
        created_at TEXT NOT NULL
      );

      CREATE TABLE workspace_member (
        workspace_id TEXT NOT NULL REFERENCES workspace(workspace_id) ON DELETE CASCADE,
        user_id      TEXT NOT NULL REFERENCES identity_user(user_id) ON DELETE CASCADE,
        role         TEXT NOT NULL CHECK (role IN ('OWNER','ADMIN','EDITOR','VIEWER')),
        created_at   TEXT NOT NULL,
        PRIMARY KEY (workspace_id, user_id)
      );

      CREATE TABLE auth_session (
        session_id      TEXT PRIMARY KEY,
        token_hash      TEXT NOT NULL UNIQUE,
        user_id         TEXT NOT NULL REFERENCES identity_user(user_id) ON DELETE CASCADE,
        workspace_id    TEXT NOT NULL REFERENCES workspace(workspace_id) ON DELETE CASCADE,
        web_contents_id INTEGER NOT NULL,
        created_at      TEXT NOT NULL,
        last_used_at    TEXT NOT NULL,
        revoked_at      TEXT
      );

      CREATE TABLE brand_profile (
        brand_id     TEXT PRIMARY KEY,
        workspace_id TEXT NOT NULL REFERENCES workspace(workspace_id) ON DELETE CASCADE,
        customer_id  TEXT REFERENCES customer(customer_id) ON DELETE SET NULL,
        brand_name   TEXT NOT NULL,
        notes        TEXT,
        created_at   TEXT NOT NULL,
        updated_at   TEXT NOT NULL
      );

      CREATE TABLE specimen (
        specimen_id  TEXT PRIMARY KEY,
        workspace_id TEXT NOT NULL REFERENCES workspace(workspace_id) ON DELETE CASCADE,
        sku_id       TEXT NOT NULL REFERENCES product_truth(sku_id) ON DELETE CASCADE,
        label        TEXT NOT NULL,
        notes        TEXT,
        status       TEXT NOT NULL DEFAULT 'ACTIVE',
        created_at   TEXT NOT NULL,
        updated_at   TEXT NOT NULL
      );

      CREATE TABLE founder_media (
        media_id       TEXT PRIMARY KEY,
        project_id     TEXT NOT NULL REFERENCES project(project_id) ON DELETE CASCADE,
        sku_id         TEXT REFERENCES product_truth(sku_id) ON DELETE SET NULL,
        media_kind     TEXT NOT NULL CHECK (media_kind IN ('IMAGE','VIDEO','AUDIO','FRAME')),
        source_category TEXT NOT NULL DEFAULT 'ORIGINAL_CAPTURE',
        rel_path       TEXT NOT NULL,
        sha256         TEXT NOT NULL,
        bytes          INTEGER NOT NULL,
        width          INTEGER,
        height         INTEGER,
        duration_ms    INTEGER,
        transcript     TEXT,
        note           TEXT,
        created_at     TEXT NOT NULL
      );

      CREATE TABLE founder_region (
        region_id  TEXT PRIMARY KEY,
        media_id   TEXT NOT NULL REFERENCES founder_media(media_id) ON DELETE CASCADE,
        x          INTEGER NOT NULL,
        y          INTEGER NOT NULL,
        w          INTEGER NOT NULL,
        h          INTEGER NOT NULL,
        source_w   INTEGER NOT NULL,
        source_h   INTEGER NOT NULL,
        note       TEXT,
        created_at TEXT NOT NULL
      );

      CREATE TABLE knowledge_audit (
        audit_id    TEXT PRIMARY KEY,
        target_kind TEXT NOT NULL,
        target_id   TEXT NOT NULL,
        action      TEXT NOT NULL,
        actor_id    TEXT NOT NULL,
        from_status TEXT,
        to_status   TEXT,
        reason      TEXT,
        created_at  TEXT NOT NULL
      );

      CREATE INDEX idx_ws_member_user ON workspace_member(user_id);
      CREATE INDEX idx_auth_session_token ON auth_session(token_hash);
      CREATE INDEX idx_brand_ws ON brand_profile(workspace_id, customer_id);
      CREATE INDEX idx_specimen_sku ON specimen(sku_id);
      CREATE INDEX idx_founder_media_project ON founder_media(project_id, created_at);
      CREATE INDEX idx_founder_region_media ON founder_region(media_id);
      CREATE INDEX idx_knowledge_audit_target ON knowledge_audit(target_kind, target_id);

      ALTER TABLE product_truth ADD COLUMN customer_id TEXT REFERENCES customer(customer_id) ON DELETE SET NULL;
      ALTER TABLE product_truth ADD COLUMN brand_id TEXT REFERENCES brand_profile(brand_id) ON DELETE SET NULL;
      ALTER TABLE asset ADD COLUMN source_category TEXT NOT NULL DEFAULT 'ORIGINAL_CAPTURE';
      ALTER TABLE outcome_record ADD COLUMN created_at TEXT;
      ALTER TABLE outcome_record ADD COLUMN source TEXT;
      UPDATE outcome_record SET created_at = measured_at WHERE created_at IS NULL;

      INSERT OR IGNORE INTO customer (customer_id, workspace_id, name, market, created_at)
      SELECT 'cus_internal_legacy', workspace_id, '内部历史资料（非付费客户）', 'INTERNAL', datetime('now')
      FROM workspace ORDER BY created_at ASC LIMIT 1;

      INSERT OR IGNORE INTO brand_profile (brand_id, workspace_id, customer_id, brand_name, notes, created_at, updated_at)
      SELECT 'brd_internal_legacy', workspace_id, 'cus_internal_legacy', '内部历史品牌（非付费客户）',
             'LOOP32 迁移：历史商品归入 INTERNAL，不对外公开', datetime('now'), datetime('now')
      FROM workspace ORDER BY created_at ASC LIMIT 1;

      UPDATE product_truth
      SET customer_id = 'cus_internal_legacy', brand_id = 'brd_internal_legacy'
      WHERE customer_id IS NULL AND brand_id IS NULL;
    `,
  },
  {
    version: 7,
    name: 'customer_level_acl',
    sql: `
      -- 客户级授权：工作区隔离不足以保证「同工作区内不同客户互不可见」。
      -- OWNER 由代码层全放行；其余角色必须在此表显式授权，默认拒绝。
      CREATE TABLE customer_acl (
        acl_id       TEXT PRIMARY KEY,
        workspace_id TEXT NOT NULL REFERENCES workspace(workspace_id) ON DELETE CASCADE,
        customer_id  TEXT NOT NULL REFERENCES customer(customer_id) ON DELETE CASCADE,
        user_id      TEXT NOT NULL REFERENCES identity_user(user_id) ON DELETE CASCADE,
        permission   TEXT NOT NULL DEFAULT 'READ' CHECK (permission IN ('READ','WRITE')),
        granted_by   TEXT NOT NULL,
        created_at   TEXT NOT NULL,
        UNIQUE (customer_id, user_id)
      );

      CREATE INDEX idx_customer_acl_user ON customer_acl(user_id, workspace_id);
      CREATE INDEX idx_customer_acl_customer ON customer_acl(customer_id);

      -- 迁移幂等且不破坏历史可见性：v7 之前已存在的客户，对当时已有成员保持可见。
      -- 新客户不会被自动授权，必须由 OWNER/ADMIN 显式 grant。
      INSERT OR IGNORE INTO customer_acl
        (acl_id, workspace_id, customer_id, user_id, permission, granted_by, created_at)
      SELECT 'acl_legacy_' || c.customer_id || '_' || m.user_id,
             c.workspace_id, c.customer_id, m.user_id, 'WRITE', 'MIGRATION_V7', datetime('now')
      FROM customer c JOIN workspace_member m ON m.workspace_id = c.workspace_id;
    `,
  },
  {
    version: 8,
    name: 'business_os_loop33',
    sql: `
      -- LOOP33：商业操作系统增量迁移。只新增表/列/索引，不 UPDATE 或 DELETE 任何历史行。
      -- 会话持久化：解决「100 条消息重启即丢」，原始消息不被覆盖。
      CREATE TABLE conversation_message (
        message_id   TEXT PRIMARY KEY,
        session_id   TEXT NOT NULL DEFAULT 'default',
        workspace_id TEXT,
        project_id   TEXT,
        role         TEXT NOT NULL CHECK (role IN ('user','assistant','tool','system')),
        content      TEXT NOT NULL,
        meta_json    TEXT,
        created_at   TEXT NOT NULL
      );
      CREATE INDEX idx_conv_session ON conversation_message(session_id, created_at DESC);

      -- 岗位任务 Authority：六个角色共用同一 runtime / 同一任务表，不建第二套运行时。
      CREATE TABLE role_task (
        task_id       TEXT PRIMARY KEY,
        workspace_id  TEXT NOT NULL,
        project_id    TEXT,
        customer_id   TEXT,
        role_id       TEXT NOT NULL,
        intent        TEXT NOT NULL,
        state         TEXT NOT NULL DEFAULT 'QUEUED'
                      CHECK (state IN ('QUEUED','RUNNING','SUCCEEDED','FAILED','NEEDS_HUMAN','BLOCKED')),
        input_json    TEXT,
        output_json   TEXT,
        evidence_json TEXT,
        cost_json     TEXT NOT NULL DEFAULT '{}',
        created_by    TEXT NOT NULL,
        created_at    TEXT NOT NULL,
        updated_at    TEXT NOT NULL
      );
      CREATE INDEX idx_role_task_scope ON role_task(workspace_id, project_id, created_at DESC);

      -- 统一 QA 编排结果：覆盖所有生产路线，非 PASS 不得成为正式合格交付物。
      CREATE TABLE qa_gate_result (
        gate_id        TEXT PRIMARY KEY,
        route          TEXT NOT NULL,
        project_id     TEXT,
        asset_id       TEXT,
        verdict        TEXT NOT NULL CHECK (verdict IN ('PASS','REJECT','NEEDS_HUMAN','NOT_DETERMINED','BLOCKED')),
        reason         TEXT NOT NULL,
        evidence_json  TEXT,
        rule_signature TEXT,
        created_at     TEXT NOT NULL
      );
      CREATE INDEX idx_qa_gate_route ON qa_gate_result(route, created_at DESC);

      -- 历史项目归属审计：记录每次绑定的操作人与时间，不自动猜测客户。
      CREATE TABLE project_binding_audit (
        audit_id    TEXT PRIMARY KEY,
        project_id  TEXT NOT NULL,
        customer_id TEXT,
        actor_id    TEXT NOT NULL,
        action      TEXT NOT NULL,
        reason      TEXT,
        created_at  TEXT NOT NULL
      );
      CREATE INDEX idx_bind_project ON project_binding_audit(project_id, created_at DESC);

      -- 结果洞察：小样本必须标 LOW_SAMPLE，禁止一条内容成功就改全公司规则。
      CREATE TABLE outcome_insight (
        insight_id    TEXT PRIMARY KEY,
        workspace_id  TEXT NOT NULL,
        customer_id   TEXT,
        scope         TEXT NOT NULL,
        sample_size   INTEGER NOT NULL,
        confidence    TEXT NOT NULL CHECK (confidence IN ('LOW_SAMPLE','MODERATE','HIGH')),
        finding_json  TEXT NOT NULL,
        evidence_json TEXT,
        version_no    INTEGER NOT NULL DEFAULT 1,
        created_at    TEXT NOT NULL
      );
      CREATE INDEX idx_insight_scope ON outcome_insight(workspace_id, scope, version_no DESC);

      -- 知识 Scope / 版本 / 状态：原始 before_json 保持不变，只追加治理字段。
      ALTER TABLE human_correction ADD COLUMN knowledge_scope TEXT NOT NULL DEFAULT 'FOUNDER';
      ALTER TABLE human_correction ADD COLUMN version_no INTEGER NOT NULL DEFAULT 1;
      ALTER TABLE human_correction ADD COLUMN status TEXT NOT NULL DEFAULT 'PENDING_VERIFICATION';
      ALTER TABLE human_correction ADD COLUMN actor_id TEXT;
      ALTER TABLE human_correction ADD COLUMN evidence_ref TEXT;

      -- Founder 多模态：media_kind 的 CHECK 保持原四基类，细分类与分析结果追加在扩展列。
      ALTER TABLE founder_media ADD COLUMN media_kind_ext TEXT;
      ALTER TABLE founder_media ADD COLUMN analysis_json TEXT;
      ALTER TABLE founder_media ADD COLUMN source_ref TEXT;
    `,
  },
  {
    version: 9,
    name: 'companion_knowledge_loop35',
    sql: `
      -- LOOP35：软件知识库落库。由 tools/loop35_generate_knowledge.py 扫描源码生成，
      -- 主进程在启动时幂等 upsert。来源可溯源，禁止手工编造条目。
      CREATE TABLE IF NOT EXISTS software_knowledge (
        knowledge_id   TEXT PRIMARY KEY,
        scope          TEXT NOT NULL,
        page           TEXT NOT NULL DEFAULT 'N/A',
        intent         TEXT NOT NULL,
        keywords_json  TEXT NOT NULL DEFAULT '[]',
        question       TEXT NOT NULL,
        answer         TEXT NOT NULL,
        steps_json     TEXT NOT NULL DEFAULT '[]',
        boundaries_json TEXT NOT NULL DEFAULT '[]',
        tone           TEXT NOT NULL DEFAULT 'neutral',
        source         TEXT NOT NULL DEFAULT 'UNKNOWN',
        created_at     TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_sk_scope ON software_knowledge(scope);

      -- 伴侣会话语音/引导偏好（本地，不跨客户共享）。
      CREATE TABLE IF NOT EXISTS companion_preference (
        pref_key   TEXT PRIMARY KEY,
        pref_value TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
    `,
  },
  {
    version: 10,
    name: 'visible_credit_ledger_loop05',
    sql: `
      -- LOOP05：客户可见积分。1 元 = 30 积分；外部调用按实测成本 2 倍扣分；
      -- 内置本地能力不产生账目、不在客户界面显示。
      CREATE TABLE credit_account (
        account_id       TEXT PRIMARY KEY,
        balance          INTEGER NOT NULL CHECK (balance >= 0),
        opening_balance  INTEGER NOT NULL,
        currency         TEXT NOT NULL DEFAULT 'CNY',
        updated_at       TEXT NOT NULL
      );
      CREATE TABLE credit_entry (
        entry_id         TEXT PRIMARY KEY,
        request_id       TEXT NOT NULL UNIQUE,
        provider_id      TEXT NOT NULL,
        model_id         TEXT NOT NULL DEFAULT '',
        provider_kind    TEXT NOT NULL CHECK (provider_kind IN ('IMAGE','VIDEO','LLM')),
        cost_cny         REAL NOT NULL,
        points           INTEGER NOT NULL CHECK (points > 0),
        created_at       TEXT NOT NULL,
        note             TEXT NOT NULL DEFAULT ''
      );
      CREATE INDEX idx_credit_entry_created ON credit_entry(created_at DESC);
      INSERT OR IGNORE INTO credit_account
        (account_id, balance, opening_balance, currency, updated_at)
      VALUES ('local', 6000, 6000, 'CNY', datetime('now'));
    `,
  },
  {
    version: 11,
    name: 'content_factory_generalization',
    sql: `
      -- 通用内容工厂：tenant 复用 workspace 作为容器，不建立第二套业务 Authority。
      -- 所有客户私有实体带 workspace_id + customer_id，查询必须双键过滤。
      CREATE TABLE tenant_profile (
        tenant_id      TEXT PRIMARY KEY,
        workspace_id   TEXT NOT NULL REFERENCES workspace(workspace_id),
        display_name   TEXT NOT NULL,
        industry       TEXT NOT NULL DEFAULT '',
        region         TEXT NOT NULL DEFAULT '',
        created_at     TEXT NOT NULL
      );
      CREATE TABLE audience (
        audience_id    TEXT PRIMARY KEY,
        workspace_id   TEXT NOT NULL REFERENCES workspace(workspace_id),
        customer_id    TEXT NOT NULL REFERENCES customer(customer_id),
        name           TEXT NOT NULL,
        persona_json   TEXT NOT NULL DEFAULT '{}',
        locale         TEXT NOT NULL DEFAULT '',
        created_at     TEXT NOT NULL
      );
      CREATE TABLE campaign (
        campaign_id    TEXT PRIMARY KEY,
        workspace_id   TEXT NOT NULL REFERENCES workspace(workspace_id),
        customer_id    TEXT NOT NULL REFERENCES customer(customer_id),
        brand_id       TEXT NOT NULL DEFAULT '',
        name           TEXT NOT NULL,
        goal_json      TEXT NOT NULL DEFAULT '{}',
        market         TEXT NOT NULL DEFAULT '',
        start_at       TEXT NOT NULL DEFAULT '',
        end_at         TEXT NOT NULL DEFAULT '',
        created_at     TEXT NOT NULL
      );
      CREATE TABLE storyboard (
        storyboard_id  TEXT PRIMARY KEY,
        workspace_id   TEXT NOT NULL REFERENCES workspace(workspace_id),
        customer_id    TEXT NOT NULL REFERENCES customer(customer_id),
        project_id     TEXT NOT NULL REFERENCES project(project_id),
        version_no     INTEGER NOT NULL DEFAULT 1,
        beats_json     TEXT NOT NULL DEFAULT '[]',
        created_at     TEXT NOT NULL
      );
      CREATE TABLE replication_plan (
        plan_id        TEXT PRIMARY KEY,
        workspace_id   TEXT NOT NULL REFERENCES workspace(workspace_id),
        customer_id    TEXT NOT NULL REFERENCES customer(customer_id),
        project_id     TEXT NOT NULL REFERENCES project(project_id),
        ref_id         TEXT NOT NULL DEFAULT '',
        keep_json      TEXT NOT NULL DEFAULT '[]',
        borrow_json    TEXT NOT NULL DEFAULT '[]',
        replace_json   TEXT NOT NULL DEFAULT '[]',
        forbid_json    TEXT NOT NULL DEFAULT '[]',
        ip_note        TEXT NOT NULL DEFAULT '',
        created_at     TEXT NOT NULL
      );
      CREATE TABLE approved_content (
        approved_id    TEXT PRIMARY KEY,
        workspace_id   TEXT NOT NULL REFERENCES workspace(workspace_id),
        customer_id    TEXT NOT NULL REFERENCES customer(customer_id),
        project_id     TEXT NOT NULL REFERENCES project(project_id),
        export_id      TEXT NOT NULL DEFAULT '',
        asset_id       TEXT NOT NULL DEFAULT '',
        decided_by     TEXT NOT NULL DEFAULT '',
        decision_note  TEXT NOT NULL DEFAULT '',
        created_at     TEXT NOT NULL
      );
      CREATE TABLE performance_snapshot (
        snapshot_id    TEXT PRIMARY KEY,
        workspace_id   TEXT NOT NULL REFERENCES workspace(workspace_id),
        customer_id    TEXT NOT NULL REFERENCES customer(customer_id),
        approved_id    TEXT NOT NULL DEFAULT '',
        platform       TEXT NOT NULL DEFAULT '',
        metric         TEXT NOT NULL,
        value          REAL NOT NULL,
        source         TEXT NOT NULL DEFAULT '',
        measured_at    TEXT NOT NULL
      );
      CREATE TABLE reusable_learning (
        learning_id    TEXT PRIMARY KEY,
        workspace_id   TEXT NOT NULL REFERENCES workspace(workspace_id),
        customer_id    TEXT NOT NULL REFERENCES customer(customer_id),
        scope          TEXT NOT NULL CHECK (scope IN ('PRIVATE','GENERAL')),
        kind           TEXT NOT NULL,
        payload_json   TEXT NOT NULL DEFAULT '{}',
        confidence     TEXT NOT NULL DEFAULT 'LOW_SAMPLE',
        created_at     TEXT NOT NULL
      );
      -- 客户隔离索引：所有跨客户查询必须命中 workspace_id + customer_id 复合索引。
      CREATE INDEX idx_audience_scope ON audience(workspace_id, customer_id);
      CREATE INDEX idx_campaign_scope ON campaign(workspace_id, customer_id);
      CREATE INDEX idx_storyboard_scope ON storyboard(workspace_id, customer_id, project_id);
      CREATE INDEX idx_replication_scope ON replication_plan(workspace_id, customer_id, project_id);
      CREATE INDEX idx_approved_scope ON approved_content(workspace_id, customer_id, project_id);
      CREATE INDEX idx_performance_scope ON performance_snapshot(workspace_id, customer_id, approved_id);
      CREATE INDEX idx_learning_scope ON reusable_learning(workspace_id, customer_id, scope);
    `,
  },
  {
    version: 12,
    name: 'video_frame_feedback_loop_integration',
    /**
     * PHASE6 帧级反馈：扩展现有 human_decision（唯一人工决策 Authority），
     * 不新建第二套审核表。结构化 JSON 存帧/几何/问题/期望/前后版本；
     * 租户与项目隔离复用 human_decision.project_id（经 project.customer_id）。
     * 所有新列可空，历史决策行不受影响。
     */
    sql: `
      ALTER TABLE human_decision ADD COLUMN tenant_id TEXT;
      ALTER TABLE human_decision ADD COLUMN video_id TEXT;
      ALTER TABLE human_decision ADD COLUMN version_id TEXT;
      ALTER TABLE human_decision ADD COLUMN start_frame INTEGER;
      ALTER TABLE human_decision ADD COLUMN end_frame INTEGER;
      ALTER TABLE human_decision ADD COLUMN fps REAL;
      ALTER TABLE human_decision ADD COLUMN annotation_geometry TEXT NOT NULL DEFAULT '[]';
      ALTER TABLE human_decision ADD COLUMN issue_type TEXT;
      ALTER TABLE human_decision ADD COLUMN desired_change TEXT;
      ALTER TABLE human_decision ADD COLUMN before_asset TEXT;
      ALTER TABLE human_decision ADD COLUMN after_asset TEXT;
      ALTER TABLE human_decision ADD COLUMN accepted INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE human_decision ADD COLUMN outcome TEXT;
      CREATE INDEX idx_human_decision_tenant ON human_decision(tenant_id, project_id);
      CREATE INDEX idx_human_decision_video ON human_decision(video_id, version_id);
    `,
  },
  {
    version: 13,
    name: 'product_intelligence_v1',
    /**
     * Product Intelligence V1：纯新增表，不改任何既有列，历史数据零影响。
     * - product_fact：可扩展事实（status/source/scope/version/supersedes），AI 候选与人工确认同表分层。
     * - defect_memory：产品专属瑕疵案例（tenant+product+variant 隔离，人工确认后才是硬规则）。
     * - shot_contract：生成前镜头契约 + 来源追踪（Benchmark ID/时间戳/AI_ORIGINAL/BENCHMARK_UNVALIDATED）。
     * 不建立平行 Authority：tenant 复用 workspace，sku/product 用字符串 ID 引用现有 product_truth 之外
     * 的测试/候选产品（正式 PRIVATE_DISABLED 事实仍由 CEO 决定，本轮不写入生产 product_truth）。
     */
    sql: `
      CREATE TABLE product_fact (
        fact_id           TEXT PRIMARY KEY,
        tenant_id         TEXT NOT NULL,
        product_id        TEXT NOT NULL,
        variant_id        TEXT,
        attribute_key     TEXT NOT NULL,
        attribute_value   TEXT NOT NULL,
        data_type         TEXT NOT NULL DEFAULT 'STRING',
        unit              TEXT,
        scope             TEXT NOT NULL DEFAULT 'PRODUCT',
        status            TEXT NOT NULL DEFAULT 'INFERRED',
        source_type       TEXT NOT NULL DEFAULT 'AI_EXTRACTION',
        source_reference  TEXT NOT NULL DEFAULT '',
        extraction_method TEXT NOT NULL DEFAULT '',
        confidence        REAL NOT NULL DEFAULT 0,
        layer             TEXT NOT NULL DEFAULT 'INSTANCE',
        forbidden_expr_json TEXT NOT NULL DEFAULT '[]',
        version           INTEGER NOT NULL DEFAULT 1,
        supersedes        TEXT,
        created_at        TEXT NOT NULL,
        approved_at       TEXT,
        approved_by       TEXT
      );
      CREATE INDEX idx_pfact_scope ON product_fact(tenant_id, product_id, variant_id);
      CREATE INDEX idx_pfact_key ON product_fact(tenant_id, product_id, attribute_key, status);

      CREATE TABLE defect_memory (
        defect_id         TEXT PRIMARY KEY,
        tenant_id         TEXT NOT NULL,
        product_id        TEXT NOT NULL,
        variant_id        TEXT,
        defect_type       TEXT NOT NULL,
        source_asset_id   TEXT NOT NULL DEFAULT '',
        source_video_id   TEXT NOT NULL DEFAULT '',
        timestamp         TEXT NOT NULL DEFAULT '',
        observed_error    TEXT NOT NULL,
        reason            TEXT NOT NULL DEFAULT '',
        related_facts_json TEXT NOT NULL DEFAULT '[]',
        correct_replacement TEXT NOT NULL DEFAULT '',
        evidence          TEXT NOT NULL DEFAULT '',
        status            TEXT NOT NULL DEFAULT 'DRAFT',
        approved_by       TEXT,
        version           INTEGER NOT NULL DEFAULT 1,
        created_at        TEXT NOT NULL,
        supersedes        TEXT
      );
      CREATE INDEX idx_defect_scope ON defect_memory(tenant_id, product_id, variant_id, status);

      CREATE TABLE shot_contract (
        contract_id       TEXT PRIMARY KEY,
        tenant_id         TEXT NOT NULL,
        product_id        TEXT NOT NULL,
        variant_id        TEXT,
        benchmark_id      TEXT NOT NULL DEFAULT '',
        benchmark_timestamp TEXT NOT NULL DEFAULT '',
        origin            TEXT NOT NULL DEFAULT 'AI_ORIGINAL',
        benchmark_validated INTEGER NOT NULL DEFAULT 0,
        evidence_grade    TEXT NOT NULL DEFAULT 'E0',
        decision          TEXT NOT NULL DEFAULT 'UNKNOWN',
        contract_json     TEXT NOT NULL DEFAULT '{}',
        created_at        TEXT NOT NULL
      );
      CREATE INDEX idx_shot_scope ON shot_contract(tenant_id, product_id, benchmark_id);
    `,
  },
];

export const SCHEMA_VERSION = MIGRATIONS[MIGRATIONS.length - 1]!.version;

export interface WorksDbOptions {
  readonly dbPath?: string;
  readonly now?: () => string;
}

export function defaultDbPath(): string {
  const base =
    process.env.LOCALAPPDATA ?? path.join(process.env.USERPROFILE ?? '.', 'AppData', 'Local');
  return path.join(base, 'LIONOS', 'data', 'works.db');
}

export interface IntegrityReport {
  readonly ok: boolean;
  readonly quickCheck: string;
  readonly foreignKeyViolations: number;
  readonly schemaVersion: number;
}

export class WorksDb {
  readonly dbPath: string;
  readonly #db: DatabaseSync;
  readonly #now: () => string;

  constructor(options: WorksDbOptions = {}) {
    this.dbPath = options.dbPath ?? defaultDbPath();
    this.#now = options.now ?? (() => new Date().toISOString());

    const dir = path.dirname(this.dbPath);
    fs.mkdirSync(dir, { recursive: true });

    this.#db = new DatabaseSync(this.dbPath);
    this.#db.exec('PRAGMA journal_mode = WAL;');
    // Serialize short concurrent ledger commits instead of surfacing transient SQLITE_BUSY.
    // The transaction layer still rejects an insufficient balance atomically.
    this.#db.exec('PRAGMA busy_timeout = 5000;');
    this.#db.exec('PRAGMA foreign_keys = ON;');
    this.#db.exec('PRAGMA synchronous = NORMAL;');
    this.migrate();
  }

  get raw(): DatabaseSync {
    return this.#db;
  }

  now(): string {
    return this.#now();
  }

  /** 顺序应用迁移，每个迁移单独事务。失败即回滚并抛出。 */
  migrate(): { from: number; to: number; applied: string[] } {
    const current = this.userVersion();
    const applied: string[] = [];

    for (const m of MIGRATIONS) {
      if (m.version <= current) continue;
      this.#db.exec('BEGIN IMMEDIATE');
      try {
        this.#db.exec(m.sql);
        this.#db.exec(`PRAGMA user_version = ${m.version}`);
        this.#db.exec('COMMIT');
        applied.push(`${m.version}:${m.name}`);
      } catch (err) {
        this.#db.exec('ROLLBACK');
        throw new Error(
          `迁移 ${m.version}:${m.name} 失败：${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }
    return { from: current, to: this.userVersion(), applied };
  }

  userVersion(): number {
    const row = this.#db.prepare('PRAGMA user_version').get() as
      | { user_version?: number }
      | undefined;
    return Number(row?.user_version ?? 0);
  }

  integrity(): IntegrityReport {
    const quick = this.#db.prepare('PRAGMA quick_check').get() as
      | { quick_check?: string }
      | undefined;
    const fk = this.#db.prepare('PRAGMA foreign_key_check').all() as unknown[];
    return {
      ok: (quick?.quick_check ?? '') === 'ok' && fk.length === 0,
      quickCheck: quick?.quick_check ?? 'unknown',
      foreignKeyViolations: fk.length,
      schemaVersion: this.userVersion(),
    };
  }

  /** 在线备份（使用 SQLite backup API，崩溃一致）。 */
  backup(destPath: string): { path: string; bytes: number; digest: string } {
    fs.mkdirSync(path.dirname(destPath), { recursive: true });
    if (fs.existsSync(destPath)) fs.rmSync(destPath);
    this.#db.exec(`VACUUM INTO '${destPath.replace(/'/g, "''")}'`);
    const buf = fs.readFileSync(destPath);
    return {
      path: destPath,
      bytes: buf.length,
      digest: `sha256-${crypto.createHash('sha256').update(buf).digest('hex')}`,
    };
  }

  transaction<T>(fn: () => T): T {
    this.#db.exec('BEGIN IMMEDIATE');
    try {
      const out = fn();
      this.#db.exec('COMMIT');
      return out;
    } catch (err) {
      this.#db.exec('ROLLBACK');
      throw err;
    }
  }

  close(): void {
    this.#db.close();
  }
}

export function openWorksDb(options: WorksDbOptions = {}): WorksDb {
  return new WorksDb(options);
}
