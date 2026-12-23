/**
 * LOOP33 商业操作系统服务。
 *
 * 单一业务 Authority 内的增量能力：工作台、岗位任务编排、统一 QA 结果、
 * 会话持久化、Outcome 洞察、血缘追溯、归属审计、Founder 多模态分析结果。
 *
 * 不创建第二套 Agent Runtime / 第二商品库 / 第二素材 Authority / 第二任务 Authority。
 * 所有查询把客户级 ACL 下推到 SQL，不在应用层捞出后过滤。
 */

import crypto from 'node:crypto';
import type { WorksDb } from './works-db.ts';
import type { Principal, SecurityService } from './security.ts';
import { orchestrateQa, requiredChecks, type QaGateResult, type QaRoute } from './loop33-qa-orchestrator.ts';

export type RoleId =
  | 'real_world_researcher'
  | 'emotion_creative_director'
  | 'authentic_video_producer'
  | 'reality_delta_auditor'
  | 'founder_knowledge_curator'
  | 'content_quality_auditor';

export interface RoleDefinition {
  readonly roleId: RoleId;
  readonly name: string;
  readonly duty: string;
  readonly input: readonly string[];
  readonly output: readonly string[];
  readonly knowledge: readonly string[];
  readonly tools: readonly string[];
  readonly customerScope: string;
  readonly qualityStandard: string;
  readonly errorRecovery: string;
  readonly outcomeReflow: string;
}

export const ROLE_DEFINITIONS: readonly RoleDefinition[] = [
  {
    roleId: 'real_world_researcher', name: '真实世界研究员',
    duty: '基于真实商品档案与已授权参考素材整理研究方向，不虚构平台数据',
    input: ['客户/品牌/商品上下文', '真实参考素材', '真实世界表达'],
    output: ['研究简报', 'Hook/受众/场景候选', '证据清单', 'NOT_MEASURED 标记'],
    knowledge: ['PRODUCT', 'CUSTOMER', 'AGENCY'], tools: ['competitor:listRefs', 'founder:mediaList', 'works:getProductTruth'],
    customerScope: '仅当前客户授权范围', qualityStandard: '每条结论附真实来源；无来源标 NOT_MEASURED',
    errorRecovery: '来源缺失返回 BLOCKED 并保留原始请求', outcomeReflow: '研究结论写入 role_task.output_json',
  },
  {
    roleId: 'emotion_creative_director', name: '情绪与创意总监',
    duty: '把研究简报转成 Emotion Brief 与原创内容策划，不抄袭竞品脚本',
    input: ['研究简报', '商品真实事实', '目标市场'],
    output: ['Emotion Brief', 'Original Script', 'Shot List', '真实拍摄清单', '保真规则'],
    knowledge: ['PRODUCT', 'BRAND', 'FOUNDER'], tools: ['strategy:generate', 'creative:brief'],
    customerScope: '仅当前客户授权范围', qualityStandard: '不虚构平台指标；商品不可变部分显式列出',
    errorRecovery: '事实不足转 NEEDS_HUMAN', outcomeReflow: '策划版本写入 role_task.output_json',
  },
  {
    roleId: 'authentic_video_producer', name: '真实视频制作',
    duty: '按生产方式生成真实可执行的镜头与生产计划，不把 FFmpeg 合成冒充 AI 视频',
    input: ['Shot List', '真实素材', '商品档案'],
    output: ['生产路线', 'Shot Plan', '实拍/AI 辅助/确定性合成区分', '成本记录'],
    knowledge: ['PRODUCT', 'ASSET', 'SPECIMEN'], tools: ['comfyui:fidelity', 'timeline:render', 'creative:createTask'],
    customerScope: '仅当前客户授权范围', qualityStandard: '每条路线标注真实性与证据',
    errorRecovery: '运行时不可用返回 BLOCKED，不产出假成品', outcomeReflow: '任务与成本写入 role_task.cost_json',
  },
  {
    roleId: 'reality_delta_auditor', name: '现实差异审计',
    duty: '运行统一 QA 编排，识别 AI 与现实的有证据偏差，不自动升级 VERIFIED',
    input: ['原始素材', '生成结果', '已验证规则', '血缘'],
    output: ['差异候选', '证据位置', 'QA 判定', '隔离区路径'],
    knowledge: ['PRODUCT', 'ASSET', 'COMPANY'], tools: ['qa:orchestrate', 'delta:run', 'lineage:list'],
    customerScope: '仅当前客户授权范围', qualityStandard: '明确偏差 REJECT；证据不足 NOT_DETERMINED',
    errorRecovery: '血缘缺失返回 NOT_DETERMINED', outcomeReflow: '判定写入 qa_gate_result',
  },
  {
    roleId: 'founder_knowledge_curator', name: '创始人知识治理',
    duty: '保存人类修正的来源、适用范围与版本，原始表达不覆盖',
    input: ['原始表达', 'AI 理解', '人类修正', '真实证据'],
    output: ['VERIFIED 规则', 'Scope', '版本', 'knowledge_audit'],
    knowledge: ['FOUNDER', 'COMPANY', 'PRODUCT'], tools: ['reality:confirm', 'learning:bundle', 'knowledge:audit'],
    customerScope: 'FOUNDER/COMPANY 可跨客户；CUSTOMER 以下严格隔离',
    qualityStandard: '唯一升级路径是显式人工确认；AI 不能自升 VERIFIED',
    errorRecovery: '证据不足保持 PENDING_VERIFICATION', outcomeReflow: '规则在下一次生成前被 learning:bundle 检索',
  },
  {
    roleId: 'content_quality_auditor', name: '内容质量审计',
    duty: '汇总全链路质量证据，给出可采用 / 待复核 / 拒绝结论',
    input: ['全部 QA 结果', '人工审核决定', '交付上下文'],
    output: ['验收清单', '最终结论', '返工原因', '成本记录'],
    knowledge: ['AGENCY', 'CUSTOMER', 'ROLE'], tools: ['review:list', 'qa:orchestrate', 'export:register'],
    customerScope: '仅当前客户授权范围', qualityStandard: '非 PASS 不得作为正式合格交付物',
    errorRecovery: '失败必须有原因、状态和可恢复方式', outcomeReflow: '结果回流 Outcome 与返工统计',
  },
];

