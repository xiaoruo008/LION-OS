/**
 * LOOP28 Agent C —— 人工审核业务后端（纯函数，deps 注入）。
 *
 * 边界铁律：
 * - 只读 Works 现有 Authority 表：asset / qa_result / generation_request / human_decision；
 * - human_decision 是唯一人工决策 Authority，不新建第二套审核表、不自行连接数据库；
 * - 不修改历史资产、不自动批准：每次决策必须由 actorId（人类）显式调用 recordDecision。
 *
 * 契约类型以只读方式引用 packages/core/src/loop28/contracts.ts（不另立平行类型）。
 * 媒体校验由主进程调用，连接与时钟经 deps 注入。
 */

/// <reference types="node" />
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type {
  ReviewDecision,
  ReviewItem,
  ReviewQueue,
  ReviewStatus,
} from '../../../packages/core/src/loop28/contracts.js';

// ---------------------------------------------------------------- deps 契约

type SqlParam = string | number | bigint | Uint8Array | null;

/** WorksDb.raw（node:sqlite DatabaseSync）的最小结构，便于主控注入与测试替身。 */
export interface ReviewSqlDatabase {
  prepare(sql: string): {
    all(...params: SqlParam[]): unknown[];
    get(...params: SqlParam[]): unknown;
    run(...params: SqlParam[]): unknown;
  };
  exec(sql: string): unknown;
}

/**
 * 主控注入的依赖。二选一即可：
 * - { db: worksDb }       —— WorksDb 实例，内部取 .raw
 * - { repo: worksRepo }   —— WorksRepo 实例，内部取 .db.raw
 * now 可选，仅用于测试确定性；缺省用系统时钟。
 */
export interface ReviewDeps {
  readonly db?: { readonly raw: ReviewSqlDatabase } | undefined;
  readonly repo?: { readonly db: { readonly raw: ReviewSqlDatabase } };
  readonly now?: () => string;
  readonly checkMedia?: (project: string, file: string, bytes: number, digest: string, hash: boolean) => boolean;
  readonly recordRevision?: (projectId: string, assetId: string, decisionId: string) => void;
}

export interface RecordDecisionResult {
  readonly state?: 'DUPLICATE';
  readonly ok: boolean;
  readonly decisionId: string;
  readonly error?: string;
}

function databaseOf(deps: ReviewDeps): ReviewSqlDatabase {
  const raw = deps?.db?.raw ?? deps?.repo?.db?.raw;
  if (!raw) {
    throw new Error('review-service: deps 必须注入 WorksDb(db.raw) 或 WorksRepo(repo.db.raw)');
  }
  return raw;
}

function nowOf(deps: ReviewDeps): string {
  return deps?.now?.() ?? new Date().toISOString();
}

