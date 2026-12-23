/**
 * LOOP32 本地可信身份、会话与工作区权限服务。
 *
 * 安全边界：
 * - 会话由主进程签发并绑定 webContents.id；Renderer 不能伪造其它会话。
 * - 凭证只以 scrypt 哈希保存；明文密码不落库、不写日志。
 * - 所有资源权限在主进程按 workspace 归属校验，不信任请求里的 tenantId/customerId。
 */

import crypto from 'node:crypto';
import os from 'node:os';
import type { WorksDb } from './works-db.ts';

export type Role = 'OWNER' | 'ADMIN' | 'EDITOR' | 'VIEWER';

const ROLE_RANK: Readonly<Record<Role, number>> = {
  VIEWER: 0,
  EDITOR: 1,
  ADMIN: 2,
  OWNER: 3,
};

const OWNER_ID = 'usr_owner_local';
const TOKEN_BYTES = 32;

type Row = Record<string, unknown>;

function str(value: unknown, fallback = ''): string {
  return value === null || value === undefined ? fallback : String(value);
}

function num(value: unknown): number {
  const n = Number(value);
  return Number.isFinite(n) ? n : 0;
}

function sha256(value: string): string {
  return crypto.createHash('sha256').update(value, 'utf-8').digest('hex');
}

function hashPassword(password: string, salt: string): string {
  return crypto.scryptSync(password, salt, 64).toString('hex');
}

function safeEqualHex(a: string, b: string): boolean {
  if (a.length !== b.length || !/^[0-9a-f]+$/i.test(a) || !/^[0-9a-f]+$/i.test(b)) return false;
  return crypto.timingSafeEqual(Buffer.from(a, 'hex'), Buffer.from(b, 'hex'));
}

export interface Principal {
  readonly userId: string;
  readonly displayName: string;
  readonly workspaceId: string;
  readonly role: Role;
}

export interface AuthSession {
  readonly token: string;
  readonly principal: Principal;
}

export interface MemberView {
  readonly userId: string;
  readonly displayName: string;
  readonly role: Role;
  readonly workspaceId: string;
}

export interface CreateMemberInput {
  readonly displayName: string;
  readonly password: string;
  readonly role: Role;
  readonly workspaceId: string;
}

export interface CustomerGrantView {
  readonly aclId: string;
  readonly customerId: string;
  readonly userId: string;
  readonly displayName: string;
  readonly permission: 'READ' | 'WRITE';
  readonly createdAt: string;
}

export class AuthorizationError extends Error {
  readonly code: 'UNAUTHORIZED' | 'FORBIDDEN' | 'NOT_FOUND';

  constructor(code: 'UNAUTHORIZED' | 'FORBIDDEN' | 'NOT_FOUND', message: string) {
    super(message);
    this.code = code;
    this.name = 'AuthorizationError';
  }
}

export class SecurityService {
  readonly #db: WorksDb;
  readonly #audit: ((event: string, payload: Record<string, unknown>) => void) | null;
  readonly #tokens: Map<number, string>;

  constructor(db: WorksDb, audit?: (event: string, payload: Record<string, unknown>) => void) {
    this.#db = db;
    this.#audit = audit ?? null;
    this.#tokens = new Map<number, string>();
  }

  /** 首次启动绑定本机 OS 用户为 OWNER；不创建公开账户，不保存明文密码。 */
  bootstrapOwner(): Principal {
    const ts = this.#db.now();
    const osUser = os.userInfo().username || 'local-user';
    const ws = this.#db.raw
      .prepare('SELECT workspace_id FROM workspace ORDER BY created_at ASC LIMIT 1')
      .get() as Row | undefined;
    const workspaceId = str(ws?.workspace_id);
    if (!workspaceId) throw new Error('没有可用的 workspace，无法绑定 OWNER');

    this.#db.raw
      .prepare(
        `INSERT OR IGNORE INTO identity_user (user_id, display_name, os_user, created_at)
         VALUES (?, ?, ?, ?)`,
      )
      .run(OWNER_ID, '本机所有者', osUser, ts);
    this.#db.raw
      .prepare(
        `INSERT OR IGNORE INTO workspace_member (workspace_id, user_id, role, created_at)
         VALUES (?, ?, 'OWNER', ?)`,
      )
      .run(workspaceId, OWNER_ID, ts);
    return {
      userId: OWNER_ID,
      displayName: '本机所有者',
      workspaceId,
      role: 'OWNER',
    };
  }

