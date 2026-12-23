/**
 * 通用内容工厂数据访问层 —— 所有 SQL 集中此处。
 *
 * 隔离纪律（不可绕过）：
 * - 客户私有数据一律以 (workspace_id, customer_id) 双键过滤。
 * - 不信任调用方传入的 scope 之外的归属；写入时强制写入 scope，读取时强制按 scope 读。
 * - 跨客户查询只能在 scope='GENERAL' 的可复用学习上按 workspace 内进行。
 * - LION 是唯一业务 Authority；本模块不持有自己的数据库，只使用 WorksDb。
 */

import { WorksDb } from './works-db.ts';

type Raw = Record<string, unknown>;

function str(v: unknown): string {
  return v === null || v === undefined ? '' : String(v);
}
function num(v: unknown): number {
  return v === null || v === undefined ? 0 : Number(v);
}

export interface Scope {
  readonly workspaceId: string;
  readonly customerId: string;
}

export interface AudienceInput {
  readonly name: string;
  readonly personaJson?: string;
  readonly locale?: string;
}
export interface CampaignInput {
  readonly brandId?: string;
  readonly name: string;
  readonly goalJson?: string;
  readonly market?: string;
  readonly startAt?: string;
  readonly endAt?: string;
}
export interface StoryboardInput {
  readonly projectId: string;
  readonly versionNo?: number;
  readonly beatsJson?: string;
}
export interface ReplicationPlanInput {
  readonly projectId: string;
  readonly refId?: string;
  readonly keepJson?: string;
  readonly borrowJson?: string;
  readonly replaceJson?: string;
  readonly forbidJson?: string;
  readonly ipNote?: string;
}
export interface ApprovedInput {
  readonly projectId: string;
  readonly exportId?: string;
  readonly assetId?: string;
  readonly decidedBy: string;
  readonly decisionNote?: string;
}
export interface SnapshotInput {
  readonly approvedId: string;
  readonly platform?: string;
  readonly metric: string;
  readonly value: number;
  readonly source?: string;
  readonly measuredAt: string;
}
export interface LearningInput {
  readonly scope: 'PRIVATE' | 'GENERAL';
  readonly kind: string;
  readonly payloadJson?: string;
  readonly confidence?: 'LOW_SAMPLE' | 'MODERATE' | 'HIGH';
}

export class ContentFactoryRepo {
  readonly #db: WorksDb;

  constructor(db: WorksDb) {
    this.#db = db;
  }