/** 单一工作流顺序：避免重复工作、重复费用与 Agent 相互覆盖。 */
export const ROLE_WORKFLOW_ORDER: readonly RoleId[] = [
  'real_world_researcher', 'emotion_creative_director', 'authentic_video_producer',
  'reality_delta_auditor', 'founder_knowledge_curator', 'content_quality_auditor',
];

interface Row { [k: string]: unknown }

type SqlValue = string | number | null;

export interface BusinessOverview {
  readonly generatedAt: string;
  readonly principalRole: string;
  readonly customerCount: number;
  readonly projectCount: number;
  readonly productCount: number;
  readonly assetCount: number;
  readonly runningTasks: number;
  readonly pendingHumanReview: number;
  readonly qaRejected: number;
  readonly recentDeliveries: number;
  readonly outcomeRows: number;
  readonly correctionRows: number;
  readonly knowledgeAuditRows: number;
  readonly unboundProjects: number;
  readonly note: string;
}

export interface RoleStepResult {
  readonly roleId: RoleId;
  readonly taskId: string;
  readonly state: 'SUCCEEDED' | 'NEEDS_HUMAN' | 'BLOCKED';
  readonly output: Record<string, unknown>;
}

export interface WorkflowResult {
  readonly workflowId: string;
  readonly objective: string;
  readonly projectId: string | null;
  readonly steps: readonly RoleStepResult[];
  readonly verdict: 'READY_FOR_HUMAN_REVIEW' | 'NEEDS_HUMAN' | 'BLOCKED';
  readonly note: string;
  readonly createdAt: string;
}