  /** 当前 webContents 没有会话时，自动绑定本机 OWNER；退出登录后返回 null。 */
  sessionFor(webContentsId: number): AuthSession | null {
    const cached = this.#tokens.get(webContentsId);
    if (cached) {
      const row = this.#db.raw
        .prepare('SELECT user_id, workspace_id FROM auth_session WHERE token_hash = ? AND revoked_at IS NULL LIMIT 1')
        .get(sha256(cached)) as Row | undefined;
      const principal = row ? this.#principalOf(str(row.user_id), str(row.workspace_id)) : null;
      if (principal) return { token: cached, principal };
      this.#tokens.delete(webContentsId);
    }
    const existing = this.#db.raw
      .prepare(
        `SELECT session_id, user_id, workspace_id FROM auth_session
         WHERE web_contents_id = ? AND revoked_at IS NULL
         ORDER BY last_used_at DESC LIMIT 1`,
      )
      .get(webContentsId) as Row | undefined;
    if (existing) {
      const principal = this.#principalOf(str(existing.user_id), str(existing.workspace_id));
      if (!principal) return null;
      return this.#issueToken(principal, webContentsId);
    }
    const owner = this.bootstrapOwner();
    return this.#issueToken(owner, webContentsId);
  }

  login(userId: string, password: string, webContentsId: number): AuthSession | null {
    const cred = this.#db.raw
      .prepare('SELECT salt, hash FROM user_credential WHERE user_id = ?')
      .get(userId) as Row | undefined;
    if (!cred) return null;
    const actual = hashPassword(password, str(cred.salt));
    if (!safeEqualHex(actual, str(cred.hash))) return null;

    const member = this.#db.raw
      .prepare('SELECT workspace_id, role FROM workspace_member WHERE user_id = ? ORDER BY created_at LIMIT 1')
      .get(userId) as Row | undefined;
    if (!member) return null;
    const principal = this.#principalOf(userId, str(member.workspace_id));
    if (!principal) return null;
    return this.#issueToken(principal, webContentsId);
  }

  logout(token: string): void {
    if (!token) return;
    for (const [webContentsId, cached] of this.#tokens) {
      if (cached === token) this.#tokens.delete(webContentsId);
    }
    const hash = sha256(token);
    this.#db.raw
      .prepare('UPDATE auth_session SET revoked_at = ? WHERE token_hash = ? AND revoked_at IS NULL')
      .run(this.#db.now(), hash);
    this.#audit?.('auth.logout', { result: 'OK' });
  }

  authorize(token: string | undefined, webContentsId: number, required: Role = 'VIEWER'): Principal {
    if (!token) throw new AuthorizationError('UNAUTHORIZED', '未登录或会话已失效');
    const row = this.#db.raw
      .prepare(
        `SELECT user_id, workspace_id, web_contents_id FROM auth_session
         WHERE token_hash = ? AND revoked_at IS NULL LIMIT 1`,
      )
      .get(sha256(token)) as Row | undefined;
    if (!row || num(row.web_contents_id) !== webContentsId) {
      throw new AuthorizationError('UNAUTHORIZED', '会话无效或与当前窗口不匹配');
    }
    const principal = this.#principalOf(str(row.user_id), str(row.workspace_id));
    if (!principal) throw new AuthorizationError('UNAUTHORIZED', '用户或成员关系不存在');
    if (ROLE_RANK[principal.role] < ROLE_RANK[required]) {
      this.#audit?.('auth.access.denied', {
        userId: principal.userId,
        workspaceId: principal.workspaceId,
        required,
        actual: principal.role,
      });
      throw new AuthorizationError('FORBIDDEN', '当前角色无权执行该操作');
    }
    this.#db.raw
      .prepare('UPDATE auth_session SET last_used_at = ? WHERE token_hash = ?')
      .run(this.#db.now(), sha256(token));
    return principal;
  }