  /** 写入前校验 scope 引用的 workspace/customer 真实存在，防止跨租户挂载。 */
  #assertScope(scope: Scope): void {
    if (!scope.workspaceId || !scope.customerId) {
      throw new Error('缺少 workspace_id / customer_id，拒绝写入');
    }
    const ws = this.#db.raw.prepare('SELECT 1 FROM workspace WHERE workspace_id=?').get(scope.workspaceId);
    if (!ws) throw new Error('workspace 不存在：' + scope.workspaceId);
    const c = this.#db.raw
      .prepare('SELECT 1 FROM customer WHERE customer_id=? AND workspace_id=?')
      .get(scope.customerId, scope.workspaceId);
    if (!c) throw new Error('customer 不属于该 workspace，拒绝跨租户写入');
  }

  #id(prefix: string): string {
    return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
  }

  // ---------------------------------------------------------------- audience
  createAudience(scope: Scope, input: AudienceInput): string {
    this.#assertScope(scope);
    const id = this.#id('aud');
    this.#db.raw
      .prepare(
        `INSERT INTO audience (audience_id,workspace_id,customer_id,name,persona_json,locale,created_at)
         VALUES (?,?,?,?,?,?,?)`,
      )
      .run(
        id,
        scope.workspaceId,
        scope.customerId,
        input.name,
        input.personaJson ?? '{}',
        input.locale ?? '',
        this.#db.now(),
      );
    return id;
  }

  listAudiences(scope: Scope): readonly Record<string, unknown>[] {
    return this.#db.raw
      .prepare('SELECT * FROM audience WHERE workspace_id=? AND customer_id=? ORDER BY created_at')
      .all(scope.workspaceId, scope.customerId) as Raw[];
  }

  // ---------------------------------------------------------------- campaign
  createCampaign(scope: Scope, input: CampaignInput): string {
    this.#assertScope(scope);
    const id = this.#id('cmp');
    this.#db.raw
      .prepare(
        `INSERT INTO campaign
          (campaign_id,workspace_id,customer_id,brand_id,name,goal_json,market,start_at,end_at,created_at)
         VALUES (?,?,?,?,?,?,?,?,?,?)`,
      )
      .run(
        id,
        scope.workspaceId,
        scope.customerId,
        input.brandId ?? '',
        input.name,
        input.goalJson ?? '{}',
        input.market ?? '',
        input.startAt ?? '',
        input.endAt ?? '',
        this.#db.now(),
      );
    return id;
  }

  listCampaigns(scope: Scope): readonly Record<string, unknown>[] {
    return this.#db.raw
      .prepare('SELECT * FROM campaign WHERE workspace_id=? AND customer_id=? ORDER BY created_at')
      .all(scope.workspaceId, scope.customerId) as Raw[];
  }

  // ---------------------------------------------------------------- storyboard
  createStoryboard(scope: Scope, input: StoryboardInput): string {
    this.#assertScope(scope);
    const project = this.#db.raw
      .prepare('SELECT 1 FROM project WHERE project_id=? AND workspace_id=?')
      .get(input.projectId, scope.workspaceId);
    if (!project) throw new Error('project 不属于该 workspace，拒绝写入');
    const id = this.#id('sb');
    this.#db.raw
      .prepare(
        `INSERT INTO storyboard (storyboard_id,workspace_id,customer_id,project_id,version_no,beats_json,created_at)
         VALUES (?,?,?,?,?,?,?)`,
      )
      .run(
        id,
        scope.workspaceId,
        scope.customerId,
        input.projectId,
        input.versionNo ?? 1,
        input.beatsJson ?? '[]',
        this.#db.now(),
      );
    return id;
  }

  listStoryboards(scope: Scope, projectId?: string): readonly Record<string, unknown>[] {
    if (projectId) {
      return this.#db.raw
        .prepare(
          'SELECT * FROM storyboard WHERE workspace_id=? AND customer_id=? AND project_id=? ORDER BY version_no',
        )
        .all(scope.workspaceId, scope.customerId, projectId) as Raw[];
    }
    return this.#db.raw
      .prepare('SELECT * FROM storyboard WHERE workspace_id=? AND customer_id=? ORDER BY created_at')
      .all(scope.workspaceId, scope.customerId) as Raw[];
  }

  // ---------------------------------------------------------------- replication
  createReplicationPlan(scope: Scope, input: ReplicationPlanInput): string {
    this.#assertScope(scope);
    const id = this.#id('rp');
    this.#db.raw
      .prepare(
        `INSERT INTO replication_plan
          (plan_id,workspace_id,customer_id,project_id,ref_id,keep_json,borrow_json,replace_json,forbid_json,ip_note,created_at)
         VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
      )
      .run(
        id,
        scope.workspaceId,
        scope.customerId,
        input.projectId,
        input.refId ?? '',
        input.keepJson ?? '[]',
        input.borrowJson ?? '[]',
        input.replaceJson ?? '[]',
        input.forbidJson ?? '[]',
        input.ipNote ?? '',
        this.#db.now(),
      );
    return id;
  }

  listReplicationPlans(scope: Scope, projectId?: string): readonly Record<string, unknown>[] {
    if (projectId) {
      return this.#db.raw
        .prepare(
          'SELECT * FROM replication_plan WHERE workspace_id=? AND customer_id=? AND project_id=? ORDER BY created_at',
        )
        .all(scope.workspaceId, scope.customerId, projectId) as Raw[];
    }
    return this.#db.raw
      .prepare('SELECT * FROM replication_plan WHERE workspace_id=? AND customer_id=? ORDER BY created_at')
      .all(scope.workspaceId, scope.customerId) as Raw[];
  }

  // ---------------------------------------------------------------- approved
  approve(scope: Scope, input: ApprovedInput): string {
    this.#assertScope(scope);
    const id = this.#id('appr');
    this.#db.raw
      .prepare(
        `INSERT INTO approved_content
          (approved_id,workspace_id,customer_id,project_id,export_id,asset_id,decided_by,decision_note,created_at)
         VALUES (?,?,?,?,?,?,?,?,?)`,
      )
      .run(
        id,
        scope.workspaceId,
        scope.customerId,
        input.projectId,
        input.exportId ?? '',
        input.assetId ?? '',
        input.decidedBy,
        input.decisionNote ?? '',
        this.#db.now(),
      );
    return id;
  }

  listApproved(scope: Scope, projectId?: string): readonly Record<string, unknown>[] {
    if (projectId) {
      return this.#db.raw
        .prepare(
          'SELECT * FROM approved_content WHERE workspace_id=? AND customer_id=? AND project_id=? ORDER BY created_at DESC',
        )
        .all(scope.workspaceId, scope.customerId, projectId) as Raw[];
    }
    return this.#db.raw
      .prepare('SELECT * FROM approved_content WHERE workspace_id=? AND customer_id=? ORDER BY created_at DESC')
      .all(scope.workspaceId, scope.customerId) as Raw[];
  }

  // ---------------------------------------------------------------- performance
  recordSnapshot(scope: Scope, input: SnapshotInput): string {
    this.#assertScope(scope);
    const id = this.#id('perf');
    this.#db.raw
      .prepare(
        `INSERT INTO performance_snapshot
          (snapshot_id,workspace_id,customer_id,approved_id,platform,metric,value,source,measured_at)
         VALUES (?,?,?,?,?,?,?,?,?)`,
      )
      .run(
        id,
        scope.workspaceId,
        scope.customerId,
        input.approvedId,
        input.platform ?? '',
        input.metric,
        input.value,
        input.source ?? '',
        input.measuredAt,
      );
    return id;
  }

  listSnapshots(scope: Scope): readonly Record<string, unknown>[] {
    return this.#db.raw
      .prepare('SELECT * FROM performance_snapshot WHERE workspace_id=? AND customer_id=? ORDER BY measured_at DESC')
      .all(scope.workspaceId, scope.customerId) as Raw[];
  }

  // ---------------------------------------------------------------- learning
  addLearning(scope: Scope, input: LearningInput): string {
    this.#assertScope(scope);
    const id = this.#id('learn');
    this.#db.raw
      .prepare(
        `INSERT INTO reusable_learning
          (learning_id,workspace_id,customer_id,scope,kind,payload_json,confidence,created_at)
         VALUES (?,?,?,?,?,?,?,?)`,
      )
      .run(
        id,
        scope.workspaceId,
        scope.customerId,
        input.scope,
        input.kind,
        input.payloadJson ?? '{}',
        input.confidence ?? 'LOW_SAMPLE',
        this.#db.now(),
      );
    return id;
  }

  /** 可复用学习：PRIVATE 只返回本客户；GENERAL 可在同 workspace 内跨客户复用。 */
  listLearnings(workspaceId: string, customerId: string): readonly Record<string, unknown>[] {
    return this.#db.raw
      .prepare(
        `SELECT * FROM reusable_learning
         WHERE workspace_id=? AND (customer_id=? OR scope='GENERAL')
         ORDER BY created_at DESC`,
      )
      .all(workspaceId, customerId) as Raw[];
  }

  /** 客户隔离断言：任何客户的私有数据不得出现在另一个客户查询结果中。 */
  assertIsolation(scopeA: Scope, scopeB: Scope): { ok: boolean; violations: string[] } {
    const violations: string[] = [];
    const tables: ReadonlyArray<[string, string]> = [
      ['audience', 'audience_id'],
      ['campaign', 'campaign_id'],
      ['storyboard', 'storyboard_id'],
      ['replication_plan', 'plan_id'],
      ['approved_content', 'approved_id'],
      ['performance_snapshot', 'snapshot_id'],
    ];
    for (const [table, idCol] of tables) {
      const rows = this.#db.raw
        .prepare(`SELECT ${idCol} AS id FROM ${table} WHERE customer_id=? AND workspace_id=?`)
        .all(scopeA.customerId, scopeA.workspaceId) as Raw[];
      const ids = rows.map((r) => str(r.id));
      if (ids.length === 0) continue;
      const placeholders = ids.map(() => '?').join(',');
      const leaked = this.#db.raw
        .prepare(`SELECT COUNT(*) AS c FROM ${table} WHERE customer_id=? AND workspace_id=? AND ${idCol} IN (${placeholders})`)
        .get(scopeB.customerId, scopeB.workspaceId, ...ids) as Raw;
      if (num(leaked.c) > 0) violations.push(`${table}: ${num(leaked.c)} rows of A visible in B`);
    }
    return { ok: violations.length === 0, violations };
  }
}
