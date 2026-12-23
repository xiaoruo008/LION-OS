import type { AnalysisRow, AssetRow, ProductTruthRow, SubtitleCue, TimelineDoc } from '../../../packages/core/src/ipc/contract.ts';
import { identityAttributeList, productIdentity } from './product-identity-qc.ts';

export class VideoPlanConstraint extends Error {
  readonly code: string;
  readonly facts: Readonly<Record<string, number>>;

  constructor(code: string, message: string, facts: Readonly<Record<string, number>> = {}) {
    super(message);
    this.code = code;
    this.facts = facts;
  }
}

/** Read the plan authored by Hermes and resolve its indexes against the original dispatch inputs. */
export function compileVideoPlan(
  result: string,
  assets: readonly AssetRow[],
  analysis: AnalysisRow,
  truth: ProductTruthRow,
  taskId: string,
  options: { narrationMs?: number; rejectRepeated?: boolean } = {},
): {
  doc: Omit<TimelineDoc, 'timelineId' | 'versionNo' | 'createdAt'>;
  cues: SubtitleCue[];
  plannedShots: readonly { caption: string; shotIndex: number; asset: AssetRow }[];
  commercialIssues: readonly string[];
} {
  const text = result.trim();
  const fenced = /^\x60\x60\x60(?:json)?\s*([\s\S]+?)\s*\x60\x60\x60$/i.exec(text);
  let plan: { clips?: unknown; audience?: string; hook?: string; story?: string; cta?: string; audioPlan?: string; missingAssets?: unknown } | null;
  try {
    plan = JSON.parse(fenced?.[1] ?? text) as { clips?: unknown } | null;
  } catch {
    throw new VideoPlanConstraint('INVALID_JSON', 'Hermes 创意方案不是完整的 JSON 对象');
  }
  if (!Array.isArray(plan?.clips) || plan.clips.length < 2 || plan.clips.length > 12) {
    throw new VideoPlanConstraint('CLIP_COUNT', '创意方案需要包含 2–12 个已选素材镜头', { min:2, max:12 });
  }
  const approvedCaptions = new Set([truth.name, ...truth.coreSellingPoints]);
  const identity = productIdentity(truth);
  if (identity) approvedCaptions.add(identity.name);
  const cues: SubtitleCue[] = [];
  let elapsed = 0;
  const plannedShots: Array<{ caption: string; shotIndex: number; asset: AssetRow }> = [];
  const commercialIssues: string[] = [];
  const used: { digest: string; start: number; end: number }[] = [];
  const dynamicClaims = identityAttributeList(truth.attributes, 'claims_requiring_visual_evidence');
  const evidenceByAsset = (asset: AssetRow) => identityAttributeList(truth.attributes, `visual_proof:${asset.assetId}`);
  for (const key of ['audience', 'hook', 'story', 'cta', 'audioPlan'] as const) {
    if (typeof plan[key] !== 'string' || !plan[key].trim()) commercialIssues.push(`BLUEPRINT_MISSING_${key.toUpperCase()}`);
  }
  if (Array.isArray(plan.missingAssets) && plan.missingAssets.some(x => typeof x === 'string' && x.trim())) {
    commercialIssues.push('DECLARED_ASSET_GAPS');
  }
  const clips = plan.clips.map((item: {
    asset?: number; referenceShot?: number; seconds?: number; inSeconds?: number; caption?: string; purpose?: string; repeatReason?: string;
  }, index) => {
    if (!item || !Number.isInteger(item.asset) || !Number.isInteger(item.referenceShot)) {
      throw new VideoPlanConstraint('SOURCE_REQUIRED', `镜头 ${index + 1} 缺少素材和参考镜头编号`, { clip: index + 1 });
    }
    const asset = assets[Number(item.asset) - 1];
    const shotIndex = Number(item.referenceShot) - 1;
    if (!asset || !analysis.shots[shotIndex]) throw new VideoPlanConstraint('SOURCE_OUT_OF_SCOPE', `镜头 ${index + 1} 引用了任务范围外的素材或参考`, { clip:index + 1 });
    if (typeof item.seconds !== 'number' || !Number.isFinite(item.seconds) || item.seconds < 1 || item.seconds > 10) {
      throw new VideoPlanConstraint('CLIP_DURATION', `镜头 ${index + 1} 时长须在 1–10 秒内`, { clip:index + 1, minMs:1000, maxMs:10000 });
    }
    const durationMs = Math.round(item.seconds * 1000);
    const offset = item.inSeconds ?? 0;
    if (typeof offset !== 'number' || !Number.isFinite(offset) || offset < 0 || (asset.kind === 'image' && offset !== 0)) {
      throw new VideoPlanConstraint('CLIP_IN_POINT', `镜头 ${index + 1} 的源素材起点无效`, { clip:index + 1 });
    }
    const inMs = Math.round(offset * 1000);
    if (asset.kind === 'video' && (!asset.durationMs || inMs + durationMs > asset.durationMs)) {
      throw new VideoPlanConstraint('CLIP_OUT_OF_BOUNDS', `镜头 ${index + 1} 超出源视频时长`,
        { clip:index + 1, asset:Number(item.asset), inMs, durationMs, availableMs:asset.durationMs ?? 0, maxDurationFromInMs:Math.max(0,(asset.durationMs ?? 0)-inMs) });
    }
    const caption = typeof item.caption === 'string' ? item.caption.trim() : '';
    if (caption && !approvedCaptions.has(caption)) throw new Error(`镜头 ${index + 1} 含未批准的商品文案`);
    if (caption && truth.forbiddenClaims.some((claim) => claim.trim() && caption.toLowerCase().includes(claim.trim().toLowerCase()))) {
      throw new Error(`镜头 ${index + 1} 触发商品禁用文案`);
    }
    if (identity?.forbiddenBrandText.some(brand => caption.toUpperCase().match(/[\p{L}\d]+/gu)?.includes(brand.toUpperCase()))) {
      throw new Error(`PRODUCT_IDENTITY_FAIL：镜头 ${index + 1} 的文案含错误品牌`);
    }
    const digest = asset.digest.replace(/^sha256-/, '').toLowerCase() || asset.assetId;
    const repeated = used.some(previous => previous.digest === digest &&
      (asset.kind === 'image' || (previous.start < inMs + durationMs && inMs < previous.end)));
    if (typeof item.purpose !== 'string' || !item.purpose.trim()) commercialIssues.push(`SHOT_${index + 1}_PURPOSE_MISSING`);
    if (repeated) {
      if (options.rejectRepeated) throw new VideoPlanConstraint('REPEATED_FOOTAGE', `镜头 ${index + 1} 重复使用同一素材区间`, { clip:index + 1, asset:Number(item.asset) });
      // A model explanation is retained for review. It does not approve repeated footage by itself.
      commercialIssues.push(typeof item.repeatReason === 'string' && item.repeatReason.trim()
        ? `SHOT_${index + 1}_REPEAT_REQUIRES_REVIEW` : `SHOT_${index + 1}_UNEXPLAINED_REPEAT`);
    }
    used.push({ digest, start: inMs, end: inMs + durationMs });
    for (const claim of dynamicClaims) {
      if (caption.toLowerCase().includes(claim.toLowerCase()) &&
        !evidenceByAsset(asset).some(item => item.toLowerCase() === claim.toLowerCase())) {
        commercialIssues.push(`SHOT_${index + 1}_MISSING_VISUAL_PROOF:${claim}`);
      }
    }
    const startMs = elapsed;
    elapsed += durationMs;
    if (caption) cues.push({ index: cues.length + 1, startMs, endMs: elapsed, text: caption });
    plannedShots.push({ caption, shotIndex, asset });
    return {
      clipId: `${taskId}-${index + 1}`,
      assetId: asset.assetId,
      trackKind: asset.kind === 'image' ? 'image' as const : 'video' as const,
      startMs, durationMs, inMs,
    };
  });
  if (elapsed > 60000) throw new VideoPlanConstraint('TIMELINE_TOO_LONG', '创意方案超过 60 秒', { timelineMs:elapsed, maxMs:60000 });
  if (options.narrationMs && elapsed < options.narrationMs) throw new VideoPlanConstraint('TIMELINE_SHORTER_THAN_NARRATION',
    '视频方案短于已选配音，请延长合格镜头或增加不同素材。', { timelineMs:elapsed, narrationMs:options.narrationMs, missingMs:options.narrationMs-elapsed });
  if (new Set(used.map(clip => clip.digest)).size < 2) commercialIssues.push('SINGLE_SOURCE_COVERAGE');
  return { doc: { projectId: truth.projectId, width: 1080, height: 1920, fps: 30, durationMs: elapsed, clips },
    cues, plannedShots, commercialIssues };
}