  createMember(actor: Principal, input: CreateMemberInput): MemberView {
    if (ROLE_RANK[actor.role] < ROLE_RANK.ADMIN) {
      throw new AuthorizationError('FORBIDDEN', '只有管理员或所有者可以新增成员');
    }
    if (input.workspaceId !== actor.workspaceId) {
      throw new AuthorizationError('FORBIDDEN', '不能向其它工作区新增成员');
    }
    const password = input.password;
    if (password.length < 8) throw new Error('密码长度至少 8 位');
    if (!['OWNER', 'ADMIN', 'EDITOR', 'VIEWER'].includes(input.role)) throw new Error('角色无效');

    const userId = `usr_${crypto.randomUUID().replace(/-/g, '').slice(0, 18)}`;
    const ts = this.#db.now();
    const salt = crypto.randomBytes(16).toString('hex');
    const digest = hashPassword(password, salt);
    this.#db.transaction(() => {
      this.#db.raw
        .prepare('INSERT INTO identity_user (user_id, display_name, os_user, created_at) VALUES (?, ?, NULL, ?)')
        .run(userId, input.displayName.trim() || '未命名成员', ts);
      this.#db.raw
        .prepare('INSERT INTO user_credential (user_id, salt, hash, algo, created_at) VALUES (?, ?, ?, ?, ?)')
        .run(userId, salt, digest, 'scrypt-sha256-64', ts);
      this.#db.raw
        .prepare('INSERT INTO workspace_member (workspace_id, user_id, role, created_at) VALUES (?, ?, ?, ?)')
        .run(input.workspaceId, userId, input.role, ts);
      this.#db.raw
        .prepare(
          `INSERT INTO knowledge_audit (audit_id, target_kind, target_id, action, actor_id, to_status, reason, created_at)
           VALUES (?, 'IDENTITY', ?, 'CREATE', ?, ?, ?, ?)`,
        )
        .run(`aud_${crypto.randomUUID().replace(/-/g, '').slice(0, 18)}`, userId, actor.userId, input.role, '新增工作区成员', ts);
    });
    return {
      userId,
      displayName: input.displayName.trim() || '未命名成员',
      role: input.role,
      workspaceId: input.workspaceId,
    };
  }

  listMembers(principal: Principal): readonly MemberView[] {
    const rows = this.#db.raw
      .prepare(
        `SELECT u.user_id, u.display_name, m.role, m.workspace_id
         FROM workspace_member m JOIN identity_user u ON u.user_id = m.user_id
         WHERE m.workspace_id = ? ORDER BY m.created_at ASC`,
      )
      .all(principal.workspaceId) as Row[];
    return rows.map((r) => ({
      userId: str(r.user_id),
      displayName: str(r.display_name),
      role: str(r.role) as Role,
      workspaceId: str(r.workspace_id),
    }));
  }

  /** OWNER/ADMIN 显式把某个客户授权给成员；默认拒绝，不做隐式全工作区可见。 */
  grantCustomer(
    actor: Principal,
    customerId: string,
    userId: string,
    permission: 'READ' | 'WRITE',
  ): CustomerGrantView {
    if (ROLE_RANK[actor.role] < ROLE_RANK.ADMIN) {
      throw new AuthorizationError('FORBIDDEN', '只有管理员或所有者可以分配客户权限');
    }
    if (!['READ', 'WRITE'].includes(permission)) throw new Error('权限值无效');
    const customer = this.#db.raw
      .prepare('SELECT workspace_id FROM customer WHERE customer_id = ?')
      .get(customerId) as Row | undefined;
    if (!customer) throw new AuthorizationError('NOT_FOUND', '客户不存在');
    this.assertWorkspace(actor, str(customer.workspace_id));
    const member = this.#db.raw
      .prepare('SELECT 1 FROM workspace_member WHERE workspace_id = ? AND user_id = ?')
      .get(actor.workspaceId, userId) as Row | undefined;
    if (!member) throw new AuthorizationError('NOT_FOUND', '成员不存在或不在当前工作区');

    const ts = this.#db.now();
    const aclId = `acl_${crypto.randomUUID().replace(/-/g, '').slice(0, 20)}`;
    this.#db.raw
      .prepare(
        `INSERT INTO customer_acl
         (acl_id, workspace_id, customer_id, user_id, permission, granted_by, created_at)
         VALUES (?,?,?,?,?,?,?)
         ON CONFLICT(customer_id, user_id) DO UPDATE SET permission = excluded.permission`,
      )
      .run(aclId, actor.workspaceId, customerId, userId, permission, actor.userId, ts);
    this.#audit?.('auth.customer.grant', { actorId: actor.userId, customerId, userId, permission });
    const display = this.#db.raw
      .prepare('SELECT display_name FROM identity_user WHERE user_id = ?')
      .get(userId) as Row | undefined;
    return {
      aclId, customerId, userId, permission, createdAt: ts,
      displayName: str(display?.display_name),
    };
  }

  revokeCustomerGrant(actor: Principal, customerId: string, userId: string): void {
    if (ROLE_RANK[actor.role] < ROLE_RANK.ADMIN) {
      throw new AuthorizationError('FORBIDDEN', '只有管理员或所有者可以撤销客户权限');
    }
    this.assertCustomer(actor, customerId);
    this.#db.raw
      .prepare('DELETE FROM customer_acl WHERE customer_id = ? AND user_id = ? AND workspace_id = ?')
      .run(customerId, userId, actor.workspaceId);
    this.#audit?.('auth.customer.revoke', { actorId: actor.userId, customerId, userId });
  }

  listCustomerGrants(principal: Principal, customerId: string): readonly CustomerGrantView[] {
    this.assertCustomer(principal, customerId);
    const rows = this.#db.raw
      .prepare(
        `SELECT a.acl_id, a.customer_id, a.user_id, a.permission, a.created_at, u.display_name
         FROM customer_acl a JOIN identity_user u ON u.user_id = a.user_id
         WHERE a.customer_id = ? AND a.workspace_id = ? ORDER BY a.created_at ASC`,
      )
      .all(customerId, principal.workspaceId) as Row[];
    return rows.map((r) => ({
      aclId: str(r.acl_id),
      customerId: str(r.customer_id),
      userId: str(r.user_id),
      displayName: str(r.display_name),
      permission: str(r.permission) as 'READ' | 'WRITE',
      createdAt: str(r.created_at),
    }));
  }

  assertWorkspace(principal: Principal, workspaceId: string): void {
    if (workspaceId !== principal.workspaceId) {
      throw new AuthorizationError('FORBIDDEN', '跨工作区访问被拒绝');
    }
  }

  /**
   * LOOP32 v7：客户级 ACL 单一真源。
   * 工作区成员身份只保证「同一工作区」；客户数据必须再过这一层。
   * OWNER（本机所有者）全放行；其余角色默认拒绝，必须显式授权。
   */
  assertCustomerAcl(principal: Principal, customerId: string): void {
    if (!customerId || principal.role === 'OWNER') return;
    const row = this.#db.raw
      .prepare(
        `SELECT 1 FROM customer_acl
         WHERE customer_id = ? AND user_id = ? AND workspace_id = ? LIMIT 1`,
      )
      .get(customerId, principal.userId, principal.workspaceId) as Row | undefined;
    if (!row) {
      this.#audit?.('auth.customer.denied', {
        userId: principal.userId, customerId, workspaceId: principal.workspaceId,
      });
      throw new AuthorizationError('FORBIDDEN', '当前成员未获得该客户的访问授权');
    }
  }

  assertCustomer(principal: Principal, customerId: string): void {
    if (!customerId) return;
    const row = this.#db.raw
      .prepare('SELECT workspace_id FROM customer WHERE customer_id = ?')
      .get(customerId) as Row | undefined;
    if (!row) throw new AuthorizationError('NOT_FOUND', '客户不存在');
    this.assertWorkspace(principal, str(row.workspace_id));
    this.assertCustomerAcl(principal, customerId);
  }

  assertProject(principal: Principal, projectId: string): void {
    if (!projectId) return;
    const row = this.#db.raw
      .prepare('SELECT workspace_id, customer_id FROM project WHERE project_id = ?')
      .get(projectId) as Row | undefined;
    if (!row) throw new AuthorizationError('NOT_FOUND', '项目不存在');
    this.assertWorkspace(principal, str(row.workspace_id));
    const customerId = str(row.customer_id);
    if (customerId) {
      this.assertCustomerAcl(principal, customerId);
      return;
    }
    // 独立 QA B1：未归属客户的历史项目不再对全体工作区成员默认放行。
    // 否则以 projectId 为入口的 asset / generation_request / qa_result /
    // human_correction 等资源查询会绕过客户级 ACL，形成隔离空转。
    if (principal.role !== 'OWNER') {
      this.#audit?.('auth.project.unassigned.denied', {
        userId: principal.userId, projectId, workspaceId: principal.workspaceId,
      });
      throw new AuthorizationError('FORBIDDEN', '项目尚未归属客户，仅所有者可访问；请先完成客户绑定');
    }
  }

  assertSku(principal: Principal, skuId: string): void {
    if (!skuId) return;
    const row = this.#db.raw
      .prepare('SELECT project_id, customer_id FROM product_truth WHERE sku_id = ?')
      .get(skuId) as Row | undefined;
    if (!row) throw new AuthorizationError('NOT_FOUND', '商品不存在');
    if (str(row.customer_id)) this.assertCustomerAcl(principal, str(row.customer_id));
    this.assertProject(principal, str(row.project_id));
  }

  assertAsset(principal: Principal, assetId: string): void {
    if (!assetId) return;
    const row = this.#db.raw
      .prepare('SELECT project_id FROM asset WHERE asset_id = ?')
      .get(assetId) as Row | undefined;
    if (!row) throw new AuthorizationError('NOT_FOUND', '素材不存在');
    this.assertProject(principal, str(row.project_id));
  }

  assertCorrection(principal: Principal, correctionId: string): void {
    if (!correctionId) return;
    const row = this.#db.raw
      .prepare('SELECT project_id FROM human_correction WHERE correction_id = ?')
      .get(correctionId) as Row | undefined;
    if (!row) throw new AuthorizationError('NOT_FOUND', '修正记录不存在');
    this.assertProject(principal, str(row.project_id));
  }

  assertGeneration(principal: Principal, generationRequestId: string): void {
    if (!generationRequestId) return;
    const row = this.#db.raw
      .prepare('SELECT project_id FROM generation_request WHERE request_id = ?')
      .get(generationRequestId) as Row | undefined;
    if (!row) throw new AuthorizationError('NOT_FOUND', '生成记录不存在');
    this.assertProject(principal, str(row.project_id));
  }

  assertQa(principal: Principal, qaId: string): void {
    if (!qaId) return;
    const row = this.#db.raw
      .prepare('SELECT project_id FROM qa_result WHERE qa_id = ?')
      .get(qaId) as Row | undefined;
    if (!row) throw new AuthorizationError('NOT_FOUND', 'QA 记录不存在');
    this.assertProject(principal, str(row.project_id));
  }

  assertOutcome(principal: Principal, outcomeId: string): void {
    if (!outcomeId) return;
    const row = this.#db.raw
      .prepare('SELECT project_id FROM outcome_record WHERE outcome_id = ?')
      .get(outcomeId) as Row | undefined;
    if (!row) throw new AuthorizationError('NOT_FOUND', '结果记录不存在');
    this.assertProject(principal, str(row.project_id));
  }

  assertMedia(principal: Principal, mediaId: string): void {
    if (!mediaId) return;
    const row = this.#db.raw
      .prepare('SELECT project_id FROM founder_media WHERE media_id = ?')
      .get(mediaId) as Row | undefined;
    if (!row) throw new AuthorizationError('NOT_FOUND', '媒体记录不存在');
    this.assertProject(principal, str(row.project_id));
  }

  assertSpecimen(principal: Principal, specimenId: string): void {
    if (!specimenId) return;
    const row = this.#db.raw
      .prepare('SELECT workspace_id, sku_id FROM specimen WHERE specimen_id = ?')
      .get(specimenId) as Row | undefined;
    if (!row) throw new AuthorizationError('NOT_FOUND', '实物档案不存在');
    this.assertWorkspace(principal, str(row.workspace_id));
    this.assertSku(principal, str(row.sku_id));
  }

  /** 按请求对象中的资源 ID 做主进程侧范围校验。 */
  assertRequestScope(principal: Principal, request: Record<string, unknown>): void {
    this.assertWorkspace(principal, str(request.workspaceId) || principal.workspaceId);
    this.assertProject(principal, str(request.projectId));
    this.assertCustomer(principal, str(request.customerId));
    this.assertSku(principal, str(request.skuId) || str(request.productId));
    this.assertAsset(principal, str(request.assetId) || str(request.realAssetId) || str(request.generatedAssetId));
    this.assertCorrection(principal, str(request.correctionId));
    this.assertGeneration(principal, str(request.generationRequestId));
    this.assertQa(principal, str(request.qaId));
    this.assertOutcome(principal, str(request.outcomeId));
    this.assertMedia(principal, str(request.mediaId));
    this.assertSpecimen(principal, str(request.specimenId));
  }

  #principalOf(userId: string, workspaceId: string): Principal | null {
    const row = this.#db.raw
      .prepare(
        `SELECT u.display_name, m.role FROM identity_user u
         JOIN workspace_member m ON m.user_id = u.user_id
         WHERE u.user_id = ? AND m.workspace_id = ?`,
      )
      .get(userId, workspaceId) as Row | undefined;
    if (!row) return null;
    return {
      userId,
      displayName: str(row.display_name),
      workspaceId,
      role: str(row.role) as Role,
    };
  }

  #issueToken(principal: Principal, webContentsId: number): AuthSession {
    const token = crypto.randomBytes(TOKEN_BYTES).toString('base64url');
    const ts = this.#db.now();
    this.#db.raw
      .prepare('UPDATE auth_session SET revoked_at = ? WHERE web_contents_id = ? AND revoked_at IS NULL')
      .run(ts, webContentsId);
    this.#db.raw
      .prepare(
        `INSERT INTO auth_session
         (session_id, token_hash, user_id, workspace_id, web_contents_id, created_at, last_used_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        `ses_${crypto.randomUUID().replace(/-/g, '').slice(0, 18)}`,
        sha256(token),
        principal.userId,
        principal.workspaceId,
        webContentsId,
        ts,
        ts,
      );
    this.#tokens.set(webContentsId, token);
    return { token, principal };
  }
}