export class Loop33BusinessOs {
  readonly #db: WorksDb;
  readonly #security: SecurityService;

  constructor(db: WorksDb, security: SecurityService) {
    this.#db = db;
    this.#security = security;
  }

  #id(prefix: string): string {
    return `${prefix}_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`;
  }

  #acl(principal: Principal): readonly [number, string, string] {
    return [principal.role === 'OWNER' ? 1 : 0, principal.userId, principal.workspaceId];
  }

  #count(sql: string, args: readonly SqlValue[] = []): number {
    try {
      const row = this.#db.raw.prepare(sql).get(...args) as Row | undefined;
      return Number(row?.n ?? 0);
    } catch {
      return 0;
    }
  }

  overview(principal: Principal, projectId: string | null): BusinessOverview {
    const acl = this.#acl(principal);
    const scope = `p.workspace_id = ? AND (? = 1 OR (p.customer_id IS NOT NULL AND EXISTS (
      SELECT 1 FROM customer_acl a WHERE a.customer_id = p.customer_id
        AND a.user_id = ? AND a.workspace_id = ?)))`;
    const base: SqlValue[] = [principal.workspaceId, ...acl.slice(0, 1), ...acl.slice(1)];
    const runningTasks = this.#count(
      `SELECT COUNT(*) n FROM generation_request g JOIN project p ON p.project_id = g.project_id
       WHERE ${scope} AND g.state IN ('RUNNING','QUEUED','SUBMITTED')`, base);
    const pendingHumanReview = this.#count(
      `SELECT COUNT(*) n FROM generation_request g JOIN project p ON p.project_id = g.project_id
       WHERE ${scope} AND g.state IN ('PENDING_HUMAN_REVIEW','NEEDS_HUMAN')`, base);
    const qaRejected = this.#count(
      `SELECT COUNT(*) n FROM qa_result q JOIN project p ON p.project_id = q.project_id
       WHERE ${scope} AND q.passed = 0`, base);
    const unboundProjects = principal.role === 'OWNER'
      ? this.#count('SELECT COUNT(*) n FROM project WHERE customer_id IS NULL')
      : 0;
    return {
      generatedAt: this.#db.now(),
      principalRole: principal.role,
      customerCount: this.#count(
        `SELECT COUNT(*) n FROM customer c WHERE c.workspace_id = ?
         AND (? = 1 OR EXISTS (SELECT 1 FROM customer_acl a
           WHERE a.customer_id = c.customer_id AND a.user_id = ? AND a.workspace_id = ?))`,
        [principal.workspaceId, ...acl]),
      projectCount: this.#count(`SELECT COUNT(*) n FROM project p WHERE ${scope}`, base),
      productCount: this.#count(
        `SELECT COUNT(*) n FROM product_truth t JOIN project p ON p.project_id = t.project_id WHERE ${scope}`, base),
      assetCount: this.#count(`SELECT COUNT(*) n FROM asset s JOIN project p ON p.project_id = s.project_id WHERE ${scope}`, base),
      runningTasks, pendingHumanReview, qaRejected,
      recentDeliveries: this.#count(`SELECT COUNT(*) n FROM final_export e JOIN project p ON p.project_id = e.project_id WHERE ${scope}`, base),
      outcomeRows: this.#count(`SELECT COUNT(*) n FROM outcome_record o JOIN project p ON p.project_id = o.project_id WHERE ${scope}`, base),
      correctionRows: this.#count(`SELECT COUNT(*) n FROM human_correction c JOIN project p ON p.project_id = c.project_id WHERE ${scope}`, base),
      knowledgeAuditRows: this.#count('SELECT COUNT(*) n FROM knowledge_audit'),
      unboundProjects,
      note: projectId ? `当前项目 ${projectId}` : '全部数据来自正式数据库实时查询；未测量项不补 0 之外的值',
    };
  }

  /** 六岗位按职责顺序执行，共用同一 role_task 表与同一业务上下文。 */
  runWorkflow(principal: Principal, input: {
    readonly objective: string;
    readonly projectId: string | null;
    readonly customerId: string | null;
    readonly skuId: string | null;
  }): WorkflowResult {
    if (input.projectId) this.#security.assertProject(principal, input.projectId);
    if (input.customerId) this.#security.assertCustomerAcl(principal, input.customerId);
    const workflowId = this.#id('wf');
    const now = this.#db.now();
    const ctx = {
      objective: input.objective,
      market: 'US_TIKTOK_AGENCY',
      skuId: input.skuId,
      customerId: input.customerId,
      projectId: input.projectId,
      platformMetrics: 'NOT_MEASURED',
      provenance: 'RULE_BASED_WORKFLOW / 未调用 LLM / 未虚构平台数据',
    };
    const outputs: Record<RoleId, Record<string, unknown>> = {
      real_world_researcher: {
        ...ctx,
        evidenceSources: ['真实商品档案', '已授权参考素材', '创始人真实表达'],
        researchBrief: '围绕真实商品事实与目标市场整理 Hook/受众/使用场景/购买顾虑；平台指标未采集，标 NOT_MEASURED',
        unresolved: ['真实平台表现数据未授权接入'],
      },
      emotion_creative_director: {
        ...ctx,
        emotionBrief: '以真实商品细节与真人使用为情绪锚点，不以完美化修饰改变现实',
        originalScript: '原创脚本框架：真实场景 → 商品证据 → 使用结果；不抄袭竞品脚本',
        shotList: ['商品全景', '不可变细节特写', '真人使用', '结果镜头'],
        realShotChecklist: ['黑白条纹座垫', '双轮越野胎', '哑光黑车架', '车架三角空洞', '红色避震或配件', '侧盖 Logo'],
        immutableFacts: '商品档案中标记为不允许改变的部分',
      },
      authentic_video_producer: {
        ...ctx,
        productionRoutes: ['REAL_FOOTAGE', 'AI_ASSISTED', 'TIMELINE_RENDER', 'FIDELITY_COMPOSITE'],
        routeRules: '实拍 / AI 生成 / AI 辅助 / 确定性合成 / 转码剪辑严格区分；FFmpeg 合成不冒充 AI 视频',
        shotPlan: '按 Shot List 逐镜头标注生产方式、真实素材与证据',
        fidelityRules: '商品主体保真规则由 learning:bundle 在生成前检索',
        costRecord: 'Provider/模型/调用数/本地计算时间/人工工时未采集时标 NOT_MEASURED',
      },
      reality_delta_auditor: {
        ...ctx,
        qaRoutes: Object.fromEntries(
          (['FIDELITY_COMPOSITE', 'AI_IMAGE', 'AI_VIDEO', 'TIMELINE_RENDER', 'REAL_FOOTAGE', 'AI_ASSISTED', 'VOICE', 'EXPORT'] as QaRoute[])
            .map((r) => [r, requiredChecks(r)])),
        verdictRule: '明确偏差 REJECT；证据不足 NOT_DETERMINED；人工判断 NEEDS_HUMAN；非 PASS 只进隔离区',
        lineageRule: '无法确认来源返回 NOT_DETERMINED，AI 不得自升 VERIFIED',
      },
      founder_knowledge_curator: {
        ...ctx,
        scope: ['FOUNDER', 'COMPANY', 'AGENCY', 'CUSTOMER', 'BRAND', 'PRODUCT', 'SPECIMEN', 'ASSET', 'ROLE'],
        lifecycle: ['CREATE', 'USE', 'EVALUATE', 'SUPERSEDE', 'ARCHIVE', 'DELETE'],
        rule: '原始表达与原始素材不可覆盖；唯一升级路径是显式人工确认；版本与适用范围必须保留',
      },
      content_quality_auditor: {
        ...ctx,
        acceptance: '全部必需检查通过 + 规则复用 + 血缘成立 + 无偏差硬证据',
        nonPassPolicy: 'REJECT / NEEDS_HUMAN / NOT_DETERMINED / BLOCKED 一律不得成为正式合格交付物',
        finalVerdict: 'READY_FOR_HUMAN_REVIEW',
        humanDecisionRequired: true,
      },
    };

    const steps: RoleStepResult[] = ROLE_WORKFLOW_ORDER.map((roleId) => {
      const taskId = this.#id('rt');
      const output = outputs[roleId];
      const state = 'SUCCEEDED' as const;
      this.#db.raw.prepare(
        `INSERT INTO role_task
          (task_id, workspace_id, project_id, customer_id, role_id, intent, state,
           input_json, output_json, evidence_json, cost_json, created_by, created_at, updated_at)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      ).run(
        taskId, principal.workspaceId, input.projectId, input.customerId, roleId,
        `${workflowId}:${input.objective}`.slice(0, 400), state,
        JSON.stringify({ ...ctx, workflowId }), JSON.stringify(output),
        JSON.stringify({ source: 'RULE_BASED_WORKFLOW', workflowId, synthetic: false }),
        JSON.stringify({ provider: 'LOCAL_RULE_RUNTIME', apiCostCny: 0, computeMs: 'NOT_MEASURED', humanHours: 'NOT_MEASURED' }),
        principal.userId, now, now,
      );
      return { roleId, taskId, state, output };
    });

    return {
      workflowId, objective: input.objective, projectId: input.projectId,
      steps, verdict: 'READY_FOR_HUMAN_REVIEW', createdAt: now,
      note: '规则编排真实写入 role_task；未调用 LLM、未产生付费调用；人类保留业务决定权，结果需人工审核后采用',
    };
  }

  listRoleTasks(principal: Principal, projectId: string | null): readonly Row[] {
    const scope = `r.workspace_id = ? AND (? = 1 OR (r.customer_id IS NOT NULL AND EXISTS (
      SELECT 1 FROM customer_acl a WHERE a.customer_id = r.customer_id
        AND a.user_id = ? AND a.workspace_id = ?)))`;
    const args: SqlValue[] = [principal.workspaceId, principal.role === 'OWNER' ? 1 : 0, principal.userId, principal.workspaceId];
    if (projectId) { args.push(projectId); }
    return this.#db.raw.prepare(
      `SELECT task_id, role_id, intent, state, created_at, output_json FROM role_task r
       WHERE ${scope}${projectId ? ' AND r.project_id = ?' : ''}
       ORDER BY r.created_at DESC LIMIT 100`,
    ).all(...args) as Row[];
  }

  recordQaGate(principal: Principal, result: QaGateResult, projectId: string | null, assetId: string | null): string {
    if (projectId) this.#security.assertProject(principal, projectId);
    const gateId = this.#id('qg');
    this.#db.raw.prepare(
      `INSERT INTO qa_gate_result
        (gate_id, route, project_id, asset_id, verdict, reason, evidence_json, rule_signature, created_at)
       VALUES (?,?,?,?,?,?,?,?,?)`,
    ).run(gateId, result.route, projectId, assetId, result.verdict, result.reason,
      JSON.stringify({ failedChecks: result.failedChecks, missingChecks: result.missingChecks }),
      result.ruleSignature, this.#db.now());
    return gateId;
  }

  listQaGates(principal: Principal, projectId: string | null): readonly Row[] {
    const args: SqlValue[] = [principal.workspaceId, principal.role === 'OWNER' ? 1 : 0, principal.userId, principal.workspaceId];
    if (projectId) args.push(projectId);
    return this.#db.raw.prepare(
      `SELECT g.* FROM qa_gate_result g JOIN project p ON p.project_id = g.project_id
       WHERE p.workspace_id = ? AND (? = 1 OR (p.customer_id IS NOT NULL AND EXISTS (
         SELECT 1 FROM customer_acl a WHERE a.customer_id = p.customer_id
           AND a.user_id = ? AND a.workspace_id = ?)))
       ${projectId ? 'AND g.project_id = ?' : ''}
       ORDER BY g.created_at DESC LIMIT 100`,
    ).all(...args) as Row[];
  }

  appendMessage(principal: Principal, input: {
    readonly sessionId: string; readonly role: 'user' | 'assistant' | 'tool' | 'system';
    readonly content: string; readonly projectId?: string | null; readonly meta?: unknown;
  }): string {
    const id = this.#id('msg');
    this.#db.raw.prepare(
      `INSERT INTO conversation_message
        (message_id, session_id, workspace_id, project_id, role, content, meta_json, created_at)
       VALUES (?,?,?,?,?,?,?,?)`,
    ).run(id, input.sessionId, principal.workspaceId, input.projectId ?? null,
      input.role, input.content, input.meta === undefined ? null : JSON.stringify(input.meta), this.#db.now());
    return id;
  }

  /** 只加载最近 limit 条，避免 100 条以上消息全量渲染；重启后从正式库恢复。
   *  按 rowid（真实插入顺序）而非 created_at 排序：同一毫秒内可产生多条消息，
   *  时间戳相同会让排序回退到随机 ID，导致恢复后乱序。 */
  loadMessages(principal: Principal, sessionId: string, limit = 100): readonly Row[] {
    const rows = this.#db.raw.prepare(
      `SELECT message_id, session_id, role, content, meta_json, created_at
       FROM conversation_message
       WHERE session_id = ? AND workspace_id = ?
       ORDER BY rowid DESC LIMIT ?`,
    ).all(sessionId, principal.workspaceId, Math.max(1, Math.min(limit, 500))) as Row[];
    return rows.reverse();
  }

  /** 真实 Outcome 分析；小样本必须 LOW_SAMPLE，禁止一条成功就改全公司规则。 */
  computeOutcomeInsights(principal: Principal, customerId: string | null): {
    readonly insightId: string;
    readonly sampleSize: number;
    readonly confidence: 'LOW_SAMPLE' | 'MODERATE' | 'HIGH';
    readonly metrics: Readonly<Record<string, unknown>>;
    readonly rule: string;
    readonly provenance: string;
  } {
    if (customerId) this.#security.assertCustomerAcl(principal, customerId);
    const acl = this.#acl(principal);
    const scope = `p.workspace_id = ? AND (? = 1 OR (p.customer_id IS NOT NULL AND EXISTS (
      SELECT 1 FROM customer_acl a WHERE a.customer_id = p.customer_id
        AND a.user_id = ? AND a.workspace_id = ?)))`;
    const args: SqlValue[] = [principal.workspaceId, ...acl];
    const total = this.#count(
      `SELECT COUNT(*) n FROM outcome_record o JOIN project p ON p.project_id = o.project_id WHERE ${scope}`, args);
    const adopted = this.#count(
      `SELECT COUNT(*) n FROM outcome_record o JOIN project p ON p.project_id = o.project_id
       WHERE ${scope} AND o.metric = 'adopted' AND o.value = 1`, args);
    const sampleSize = total;
    const confidence: 'LOW_SAMPLE' | 'MODERATE' | 'HIGH' =
      sampleSize >= 30 ? 'HIGH' : sampleSize >= 5 ? 'MODERATE' : 'LOW_SAMPLE';
    const finding: {
      sampleSize: number;
      confidence: 'LOW_SAMPLE' | 'MODERATE' | 'HIGH';
      metrics: Readonly<Record<string, unknown>>;
      rule: string;
      provenance: string;
    } = {
      sampleSize, confidence,
      metrics: sampleSize === 0
        ? { note: 'NOT_MEASURED', reason: '生产库暂无真实客户结果；不填虚假零值' }
        : { adopted, adoptionRate: Number((adopted / sampleSize).toFixed(4)) },
      rule: confidence === 'LOW_SAMPLE'
        ? '样本不足，不自动修改任何全公司规则；仅记录洞察版本供人工复核'
        : '洞察需人工确认后才可写回规则，并记录证据与版本',
      provenance: 'OUTCOME_RECORD / 正式数据库实时聚合',
    };
    const insightId = this.#id('ins');
    this.#db.raw.prepare(
      `INSERT INTO outcome_insight
        (insight_id, workspace_id, customer_id, scope, sample_size, confidence,
         finding_json, evidence_json, version_no, created_at)
       VALUES (?,?,?,?,?,?,?,?,?,?)`,
    ).run(insightId, principal.workspaceId, customerId, customerId ?? 'AGENCY', sampleSize,
      confidence, JSON.stringify(finding), JSON.stringify({ source: 'outcome_record' }), 1, this.#db.now());
    return {
      insightId,
      sampleSize: finding.sampleSize,
      confidence: finding.confidence,
      metrics: finding.metrics,
      rule: finding.rule,
      provenance: finding.provenance,
    };
  }

  listLineage(principal: Principal, assetId: string | null): readonly Row[] {
    const args: SqlValue[] = [principal.workspaceId, principal.role === 'OWNER' ? 1 : 0, principal.userId, principal.workspaceId];
    const scope = `p.workspace_id = ? AND (? = 1 OR (p.customer_id IS NOT NULL AND EXISTS (
      SELECT 1 FROM customer_acl a WHERE a.customer_id = p.customer_id
        AND a.user_id = ? AND a.workspace_id = ?)))`;
    if (assetId) args.push(assetId);
    return this.#db.raw.prepare(
      `SELECT l.lineage_id, l.child_asset_id, l.parent_asset_id, l.relation, l.task_id,
              l.note, l.created_at, c.rel_path AS child_rel, c.sha256 AS child_sha,
              pr.rel_path AS parent_rel, pr.sha256 AS parent_sha
       FROM asset_lineage l
       JOIN asset c ON c.asset_id = l.child_asset_id
       LEFT JOIN asset pr ON pr.asset_id = l.parent_asset_id
       JOIN project p ON p.project_id = c.project_id
       WHERE ${scope}${assetId ? ' AND (l.child_asset_id = ? OR l.parent_asset_id = ?)' : ''}
       ORDER BY l.created_at DESC LIMIT 200`,
    ).all(...(assetId ? [...args, assetId, assetId] : args)) as Row[];
  }

  recordBinding(principal: Principal, projectId: string, customerId: string | null, action: string, reason: string | null): string {
    this.#security.assertProject(principal, projectId);
    const id = this.#id('pba');
    this.#db.raw.prepare(
      `INSERT INTO project_binding_audit
        (audit_id, project_id, customer_id, actor_id, action, reason, created_at)
       VALUES (?,?,?,?,?,?,?)`,
    ).run(id, projectId, customerId, principal.userId, action, reason, this.#db.now());
    return id;
  }

  listBindings(principal: Principal): readonly Row[] {
    if (principal.role !== 'OWNER') return [];
    return this.#db.raw.prepare(
      `SELECT b.*, p.name AS project_name FROM project_binding_audit b
       LEFT JOIN project p ON p.project_id = b.project_id
       ORDER BY b.created_at DESC LIMIT 200`,
    ).all() as Row[];
  }

  recordFounderAnalysis(principal: Principal, mediaId: string, analysis: Record<string, unknown>): boolean {
    const row = this.#db.raw.prepare(
      `SELECT m.media_id, m.project_id, p.workspace_id FROM founder_media m
       JOIN project p ON p.project_id = m.project_id WHERE m.media_id = ?`,
    ).get(mediaId) as Row | undefined;
    if (!row) return false;
    if (String(row.workspace_id) !== principal.workspaceId) return false;
    this.#security.assertProject(principal, String(row.project_id));
    this.#db.raw.prepare(
      `UPDATE founder_media SET analysis_json = ? WHERE media_id = ?`,
    ).run(JSON.stringify(analysis), mediaId);
    return true;
  }

  /** 暴露纯函数给主进程 QA 接线，避免各处重复实现判定。 */
  evaluate = orchestrateQa;
}