function messageOf(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function rowOf(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' ? (value as Record<string, unknown>) : {};
}

function text(value: unknown): string | null {
  return value === null || value === undefined ? null : String(value);
}

// ---------------------------------------------------------------- 状态映射

const DECISIONS: readonly string[] = ['APPROVE', 'REJECT', 'REQUEST_REVISION'];

function statusOfDecision(decision: string | null): ReviewStatus {
  switch (decision) {
    case 'APPROVE':
      return 'APPROVED';
    case 'REJECT':
      return 'REJECTED';
    case 'REQUEST_REVISION':
      return 'REVISION_REQUESTED';
    default:
      return 'PENDING';
  }
}

// ---------------------------------------------------------------- 查询 SQL

/**
 * 待审集合 = 真实的 AI 图像/镜头资产（role 或 kind 命中），
 * LEFT JOIN 最新 qa_result / generation_request / human_decision。
 * 数量完全由实时查询结果决定，无 LIMIT、无硬编码。
 */
// Keep the indexed single-asset lookup for details and writes. A project
// queue ranks the same request metadata once, instead of parsing it per card.
const generationAsset = `COALESCE(json_extract(g3.params_json, '$.outputAssetId'), json_extract(g3.params_json, '$.result.assetId'), CASE WHEN g3.kind='VIDEO_SHOT_GENERATION' THEN json_extract(g3.params_json,'$.assetId') END)`;
const singleGeneration = `LEFT JOIN generation_request gen ON gen.request_id = (
  SELECT g3.request_id FROM generation_request g3
  WHERE g3.project_id = a.project_id
    AND json_valid(g3.params_json) = 1
    AND ${generationAsset} = a.asset_id
  ORDER BY g3.created_at DESC, g3.request_id DESC LIMIT 1
)`;
const projectGeneration = `LEFT JOIN (
  SELECT project_id, request_id, output_id,
         row_number() OVER (PARTITION BY project_id, output_id ORDER BY created_at DESC, request_id DESC) AS position
  FROM (
    SELECT project_id, request_id, created_at,
           CASE WHEN json_valid(g3.params_json) THEN CAST(${generationAsset} AS TEXT) END AS output_id
    FROM generation_request g3 WHERE g3.project_id=?
  )
) latest ON latest.project_id=a.project_id AND latest.output_id=a.asset_id AND latest.position=1
LEFT JOIN generation_request gen ON gen.request_id=latest.request_id`;

function reviewSelect(generationJoin: string) {
  return `
SELECT
  a.asset_id    AS assetId,
  a.project_id  AS projectId,
  a.sku_id      AS skuId,
  a.kind        AS kind,
  a.role        AS role,
  a.rel_path    AS relPath,
  a.duration_ms AS duration, a.width, a.height, e.export_id AS exportId, e.rel_path AS exportPath,
  e.clean_export AS cleanExport, e.duration_ms AS exportDuration, e.width AS exportWidth, e.height AS exportHeight,
  tv.timeline_id AS timelineId,tv.width AS timelineWidth,tv.height AS timelineHeight,tv.duration_ms AS timelineDuration,tv.fps,
  a.digest AS assetDigest, a.bytes AS assetBytes,
  e.digest AS exportDigest, e.channel AS exportChannel, e.qa_id AS exportQa,
  q.qa_id AS actualQa, q.passed AS qaPassed, q.target_asset_id AS qaOwner,
  tv.tracks_json AS tracks,
  a.created_at  AS createdAt,
  q.score_json      AS scoreJson,
  q.findings_json   AS findingsJson,
  q.target_asset_id AS qaTargetAssetId,
  q.preset AS qaPreset,
  tv.version_no AS timelineVersion,
  gen.params_json   AS genParamsJson,
  COALESCE((SELECT SUM(c.cost_cny) FROM credit_entry c WHERE c.request_id = gen.request_id),
    CASE WHEN gen.actual_cost >= 0 THEN gen.actual_cost ELSE NULL END) AS recordedCost,
  COALESCE(gen.request_id, (
    SELECT l.task_id FROM asset_lineage l
    JOIN generation_request g ON g.request_id = l.task_id
    WHERE l.child_asset_id = a.asset_id
    ORDER BY l.created_at DESC, l.lineage_id DESC LIMIT 1
  )) AS generationId,
  COALESCE(gen.provider_id, (
    SELECT g2.provider_id FROM asset_lineage l2
    JOIN generation_request g2 ON g2.request_id = l2.task_id
    WHERE l2.child_asset_id = a.asset_id
    ORDER BY l2.created_at DESC, l2.lineage_id DESC LIMIT 1
  )) AS providerId,
  (SELECT group_concat(parent.asset_id || ':' || parent.digest || ':' || link.relation,'|' ORDER BY link.lineage_id)
   FROM asset_lineage link JOIN asset parent ON parent.asset_id=link.parent_asset_id
   WHERE link.child_asset_id=a.asset_id) AS lineage
FROM asset a
LEFT JOIN final_export e ON e.export_id = (
  SELECT e2.export_id FROM final_export e2 WHERE e2.asset_id=a.asset_id AND e2.project_id=a.project_id
  ORDER BY e2.created_at DESC,e2.export_id DESC LIMIT 1
)
LEFT JOIN timeline_version tv ON tv.timeline_id=e.timeline_id AND tv.project_id=a.project_id
LEFT JOIN qa_result q ON q.project_id=a.project_id AND q.qa_id = CASE WHEN e.export_id IS NOT NULL THEN e.qa_id ELSE (
  SELECT q2.qa_id FROM qa_result q2
  WHERE q2.target_asset_id = a.asset_id
     OR (q2.target_asset_id IS NULL AND q2.project_id = a.project_id)
  ORDER BY (q2.target_asset_id IS NOT NULL) DESC,
    (q2.preset = 'HERMES_REVIEW_DRAFT') DESC, q2.created_at DESC, q2.qa_id DESC LIMIT 1
) END
${generationJoin}
WHERE (a.role IN ('AI_IMAGE', 'AI_SHOT') OR lower(a.kind) IN ('image', 'video'))
`;
}
const REVIEW_SELECT_SQL = reviewSelect(singleGeneration);
const PROJECT_REVIEW_SQL = reviewSelect(projectGeneration);

// ---------------------------------------------------------------- 字段解析

function parseObject(value: unknown): Record<string, unknown> | null {
  if (typeof value !== 'string' || !value) return null;
  try {
    const parsed: unknown = JSON.parse(value);
    return parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

function parseArray(value: unknown): readonly Record<string, unknown>[] {
  if (typeof value !== 'string' || !value) return [];
  try {
    const parsed: unknown = JSON.parse(value);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (item): item is Record<string, unknown> => item !== null && typeof item === 'object',
    );
  } catch {
    return [];
  }
}

function productIdOf(skuId: unknown, paramsJson: unknown): string | null {
  const direct = text(skuId);
  if (direct) return direct;
  const params = parseObject(paramsJson);
  if (!params) return null;
  for (const key of ['skuId', 'sku_id', 'productId', 'product_id']) {
    const candidate = params[key];
    if (typeof candidate === 'string' && candidate) return candidate;
    if (typeof candidate === 'number') return String(candidate);
  }
  return null;
}

function labelOf(role: string, kind: string): string {
  if (role === 'FINAL_DELIVERY') return '成片版本';
  if (role === 'review_draft') return '审阅稿';
  if (role === 'AI_IMAGE') return 'AI 生成图片';
  if (role === 'AI_SHOT') return 'AI 生成镜头';
  const lower = kind.toLowerCase();
  if (lower === 'image') return '图片资产';
  if (lower === 'video') return '视频资产';
  return role || kind || '资产';
}

function qualitySummaryOf(scoreJson: unknown, findingsJson: unknown, qaTargetAssetId: unknown): string | null {
  if (scoreJson === null && findingsJson === null) return null;
  const scope = qaTargetAssetId === null || qaTargetAssetId === undefined ? '项目级QA' : '资产QA';
  const parts: string[] = [];

  const score = parseObject(scoreJson);
  if (score) {
    for (const key of ['overall', 'score', 'total', 'overallScore']) {
      const candidate = score[key];
      if (typeof candidate === 'number' || (typeof candidate === 'string' && candidate)) {
        parts.push(`${scope} score=${candidate}`);
        break;
      }
    }
  }

  const findings = parseArray(findingsJson);
  if (findings.length > 0) {
    const counts = new Map<string, number>();
    for (const finding of findings) {
      const severity = text(finding['severity']) ?? 'UNKNOWN';
      counts.set(severity, (counts.get(severity) ?? 0) + 1);
    }
    parts.push([...counts.entries()].map(([severity, count]) => `${severity}:${count}`).join('/'));
    const firstFinding = findings.find((finding) => Boolean(text(finding['message'])));
    if (firstFinding) {
      const message = (text(firstFinding['message']) ?? '').slice(0, 80);
      const code = text(firstFinding['code']);
      parts.push(code ? `${code}:${message}` : message);
    }
  }

  return parts.length > 0 ? parts.join(' | ') : `${scope} 无可解析摘要`;
}

export function reviewDigest(value: unknown): string {
  const digest = String(value ?? '').replace(/^sha256-/, '').toLowerCase();
  return /^[a-f0-9]{64}$/.test(digest) ? digest : '';
}

// Resolve only existing regular files under the configured workspace assets directory.
// Reject Windows ADS, device aliases, rooted segments and reparse links before opening.
export function safeAssetPath(root: string, project: string, rel: string): string {
  const parts = [project, ...rel.split(/[\\/]/)];
  if (parts.some(s => !s || /[\x00-\x1f<>:"/\\|?*]|[. ]$/.test(s) ||
      /^(?:con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³])(?:\.|$)/i.test(s))) throw Error('素材路径无效');
  let current = path.resolve(root);
  if (fs.lstatSync(current).isSymbolicLink()) throw Error('素材根目录不能为链接');
  const canonical = fs.realpathSync.native(current);
  for (const [index, part] of parts.entries()) {
    current = path.join(current, part);
    const stat = fs.lstatSync(current);
    if (stat.isSymbolicLink() || (index + 1 === parts.length ? !stat.isFile() || stat.nlink !== 1 : !stat.isDirectory()))
      throw Error('素材不能为链接或特殊文件');
  }
  const target = fs.realpathSync.native(current);
  if (path.relative(canonical, target) !== parts.join(path.sep)) throw Error('素材越出项目目录');
  return target;
}

function stamp(stat: fs.BigIntStats): string {
  if (!stat.isFile() || stat.nlink !== 1n) throw Error('无效媒体文件');
  return [stat.dev,stat.ino,stat.size,stat.mtimeNs,stat.ctimeNs].join(':');
}

// Bounded asynchronous reads. Never hold a SQLite transaction while reading media.
export async function hashMedia(file: string) {
  const before = stamp(fs.lstatSync(file, {bigint:true}));
  const handle = await fs.promises.open(file, 'r');
  try {
    if (stamp(await handle.stat({bigint:true})) !== before) throw Error('媒体已替换');
    const h = createHash('sha256');
    const buffer = Buffer.allocUnsafe(256 * 1024);
    for (;;) {
      const {bytesRead} = await handle.read(buffer, 0, buffer.length, null);
      if (!bytesRead) break;
      h.update(buffer.subarray(0, bytesRead));
    }
    const unchanged = () => stamp(fs.lstatSync(file, {bigint:true})) === before;
    if (stamp(await handle.stat({bigint:true})) !== before || !unchanged()) throw Error('读取期间媒体已改变');
    return { digest:h.digest('hex'), unchanged };
  } finally { await handle.close(); }
}

// A proof belongs to one main-process call. It never crosses IPC or survives a restart.
export function reviewMedia(root: string, verified = new Map<string, () => boolean>()): NonNullable<ReviewDeps['checkMedia']> {
  return (project, file, bytes, digest, hash) => {
    try {
      const target = safeAssetPath(root, project, file);
      return !!digest && bytes > 0 && fs.statSync(target).size === bytes &&
        (!hash || verified.get(JSON.stringify([target,digest]))?.() === true);
    } catch { return false; }
  };
}

export async function verifyReviewMedia(deps: ReviewDeps, root: string, id: string): Promise<ReviewDeps> {
  const pending = new Map<string, {target:string; digest:string}>();
  const checked = new Map<string, () => boolean>();
  const probe = reviewMedia(root);
  const detail = getReviewDetail({...deps, checkMedia(project,file,bytes,digest) {
    if (!probe(project,file,bytes,digest,false)) return false;
    const target = safeAssetPath(root,project,file);
    pending.set(JSON.stringify([target,digest]),{target,digest});
    return true;
  }}, id, true);
  if (detail && !detail.identityBlocked) {
    for (const [key,{target,digest}] of pending) {
      const result = await hashMedia(target);
      if (result.digest !== digest) throw Error('媒体指纹已改变，请重新核对');
      checked.set(key,result.unchanged);
    }
  }
  return {...deps, checkMedia:reviewMedia(root,checked)};
}

function rejected(db: ReviewSqlDatabase, project: string, digest: string): boolean {
  // Reusing an asset ID must neither transfer a rejection to different bytes
  // nor erase the block on the original digest. Legacy negatives stay conservative.
  return !!db.prepare(`
    SELECT 1 FROM asset WHERE project_id=? AND lower(digest) IN (?,?)
      AND lower(role) IN ('reference_video','knowledge_video','teaching_video','competitor_video')
    UNION ALL
    SELECT 1 FROM human_decision d LEFT JOIN asset a
      ON a.project_id=d.project_id AND a.asset_id=d.subject
    WHERE d.project_id=? AND d.stage='asset_review' AND d.decision IN ('REJECT','REQUEST_REVISION')
      AND coalesce(CASE WHEN json_valid(d.rationale) THEN json_extract(d.rationale,'$.mediaDigest') END,
                   lower(a.digest)) IN (?,?) LIMIT 1
  `).get(project,digest,'sha256-'+digest,project,digest,'sha256-'+digest);
}

function draftIssues(row: Record<string, unknown>, deps: ReviewDeps, hash: boolean): string[] {
  const db = databaseOf(deps);
  const digest = reviewDigest(row.assetDigest);
  const project = String(row.projectId);
  const id = String(row.assetId);
  const isDraft = row.role === 'review_draft';
  const issues: string[] = [];
  if (digest && rejected(db,project,digest)) issues.push('该素材或同内容版本已退回或仅供参考');
  if (!isDraft && row.role !== 'FINAL_DELIVERY') {
    if (row.exportChannel === 'review_draft' || row.role === 'LOCAL_EDIT_SOURCE' ||
        (row.exportId && !String(row.role).startsWith('export:')) ||
        row.qaOwner === id && row.qaPreset === 'LOCAL_EDIT_REPLAY') issues.push('审阅稿角色无效或仅供剪辑');
    return issues;
  }
  const score = parseObject(row.scoreJson);
  const local = row.qaPreset === 'LOCAL_EDIT_REPLAY';
  if (row.kind !== 'video' || !row.exportChannel || isDraft !== (row.exportChannel === 'review_draft') ||
      row.relPath !== row.exportPath || row.exportDuration !== row.duration || row.exportWidth !== row.width ||
      row.exportHeight !== row.height || (isDraft && row.cleanExport !== 0)) issues.push('当前版本导出记录不符');
  if (!digest || digest !== reviewDigest(row.exportDigest)) issues.push('成片与导出指纹不符');
  const result = rowOf(parseObject(row.genParamsJson)?.result);
  // Older native jobs omit target_asset_id. Require an independent matching generation receipt.
  const receipt = row.qaOwner == null && result.assetId === id && result.exportId === row.exportId &&
    result.timelineId === row.timelineId && result.qaId === row.actualQa && reviewDigest(result.digest) === digest;
  if (!row.actualQa || row.exportQa !== row.actualQa || row.qaPassed !== 1 ||
      (rowOf(score?.technicalQuality).status != null && rowOf(score?.technicalQuality).status !== 'PASS') ||
      (row.qaOwner !== id && !receipt) || reviewDigest(score?.approvedDigest) !== digest ||
      score?.skuId !== row.skuId || (isDraft && !local && row.qaPreset !== 'HERMES_REVIEW_DRAFT') ||
      (score?.timelineId !== undefined && score.timelineId !== row.timelineId) ||
      (isDraft && db.prepare(`SELECT 1 FROM final_export WHERE qa_id=? AND channel='review_draft' AND export_id<>?`)
        .get(text(row.actualQa),text(row.exportId)))) issues.push('缺少本版通过的质检');
  if (!deps.checkMedia?.(project, String(row.relPath), Number(row.assetBytes), digest, hash)) issues.push('成片缺失或内容已变');
  const clips = parseArray(row.tracks);
  if (!clips.length || clips.length !== JSON.parse(String(row.tracks)).length ||
      row.timelineWidth !== row.width || row.timelineHeight !== row.height || Number(row.timelineDuration) <= 0 ||
      Math.abs(Number(row.timelineDuration)-Number(row.duration)) > 100 || !(Number(row.fps)>0) ||
      !clips.some(c => c.trackKind === 'video' || c.trackKind === 'image')) {
    issues.push('缺少有效时间线');
    return issues;
  }
  const sources = db.prepare(`
    SELECT l.parent_asset_id AS id,l.relation,a.project_id,a.sku_id,a.role,a.kind,a.rel_path,a.bytes,a.digest,a.duration_ms
    FROM asset_lineage l LEFT JOIN asset a ON a.asset_id=l.parent_asset_id WHERE l.child_asset_id=?
      AND l.relation IN ('SOURCE','DERIVED_FROM','VOICEOVER','AUDIO_SOURCE')`).all(id).map(rowOf);
  const byId = new Map(sources.map(s => [s.id,s]));
  const clipIds = new Set<string>();
  let cursor = 0;
  const bad = clips.filter(c => {
    const parent = byId.get(c.assetId);
    const start = Number(c.startMs), offset = Number(c.inMs), length = Number(c.durationMs);
    const duplicate = typeof c.clipId !== 'string' || !c.clipId || clipIds.has(c.clipId);
    clipIds.add(String(c.clipId));
    const gap = (local || isDraft) && start !== cursor;
    cursor = start + length;
    return !parent || duplicate || gap || !['video','image','audio'].includes(String(c.trackKind)) ||
      parent.kind !== c.trackKind || (c.trackKind !== 'audio' && !['SOURCE','DERIVED_FROM'].includes(String(parent.relation))) ||
      (local && (parent.role !== 'LOCAL_EDIT_SOURCE' || c.trackKind === 'audio')) ||
      ![c.inMs,c.startMs,c.durationMs].every(Number.isSafeInteger) || start < 0 || offset < 0 || length <= 0 ||
      cursor > Number(row.timelineDuration) || (parent.kind === 'image' && offset !== 0) ||
      (parent.kind === 'video' && !(Number(parent.duration_ms) >= offset + length));
  });
  if (bad.length || (isDraft && cursor !== row.timelineDuration)) issues.push('需核对来源的片段 ' + bad.length + '/' + clips.length);
  if (sources.some(s => {
    const sha = reviewDigest(s.digest);
    return s.project_id !== project || s.id === id || !sha || sha === digest ||
      (s.sku_id !== row.skuId && !(s.kind === 'audio' && s.sku_id == null && !local)) ||
      (['VOICEOVER','AUDIO_SOURCE'].includes(String(s.relation)) && s.kind !== 'audio') ||
      rejected(db,project,sha) || !deps.checkMedia?.(project,String(s.rel_path),Number(s.bytes),sha,hash);
  })) issues.push('来源素材已退回、缺失或内容不符');
  const localSources = sources.filter(s => s.role === 'LOCAL_EDIT_SOURCE');
  if (local) {
    const expected = Array.isArray(score?.sourceDigests) ? score.sourceDigests.map(reviewDigest) : [];
    if (!isDraft || !row.skuId || !db.prepare('SELECT 1 FROM product_truth WHERE project_id=? AND sku_id=?').get(project,text(row.skuId)) ||
        score?.fullDecode !== true || score.replay !== true || score.fps !== row.fps || score.timelineId !== row.timelineId ||
        score.tracksDigest !== createHash('sha256').update(String(row.tracks)).digest('hex') ||
        rowOf(score.technicalQuality).status !== 'PASS' || !expected.length || new Set(expected).size !== expected.length ||
        expected.length !== localSources.length || !localSources.some(s => s.kind === 'audio' && s.relation === 'AUDIO_SOURCE') ||
        expected.some(d => !d || !localSources.some(s => reviewDigest(s.digest) === d)) ||
        localSources.some(s => s.kind === 'audio' ? s.relation !== 'AUDIO_SOURCE' : !clips.some(c=>c.assetId === s.id))) {
      issues.push('剪辑素材或音轨与本版清单不符');
    }
  } else if (localSources.length || score?.replay === true) issues.push('本地剪辑需单独审阅');
  return issues;
}

function fingerprint(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

// Preserve the exact field order of existing approvalVersion receipts. Read the
// *current* export first, even if its QA/timeline is missing. Never fall back to V1.
function reviewVersion(row: Record<string, unknown>): string {
  if (row.role === 'review_draft' || row.role === 'FINAL_DELIVERY') {
    // Incomplete drafts can still receive a version-bound revision request.
    return fingerprint({
      ...(row.qaPassed !== 1 ? {passed:row.qaPassed} : {}),
      asset_id:row.assetId, sku_id:row.skuId, digest:row.assetDigest,
      export_id:row.exportId, qa_id:row.exportQa, score_json:row.scoreJson,
      timeline_id:row.timelineId, tracks_json:row.tracks, lineage:row.lineage,
    });
  }
  return fingerprint([row.projectId,row.assetId,row.role,row.skuId,row.assetDigest,row.exportId,
    row.qaOwner === row.assetId ? row.actualQa : null,row.timelineId,row.lineage]);
}

function currentDecision(db: ReviewSqlDatabase, row: Record<string, unknown>, version: string) {
  return rowOf(db.prepare(`SELECT decision, rationale FROM human_decision
    WHERE project_id=? AND subject=? AND stage='asset_review'
      AND CASE WHEN json_valid(rationale) THEN coalesce(json_extract(rationale,'$.reviewVersion'),
        CASE WHEN decision='APPROVE' THEN json_extract(rationale,'$.approvalVersion') END) END = ?
    ORDER BY rowid DESC LIMIT 1`).get(text(row.projectId),text(row.assetId),version));
}

// Recheck on both sides of the confirmation dialog, including the no-profile branch.
export function assertExportReview(deps:ReviewDeps, project:string, digest:string, qaId:string|null, draftId?:string) {
  const db = databaseOf(deps);
  const deny = () => { throw Error('COMMERCIAL_REVIEW_REQUIRED：请核对当前版本、素材和独立商业质检。'); };
  if (!reviewDigest(digest) || rejected(db,project,digest)) deny();
  // Match actual output bytes. A prior export of other bytes is neither a
  // second match for V2 nor permission to export V1 through the generic path.
  const matches = db.prepare(`SELECT a.asset_id,a.role,q.preset,e.digest FROM asset a
    LEFT JOIN final_export e ON e.asset_id=a.asset_id AND e.project_id=a.project_id
    LEFT JOIN qa_result q ON q.qa_id=e.qa_id AND q.project_id=a.project_id
    WHERE a.project_id=? AND (lower(a.digest) IN (?,?) OR lower(e.digest) IN (?,?)) AND
      (a.role IN ('review_draft','FINAL_DELIVERY','LOCAL_EDIT_SOURCE') OR e.channel='review_draft' OR q.preset='LOCAL_EDIT_REPLAY')`)
    .all(project,digest,'sha256-'+digest,digest,'sha256-'+digest).map(rowOf);
  if (!draftId) {
    if (matches.length || (qaId && db.prepare(`SELECT 1 FROM qa_result q WHERE q.qa_id=? AND
      (q.preset IN ('LOCAL_EDIT_REPLAY','HERMES_REVIEW_DRAFT') OR EXISTS
        (SELECT 1 FROM final_export e WHERE e.qa_id=q.qa_id AND e.channel='review_draft'))`).get(qaId))) deny();
    return;
  }
  if (matches.some(m => m.asset_id !== draftId || m.role !== 'review_draft' || !reviewDigest(m.digest))) deny();
  const exact = matches.filter(m => reviewDigest(m.digest) === digest);
  if (exact.length !== 1 || exact[0]?.preset !== 'HERMES_REVIEW_DRAFT') deny();
  const row = rowOf(db.prepare(REVIEW_SELECT_SQL+' AND a.asset_id=?').get(draftId));
  if (row.projectId !== project || !qaId || row.actualQa !== qaId || row.exportChannel !== 'review_draft' ||
      reviewDigest(row.exportDigest) !== digest) deny();
  const draft = toReviewItem(row,deps,true);
  const decision = currentDecision(db,row,reviewVersion(row));
  const rationale = parseObject(decision.rationale);
  if (!draft || draft.projectId !== project || draft.identityBlocked || draft.localReviewDigest ||
      draft.reviewStatus !== 'APPROVED' || !rationale?.approvalVersion ||
      rationale.approvalVersion !== draft.reviewVersion || rationale.localReview) deny();
}

function toReviewItem(value: unknown, deps: ReviewDeps, hash = false): ReviewItem {
  const row = rowOf(value);
  const assetId = text(row['assetId']) ?? '';
  const kind = text(row['kind']) ?? '';
  const role = text(row['role']) ?? '';
  const version = reviewVersion(row);
  const latest = text(currentDecision(databaseOf(deps),row,version).decision);
  const issues = draftIssues(row, deps, hash);
  const exactQa = row.qaTargetAssetId === assetId || (role === 'review_draft' && !issues.length);
  const score = exactQa ? parseObject(row['scoreJson']) : null;
  const identity = rowOf(score?.['productIdentity']);
  const creative = rowOf(score?.['creativeFidelity']);
  const productGate = rowOf(score?.['productFidelity']);
  const videoSource = role === 'AI_SHOT' ? parseObject(row['genParamsJson']) : null;
  const productStatus = productGate['status'] ?? videoSource?.['identityStatus'];
  const hasCreative = creative['gate'] === 'CREATIVE_FIDELITY';
  const hasProduct = productGate['gate'] === 'PRODUCT_FIDELITY' || !!videoSource;
  const local = kind === 'video' && role === 'review_draft' && row.qaPreset === 'LOCAL_EDIT_REPLAY' &&
    row.exportChannel === 'review_draft' && score?.fullDecode === true &&
    creative.status === 'NEEDS_HUMAN_REVIEW' && productStatus === 'NOT_EVALUATED' &&
    score?.skuId === row.skuId && !issues.length && !!deps.checkMedia;
  if (row.qaPreset === 'LOCAL_EDIT_REPLAY' && role === 'review_draft' && (!local || !hasCreative || !hasProduct)) issues.push('本地剪辑缺少独立复核证据');
  if (!local && kind === 'video' && ['review_draft','FINAL_DELIVERY'].includes(role)) {
    const motion = rowOf(creative.motionAudit);
    if (!hasCreative || creative.status !== 'PASS' || (motion.status !== undefined && motion.status !== 'PASS') ||
        [motion.confirmedCoveragePct,creative.confirmedCoveragePct].some(c => c !== undefined && c !== 100))
      issues.push('镜头动作待核对');
    if (!['IDENTITY_VERIFIED','PASS'].includes(String(productStatus ?? identity.status))) issues.push('商品一致性待核对');
  }
  const identityBlocked = issues.length > 0 || (role === 'review_draft' && row['qaPreset'] === 'HERMES_REVIEW_DRAFT' &&
    identity['status'] !== 'IDENTITY_VERIFIED' && productStatus !== 'IDENTITY_VERIFIED') ||
    (role === 'AI_SHOT' && !!videoSource && productStatus!=='IDENTITY_VERIFIED') ||
    (role === 'FINAL_DELIVERY' && (!exactQa || !hasProduct || !hasCreative)) ||
    (!local && hasCreative && creative['status'] !== 'PASS') ||
    (!local && hasProduct && !['PASS','IDENTITY_VERIFIED'].includes(String(productStatus)));
  const findings = exactQa ? parseArray(row['findingsJson']) : [];
  const issue = findings.find(finding => /FAIL|WARN/i.test(text(finding['severity']) ?? ''));
  return {
    reviewId: assetId,
    assetId,
    // assetType 取 asset.kind，缺失时回退 role；两者都来自真实列。
    assetType: kind || role,
    projectId: text(row['projectId']) ?? '',
    productId: productIdOf(row['skuId'], row['genParamsJson']),
    previewPath: text(row['relPath']),
    // 契约要求 previewUrl: string | null；本地资产无真实公网 URL，诚实留空。
    previewUrl: null,
    generationId: text(row['generationId']),
    reviewStatus: statusOfDecision(latest),
    createdAt: text(row['createdAt']) ?? '',
    qualitySummary: qualitySummaryOf(row['scoreJson'], row['findingsJson'], row['qaTargetAssetId']),
    // 契约要求 sourceType: string；无 provider 时为空字符串，不伪造来源。
    sourceType: text(row['providerId']) ?? '',
    label: labelOf(role, kind),
    identityBlocked,
    reviewVersion: version,
    ...(local ? {localReviewDigest: reviewDigest(row.assetDigest)} : {}),
    ...(hasCreative || hasProduct ? { fidelity: {
      creativeStatus:String(creative['status'] ?? 'NEEDS_REVIEW'),
      missingActions:Array.isArray(creative['missing'])?creative['missing'].map(String):[],
      technicalStatus:String(rowOf(score?.['technicalQuality'])['status'] ?? 'NEEDS_REVIEW'),
      humanStatus:latest ?? 'DRAFT',
      creativeProvenanceVerified: hasCreative && creative['provenanceAndSequenceVerified'] === true,
      productStatus: productStatus === 'IDENTITY_VERIFIED' || productStatus === 'PRODUCT_IDENTITY_FAIL' || productStatus === 'NEEDS_REVIEW'
        ? productStatus : null,
    } } : {}),
    qualityIssue: local ? '本地剪辑仅完成技术检查。人工采用仅保存审片意见，不批准商业导出。' :
      issues.length ? issues.join('，') + '。请先修复或退回修改。' :
      identityBlocked ? '剧情动作或商品一致性尚未通过，请核对源素材与实际镜头。' : text(issue?.['message']),
    costCny: typeof row['recordedCost'] === 'number' ? row['recordedCost'] : null,
    version: typeof row['timelineVersion'] === 'number' ? row['timelineVersion'] : null,
  };
}

// ---------------------------------------------------------------- 导出 API

/** 待审队列：实时 COUNT，不硬编码数量；可按 projectId / reviewStatus 过滤。 */
export function listReviews(
  deps: ReviewDeps,
  filter: { projectId?: string | undefined; status?: ReviewStatus | undefined; deliveryOnly?: boolean | undefined } = {},
): ReviewQueue {
  const db = databaseOf(deps);
  const params: SqlParam[] = [];
  let sql = REVIEW_SELECT_SQL;
  if (filter.projectId) {
    sql = PROJECT_REVIEW_SQL + ' AND a.project_id = ?';
    params.push(filter.projectId,filter.projectId);
  }
  if (filter.deliveryOnly) {
    sql += ` AND (a.role IN ('AI_IMAGE','AI_SHOT','review_draft','generated','editor_draft')
      OR e.export_id IS NOT NULL OR a.role LIKE 'export:%' OR gen.request_id IS NOT NULL)`;
  }
  sql += ' ORDER BY a.created_at DESC, a.asset_id DESC';
  const items = db.prepare(sql).all(...params).map(row => toReviewItem(row, deps));
  const result = filter.status ? items.filter((item) => item.reviewStatus === filter.status) : items;
  return { total: result.length, items: result, generatedAt: nowOf(deps) };
}

/** reviewId 即稳定 assetId；资产不存在时返回 null，不生成假数据。 */
export function getReviewDetail(deps: ReviewDeps, reviewId: string, hash = false): ReviewItem | null {
  const db = databaseOf(deps);
  const row = db.prepare(`${REVIEW_SELECT_SQL} AND a.asset_id = ? LIMIT 1`).get(reviewId);
  return row === undefined || row === null ? null : toReviewItem(row, deps, hash);
}

/**
 * 查询某资产的最新人工决策状态，供 Assistant 解释决策结果。
 * 返回 null 表示资产不存在（不伪造 PENDING）。
 */
export function deriveReviewStatus(deps: ReviewDeps, assetId: string): ReviewStatus | null {
  const db = databaseOf(deps);
  const row = db.prepare(REVIEW_SELECT_SQL+' AND a.asset_id=?').get(assetId);
  if (!row) return null;
  const item = rowOf(row);
  return statusOfDecision(text(currentDecision(db,item,reviewVersion(item)).decision));
}

/**
 * 写入人工决策到 human_decision（唯一 Authority）。
 * - 校验 reviewId 对应真实 asset（事务内二次校验）；
 * - 校验 decision 合法、actorId 非空（禁止无主体的自动批准）；
 * - rationale 记录 reason/correction/actorId/reviewId/sourceType='loop28'，可追溯。
 */
export function recordDecision(input: ReviewDecision, deps: ReviewDeps): RecordDecisionResult {
  const fail = (error: string): RecordDecisionResult => ({ ok: false, decisionId: '', error });

  const reviewId = typeof input?.reviewId === 'string' ? input.reviewId.trim() : '';
  if (!reviewId) return fail('reviewId 不能为空');
  const decision = typeof input?.decision === 'string' ? input.decision : '';
  if (!DECISIONS.includes(decision)) {
    return fail(`decision 非法：${decision || '(空)'}，仅允许 APPROVE/REJECT/REQUEST_REVISION`);
  }
  const actorId = typeof input?.actorId === 'string' ? input.actorId.trim() : '';
  if (!actorId) return fail('actorId 不能为空：人工决策必须由人类显式提交');

  let db: ReviewSqlDatabase;
  try {
    db = databaseOf(deps);
  } catch (err) {
    return fail(messageOf(err));
  }

  if (input.requestId !== undefined &&
      (typeof input.requestId !== 'string' || !input.requestId.trim() || input.requestId.length > 160)) {
    return fail('审核请求编号无效。');
  }
  // Older clients replay the entire payload. New clients keep a UUID for the
  // lifetime of one submitted intent, including a lost response and retry.
  const payloadHash = fingerprint([actorId,reviewId,input.assetId,input.reviewVersion,decision,
    input.reason,input.correction,input.atMs,input.reuseForSku === true,
    input.localReview && [input.localReview.digest,input.localReview.productChecked,input.localReview.motionChecked]]);
  const decisionId = 'dec_' + fingerprint(input.requestId === undefined
    ? ['legacy',payloadHash,input.createdAt] : ['request',input.requestId]);
  let inTransaction = false;
  try {
    // Separate WorksDB connections may receive the same retry simultaneously.
    // Bound the wait for the writer lock and preserve any configured timeout.
    const timeout = rowOf(db.prepare('PRAGMA busy_timeout').get()).timeout;
    if (timeout === 0) db.exec('PRAGMA busy_timeout=250');
    try {
      db.exec('BEGIN IMMEDIATE');
      inTransaction = true;
    } finally {
      if (timeout === 0) db.exec('PRAGMA busy_timeout=0');
    }

    const asset = rowOf(
      db.prepare(REVIEW_SELECT_SQL+' AND a.asset_id=?').get(reviewId),
    );
    const assetId = text(asset.assetId);
    const projectId = text(asset.projectId);
    if (!assetId || !projectId) {
      throw new Error(`reviewId 对应真实 asset 不存在：${reviewId}`);
    }
    if (text(input.assetId) !== assetId) {
      throw new Error('assetId 与 reviewId 不一致，拒绝写入');
    }
    const previous = db.prepare('SELECT project_id, rationale FROM human_decision WHERE decision_id=?').get(decisionId);
    if (previous) {
      const stored = rowOf(previous);
      if (stored.project_id !== projectId || parseObject(stored.rationale)?.payloadHash !== payloadHash)
        throw Error('同一审核请求编号对应不同内容，请重新核对。');
      db.exec('COMMIT');
      inTransaction = false;
      return input.requestId === undefined
        ? {ok:false, decisionId, state:'DUPLICATE', error:'此决定已记录，请刷新作品库。'}
        : {ok:true, decisionId, state:'DUPLICATE'};
    }
    const version = reviewVersion(asset);
    if (version !== input.reviewVersion) throw Error('审核版本已变化，请刷新后重新审阅。');
    let localReview: ReviewDecision['localReview'];
    if (decision === 'APPROVE') {
      const detail = toReviewItem(asset, deps, true);
      if (detail.identityBlocked) throw new Error(detail.qualityIssue || '请先核对作品与商品一致性。');
      if (detail.reviewStatus !== 'PENDING') throw new Error('该版本已有决定，请刷新作品库。');
      if (detail.localReviewDigest) {
        if (input.localReview?.digest !== detail.localReviewDigest || input.localReview.productChecked !== true ||
            input.localReview.motionChecked !== true || !input.reason?.trim()) throw new Error('请完整观看本版并分别核对商品和动作。');
        localReview = {digest: detail.localReviewDigest, productChecked: true, motionChecked: true};
      }
    }

    const rationale = JSON.stringify({
      reason: typeof input.reason === 'string' ? input.reason : '',
      correction: input.correction === null || input.correction === undefined
        ? null
        : String(input.correction),
      actorId,
      reviewId,
      sourceType: 'loop28',
      reviewEventPending: true,
      reviewVersion:version, mediaPath:asset.relPath, mediaDigest:reviewDigest(asset.assetDigest) || null,
      exportId:asset.exportId, timelineId:asset.timelineId, qaId:asset.actualQa,
      requestId:input.requestId ?? decisionId, payloadHash, atMs:input.atMs ?? null,
      ...(decision === 'APPROVE' ? {approvalVersion:version} : {}),
      ...(localReview ? {localReview} : {}),
    });

    db.prepare(
      `INSERT INTO human_decision
         (decision_id, project_id, stage, subject, decision, rationale, created_at, version_id)
       VALUES (?, ?, 'asset_review', ?, ?, ?, ?, ?)`,
    ).run(decisionId, projectId, assetId, decision, rationale, nowOf(deps), version);

    const written = rowOf(
      db.prepare('SELECT decision_id FROM human_decision WHERE decision_id = ?').get(decisionId),
    );
    if (!text(written['decision_id'])) {
      throw new Error('写入后校验失败：human_decision 记录不可见');
    }

    if (decision === 'REQUEST_REVISION') deps.recordRevision?.(projectId, assetId, decisionId);
    db.exec('COMMIT');
    inTransaction = false;
    return { ok: true, decisionId };
  } catch (err) {
    if (inTransaction) {
      try {
        db.exec('ROLLBACK');
      } catch {
        // 回滚失败不覆盖原始错误，交由上层按 error 判断。
      }
    }
    return fail(messageOf(err));
  }
}

// A pending marker is committed with the decision and its correction. Only the
// authorized project's published events are acknowledged. A crash after send
// can replay the same operationId, which the task consumer coalesces.
export function deliverReviewEvents(deps: ReviewDeps, projectId: string, send: (decisionId:string) => boolean): void {
  const db = databaseOf(deps);
  const pending = "stage='asset_review' AND project_id=? AND CASE WHEN json_valid(rationale) THEN json_extract(rationale,'$.reviewEventPending') END=1";
  const events = db.prepare("SELECT decision_id FROM human_decision WHERE " + pending + " ORDER BY rowid").all(projectId);
  if (!events.length) return;

  const claim = db.prepare("UPDATE human_decision SET rationale=json_remove(rationale,'$.reviewEventPending') WHERE decision_id=? AND " + pending);
  for (const event of events) {
    const id = text(rowOf(event).decision_id);
    if (!id) continue;
    // A separate transaction serializes dispatch across WorksDB connections.
    // Never publish under the transaction that wrote the decision.
    db.exec('BEGIN IMMEDIATE');
    try {
      if (rowOf(claim.run(id,projectId)).changes === 1 && !send(id)) {
        db.exec('ROLLBACK');
        return;
      }
      db.exec('COMMIT');
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }
}
