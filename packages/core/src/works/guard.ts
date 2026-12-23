/**
 * Works 边界守卫。
 *
 * ADR-002 D10 的运行时强制层：Works 记录中出现任务状态 / 队列 / 执行者 / 审批 / 重试
 * 类字段即视为"Works 正在变成第二个 Authority"，直接抛错。
 *
 * 允许的例外只有**溯源外键**（authorityTaskId / submittedAuthorityTaskId）——
 * 它回答"这条资产由谁产出"，不回答"它现在处于什么状态"。
 */

export interface BoundaryFinding {
  readonly path: string;
  readonly key: string;
  readonly reason: string;
}

export class WorksBoundaryViolation extends Error {
  readonly findings: readonly BoundaryFinding[];

  constructor(findings: readonly BoundaryFinding[]) {
    const lines = findings.map((f) => `  - ${f.path}: "${f.key}" (${f.reason})`);
    super(`Works 记录包含 Authority 类字段，违反 ADR-002 D10:\n${lines.join('\n')}`);
    this.name = 'WorksBoundaryViolation';
    this.findings = findings;
  }
}

/** 归一化：小写并去掉分隔符，使 task_status / taskStatus / TASK-STATUS 命中同一规则。 */
function normalizeKey(key: string): string {
  return key.toLowerCase().replace(/[_-]/g, '');
}

/**
 * 禁止出现在 Works 记录中的字段（归一化后）。
 * 每一条都对应一个被 ADR-002 明确禁止的概念。
 */
const FORBIDDEN: ReadonlyMap<string, string> = new Map([
  ['taskstatus', '任务状态属于 Authority'],
  ['taskstate', '任务状态属于 Authority'],
  ['taskphase', '任务阶段属于 Authority'],
  ['queueposition', '队列位置属于 Authority'],
  ['queueindex', '队列顺序属于 Authority'],
  ['queue', '队列属于 Authority'],
  ['taskqueue', '队列属于 Authority'],
  ['assignedagent', '执行者分配属于 Authority'],
  ['agentid', '执行者身份属于 Authority'],
  ['executor', '执行者属于 Authority'],
  ['workerid', '执行者属于 Authority'],
  ['retrycount', '重试计数属于 Authority'],
  ['retries', '重试属于 Authority'],
  ['attempt', '重试计数属于 Authority'],
  ['attempts', '重试计数属于 Authority'],
  ['maxretries', '重试策略属于 Authority'],
  ['heartbeat', '心跳属于 Authority'],
  ['heartbeatat', '心跳属于 Authority'],
  ['gateid', '审批门属于 Authority'],
  ['approvalstatus', '审批状态属于 Authority'],
  ['approvalstate', '审批状态属于 Authority'],
  ['pendingapproval', '审批状态属于 Authority'],
  ['progresspercent', '进度由 Authority 给出，不得在 Works 计算'],
  ['eta', '预计完成时间属于 Authority'],
  ['scheduledslot', '调度属于 Authority'],
]);

/** 允许的溯源外键（归一化后）。 */
const ALLOWED_TRACE_KEYS: ReadonlySet<string> = new Set([
  'authoritytaskid',
  'submittedauthoritytaskid',
]);

export function scanForAuthorityFields(value: unknown, path = '$'): BoundaryFinding[] {
  const findings: BoundaryFinding[] = [];

  const walk = (node: unknown, currentPath: string): void => {
    if (node === null || typeof node !== 'object') return;

    if (Array.isArray(node)) {
      node.forEach((item, i) => walk(item, `${currentPath}[${i}]`));
      return;
    }

    for (const [key, child] of Object.entries(node as Record<string, unknown>)) {
      const norm = normalizeKey(key);
      if (!ALLOWED_TRACE_KEYS.has(norm)) {
        const reason = FORBIDDEN.get(norm);
        if (reason) {
          findings.push({ path: currentPath, key, reason });
        }
      }
      walk(child, `${currentPath}.${key}`);
    }
  };

  walk(value, path);
  return findings;
}

/** 断言：记录只含业务资产字段。发现违规即抛 WorksBoundaryViolation。 */
export function assertAssetOnly<T>(record: T): T {
  const findings = scanForAuthorityFields(record);
  if (findings.length > 0) throw new WorksBoundaryViolation(findings);
  return record;
}

/**
 * 断言相对路径。Works 内一切路径必须相对，禁止绝对路径与盘符 ——
 * 绝对路径会把机器状态泄漏进业务资产（LOOP04 的脱敏脚本正是在补救这类问题）。
 */
export function assertRelativePath(relPath: string): string {
  const absolute = /^([a-zA-Z]:[\\/]|[\\/])/.test(relPath);
  const traversal = relPath.split(/[\\/]/).includes('..');
  if (absolute || traversal) {
    throw new Error(`Works 路径必须为相对路径且不含 ".."：${relPath}`);
  }
  return relPath;
}

/** 内容寻址格式校验：sha256-<64 hex>。 */
export function assertDigest(digest: string): string {
  if (!/^sha256-[0-9a-f]{64}$/.test(digest)) {
    throw new Error(`digest 必须形如 sha256-<64 hex>，收到：${digest}`);
  }
  return digest;
}
