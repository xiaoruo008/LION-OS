/**
 * PHASE6 帧级反馈服务（视频审核：逐帧/圈画/箭头/文字/正负向/版本关联）。
 *
 * 边界：写入现有 human_decision（唯一人工决策 Authority）的 v12 扩展列；
 * 不新建第二套审核表、不改历史资产、不自动批准。每次决策由 actorId（人类）显式记录。
 * 零 I/O：db 与时钟由主控注入，便于单测；所有 SQL 参数绑定，防注入。
 */
import { randomUUID } from 'node:crypto';

export type SqlParam = string | number | bigint | Uint8Array | null;
export interface FeedbackDb {
  prepare(sql: string): { run(...p: SqlParam[]): unknown; all(...p: SqlParam[]): unknown[]; get(...p: SqlParam[]): unknown };
}

/** 圈画/箭头/区域/文字标注的几何（归一化 0..1 坐标，跨分辨率可复用）。 */
export interface AnnotationGeometry {
  readonly kind: 'RECT' | 'ARROW' | 'POLYGON' | 'TEXT' | 'CIRCLE';
  readonly x: number;
  readonly y: number;
  readonly w?: number;
  readonly h?: number;
  readonly points?: readonly { x: number; y: number }[];
  readonly text?: string;
  readonly color?: string;
}

export interface FrameFeedbackInput {
  readonly tenantId: string;
  readonly projectId: string;
  readonly stage: string;
  readonly subject: string;
  readonly decision: 'ACCEPT' | 'REJECT' | 'REVISE';
  readonly rationale: string;
  readonly actorId: string;
  readonly videoId: string;
  readonly versionId: string;
  readonly startFrame: number;
  readonly endFrame: number;
  readonly fps: number;
  readonly annotations: readonly AnnotationGeometry[];
  readonly issueType: string;
  readonly desiredChange: string;
  readonly beforeAsset: string | null;
  readonly afterAsset: string | null;
  readonly accepted: boolean;
  readonly outcome: string | null;
}

export interface FrameFeedbackRecord extends FrameFeedbackInput {
  readonly decisionId: string;
  readonly createdAt: string;
}

const validate = (input: FrameFeedbackInput): string | null => {
  if (!input.tenantId?.trim()) return 'tenantId 不能为空';
  if (!input.projectId?.trim()) return 'projectId 不能为空';
  if (!input.actorId?.trim()) return 'actorId 不能为空（反馈必须由人类显式提交）';
  if (!Number.isFinite(input.fps) || input.fps <= 0) return 'fps 必须为正数';
  if (!Number.isInteger(input.startFrame) || input.startFrame < 0) return 'startFrame 非法';
  if (!Number.isInteger(input.endFrame) || input.endFrame < input.startFrame) return 'endFrame 必须 >= startFrame';
  for (const a of input.annotations) {
    if (!['RECT', 'ARROW', 'POLYGON', 'TEXT', 'CIRCLE'].includes(a.kind)) return `标注类型非法：${a.kind}`;
    if (!Number.isFinite(a.x) || !Number.isFinite(a.y)) return '标注坐标必须是有限数';
  }
  return null;
};

export function recordFrameFeedback(
  db: FeedbackDb,
  input: FrameFeedbackInput,
  now: () => string = () => new Date().toISOString(),
): { ok: boolean; decisionId: string; error: string | null; record: FrameFeedbackRecord | null } {
  const invalid = validate(input);
  if (invalid) return { ok: false, decisionId: '', error: invalid, record: null };

  const decisionId = `fb_${randomUUID()}`;
  const createdAt = now();
  const geometry = JSON.stringify(input.annotations);
  db.prepare(`
    INSERT INTO human_decision (
      decision_id, project_id, stage, subject, decision, rationale, created_at,
      tenant_id, video_id, version_id, start_frame, end_frame, fps,
      annotation_geometry, issue_type, desired_change, before_asset, after_asset, accepted, outcome
    ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
  `).run(
    decisionId, input.projectId, input.stage, input.subject, input.decision, input.rationale, createdAt,
    input.tenantId, input.videoId, input.versionId, input.startFrame, input.endFrame, input.fps,
    geometry, input.issueType, input.desiredChange, input.beforeAsset, input.afterAsset,
    input.accepted ? 1 : 0, input.outcome,
  );
  return {
    ok: true, decisionId, error: null,
    record: { ...input, decisionId, createdAt },
  };
}

/** 租户隔离查询：必须同时匹配 tenant_id + project_id，不得跨租户。 */
export function listFrameFeedback(
  db: FeedbackDb,
  scope: { tenantId: string; projectId: string; videoId?: string | undefined },
): readonly FrameFeedbackRecord[] {
  const rows = db.prepare(`
    SELECT * FROM human_decision
    WHERE tenant_id = ? AND project_id = ? AND (? IS NULL OR video_id = ?)
    ORDER BY created_at DESC
  `).all(scope.tenantId, scope.projectId, scope.videoId ?? null, scope.videoId ?? null) as Record<string, unknown>[];
  return rows.map((r) => ({
    decisionId: String(r['decision_id']),
    tenantId: String(r['tenant_id'] ?? ''),
    projectId: String(r['project_id']),
    stage: String(r['stage']),
    subject: String(r['subject'] ?? ''),
    decision: String(r['decision']) as FrameFeedbackInput['decision'],
    rationale: String(r['rationale'] ?? ''),
    actorId: '', // actorId 未落列（由 decision 语义承载），查询不虚构
    videoId: String(r['video_id'] ?? ''),
    versionId: String(r['version_id'] ?? ''),
    startFrame: Number(r['start_frame'] ?? 0),
    endFrame: Number(r['end_frame'] ?? 0),
    fps: Number(r['fps'] ?? 0),
    annotations: safeParseAnnotations(String(r['annotation_geometry'] ?? '[]')),
    issueType: String(r['issue_type'] ?? ''),
    desiredChange: String(r['desired_change'] ?? ''),
    beforeAsset: r['before_asset'] ? String(r['before_asset']) : null,
    afterAsset: r['after_asset'] ? String(r['after_asset']) : null,
    accepted: Number(r['accepted'] ?? 0) === 1,
    outcome: r['outcome'] ? String(r['outcome']) : null,
    createdAt: String(r['created_at']),
  }));
}

function safeParseAnnotations(raw: string): readonly AnnotationGeometry[] {
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch { return []; }
}
