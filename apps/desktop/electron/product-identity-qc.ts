import fs from 'node:fs';
import path from 'node:path';
import { confirmedDogRamp, dogRampTruth } from './dog-ramp-truth.ts';
import type { ProductTruthRow } from '../../../packages/core/src/ipc/contract.ts';
import type { WorkerLike } from './analyzer.ts';
import type { DefectCase } from './product-intelligence.ts';

export interface ProductIdentity {
  readonly dogRampDetailedReview?: true;
  readonly brand: string;
  readonly model: string;
  readonly name: string;
  readonly version: string;
  readonly acceptedBrandText: readonly string[];
  readonly noPhysicalLogo?: true;
  readonly forbiddenBrandText: readonly string[];
  readonly logoLocations: string;
  readonly logoAssetIds: readonly string[];
  readonly referenceAssetIds: readonly string[];
}

export function identityAttributeList(attributes: ProductTruthRow['attributes'], key: string): string[] {
  try {
    const list: unknown = JSON.parse(attributes[key] ?? '[]');
    return Array.isArray(list) ? list.filter((item): item is string => typeof item === 'string' && !!item.trim()).map(item => item.trim()) : [];
  } catch {
    return [];
  }
}

export function productIdentity(truth: ProductTruthRow | null): ProductIdentity | null {
  if (!truth?.verified) return null;
  const a = truth.attributes;
  const brand = a.canonical_brand?.trim();
  const model = a.canonical_model?.trim();
  const name = a.canonical_product_name?.trim();
  const referenceAssetIds = identityAttributeList(a, 'visual_reference_asset_ids');
  const noPhysicalLogo = a.physical_logo_status === 'CONFIRMED_ABSENT';
  if (!brand || !name || (!model && !noPhysicalLogo) || (noPhysicalLogo && referenceAssetIds.length < 2)) return null;
  return {
    ...(confirmedDogRamp(truth.projectId, truth.skuId) ? {dogRampDetailedReview:true as const} : {}),
    brand, model: model ?? '', name, version: a.product_fact_version?.trim() || truth.updatedAt,
    ...(noPhysicalLogo ? {noPhysicalLogo:true as const} : {}),
    acceptedBrandText: [brand, ...identityAttributeList(a, 'brand_text_variants')],
    forbiddenBrandText: identityAttributeList(a, 'forbidden_brand_variants'),
    logoLocations: a.logo_position_evidence?.trim() || 'UNKNOWN',
    logoAssetIds: identityAttributeList(a, 'approved_logo_assets'),
    referenceAssetIds,
  };
}

function normalizeDigest(sha: string): string {
  return sha.replace(/^sha256-/i, '').toLowerCase();
}

/** Scope is resolved from Works before cases are loaded from Defect Memory. */
export function rejectedProductAsset(
  cases: readonly DefectCase[], skuId: string, assetId: string, digest: string,
): DefectCase | undefined {
  return cases.find((row) => {
    if (row.status !== 'CONFIRMED' || row.defectType !== 'PRODUCT_IDENTITY_DRIFT' || row.variantId !== skuId) return false;
    if (row.sourceAssetId === assetId && !!assetId) return true;
    try {
      const evidence = JSON.parse(row.evidence) as { assetSha256?: unknown };
      return typeof evidence.assetSha256 === 'string' && /^[0-9a-f]{64}$/i.test(normalizeDigest(evidence.assetSha256)) &&
        normalizeDigest(evidence.assetSha256) === normalizeDigest(digest);
    } catch {
      return false;
    }
  });
}

export type IdentityStatus = 'IDENTITY_VERIFIED' | 'PRODUCT_IDENTITY_FAIL' | 'NEEDS_REVIEW';
/** Generated media is usable only after a positive product identity result. */
export function assertQualifiedGeneratedMedia(status: IdentityStatus, assetId: string): void {
  if (status !== 'IDENTITY_VERIFIED') throw new Error(`商品一致性未通过：源镜头 ${assetId}（${status}）`);
}
type Box = readonly [number, number, number, number];
export interface IdentityFrame {
  readonly timeMs: number;
  readonly path: string;
  readonly logoArea: string;
  readonly logoBox: Box | null;
  readonly visibleLogo: string;
  readonly structure: 'MATCH' | 'MISMATCH' | 'UNKNOWN';
  readonly overlayText: string;
  readonly ocr: readonly string[];
  readonly regionOcr: readonly string[];
  readonly vlm: string | null;
  readonly rampChecks?: Readonly<Record<string, 'MATCH' | 'MISMATCH' | 'UNKNOWN'>>;
  /** 无 Logo 结论的证据来源，供复核追溯：模型直接判定 / 整帧无任何文字 / 未能判定。 */
  readonly logoBasis?: string;
}

const detailedRampChecks = ['four_panels', 'raised_rails', 'end_fabric', 'middle_no_fabric', 'rigid_shape'] as const;

function recognized(text: string, terms: readonly string[]): boolean {
  const tokens = text.toUpperCase().match(/[\p{L}\d]+/gu) ?? [];
  return terms.some(term => {
    const parts = term.toUpperCase().match(/[\p{L}\d]+/gu) ?? [];
    return parts.length > 0 && tokens.some((_, i) => parts.every((part, j) => part === tokens[i + j]));
  });
}

export function assessIdentity(identity: ProductIdentity | null, frames: readonly IdentityFrame[], expectedFrames: number,
  confirmedDefectId: string | null, captions: readonly string[], narration: string | null) {
  const confirmed = !!confirmedDefectId;
  const conflicts = identity ? frames.filter(f =>
    recognized(f.visibleLogo, identity.forbiddenBrandText) &&
    recognized(f.regionOcr.join(' '), identity.forbiddenBrandText),
  ) : [];
  const structureMismatch = frames.filter(f => f.structure === 'MISMATCH').length;
  const correctFrames = identity ? frames.filter(f => f.structure === 'MATCH' && (identity.noPhysicalLogo
    ? f.visibleLogo.trim().toUpperCase() === 'ABSENT' && f.logoBox === null && f.regionOcr.length === 0
    : recognized(f.visibleLogo, identity.acceptedBrandText) && recognized(f.regionOcr.join(' '), identity.acceptedBrandText))) : [];
  const correct = new Set(correctFrames.map(f=>f.timeMs)).size;
  const unexpectedLogo = identity?.noPhysicalLogo ? frames.filter(f=>f.logoBox !== null &&
    !['','UNKNOWN','ABSENT'].includes(f.visibleLogo.trim().toUpperCase()) && recognized(f.regionOcr.join(' '),[f.visibleLogo])) : [];
  const uncertainty = !!identity && frames.some(f => recognized(f.visibleLogo, identity.forbiddenBrandText) ||
    recognized(f.regionOcr.join(' '), identity.forbiddenBrandText) ||
    recognized(f.ocr.join(' '), identity.forbiddenBrandText) || f.structure === 'MISMATCH' ||
    (identity.noPhysicalLogo && f.visibleLogo.trim().toUpperCase() !== 'ABSENT'));
  const overlayConflicts = identity ? frames.filter(f => recognized(f.overlayText, identity.forbiddenBrandText) &&
    recognized(f.ocr.join(' '), identity.forbiddenBrandText)) : [];
  const textConflict = !!identity && (captions.some(text => recognized(text, identity.forbiddenBrandText)) ||
    new Set(overlayConflicts.map(f => f.timeMs)).size >= 2);
  const narrationConflict = !!identity && recognized(narration ?? '', identity.forbiddenBrandText);
  // Require explicit per-feature observations, not an overall shape classification.
  const detailedMatches = identity?.dogRampDetailedReview ? correctFrames.filter(frame =>
    detailedRampChecks.every(key => frame.rampChecks?.[key] === 'MATCH')) : correctFrames;
  const detailedMismatch = identity?.dogRampDetailedReview && frames.some(frame =>
    detailedRampChecks.some(key => frame.rampChecks?.[key] === 'MISMATCH'));
  const verified = !!identity && !detailedMismatch && (!identity.dogRampDetailedReview || new Set(detailedMatches.map(f=>f.timeMs)).size >= 2) && !uncertainty && !narrationConflict && !overlayConflicts.length && frames.length === expectedFrames &&
    expectedFrames >= 2 && correct >= 2;
  const status: IdentityStatus = confirmed || new Set(conflicts.map(f => f.timeMs)).size >= 2 ||
    new Set(unexpectedLogo.map(f => f.timeMs)).size >= 2 || textConflict
    ? 'PRODUCT_IDENTITY_FAIL' : verified ? 'IDENTITY_VERIFIED' : 'NEEDS_REVIEW';
  return {
    status, confirmedDefectId, expectedFrames, corroboratedFrames: correct,
    conflicts: conflicts.map(f => f.timeMs), structureMismatch, textConflict, narrationConflict,
    captions, narration: narration ?? 'UNKNOWN',
    overlay: frames.flatMap(f => f.overlayText === 'UNKNOWN' ? [] : [{ timeMs: f.timeMs, text: f.overlayText }]),
  };
}

function visionFields(text: string): Record<string, unknown> {
  // 视觉模型常在答案前后附带额外片段（第二个 JSON、模板标记），
  // 取「第一个完整且可解析的对象」而不是「首 { 到末 }」，否则会解析失败退化成 UNKNOWN。
  const decoder = new JSONDecoderLike();
  for (let start = text.indexOf('{'); start >= 0; start = text.indexOf('{', start + 1)) {
    const parsed = decoder.decode(text, start);
    if (parsed) return parsed;
  }
  return {};
}

const detailedRampCheckKeys = ['four_panels', 'raised_rails', 'end_fabric', 'middle_no_fabric', 'rigid_shape'] as const;
const triState = ['MATCH', 'MISMATCH', 'UNKNOWN'] as const;

/** 结构判定的语法约束：只允许三态枚举，杜绝模型自造键名或布尔值。 */
const structureSchema = {
  type: 'object', additionalProperties: false, required: ['structure', 'ramp_checks'],
  properties: {
    structure: { enum: [...triState] },
    ramp_checks: {
      type: 'object', additionalProperties: false, required: [...detailedRampCheckKeys],
      properties: Object.fromEntries(detailedRampCheckKeys.map(key => [key, { enum: [...triState] }])),
    },
  },
};

/** Logo 判定的语法约束：visible_logo 保留自由文本，才能与禁用品牌词比对。 */
const logoSchema = {
  type: 'object', additionalProperties: false, required: ['visible_logo', 'logo_area', 'logo_box', 'overlay_text'],
  properties: {
    visible_logo: { type: 'string' },
    logo_area: { type: ['string', 'null'] },
    logo_box: { type: ['array', 'null'], items: { type: 'number' }, minItems: 4, maxItems: 4 },
    overlay_text: { type: ['string', 'null'] },
  },
};

/** 「无 Logo」的各种自然表达归一成 ABSENT，其余保持原样，禁用品牌词比对不受影响。 */
function normalizeLogoText(value: string): string {
  const text = value.trim();
  const upper = text.toUpperCase();
  if (!text) return 'UNKNOWN';
  if (['ABSENT', 'NONE', 'NO LOGO', 'NO BRAND', 'NO TEXT', 'N/A', 'NULL'].includes(upper)) return 'ABSENT';
  if (['UNKNOWN', 'UNREADABLE', 'UNCLEAR'].includes(upper)) return 'UNKNOWN';
  return text;
}

class JSONDecoderLike {
  decode(text: string, start: number): Record<string, unknown> | null {
    let depth = 0;
    let inString = false;
    let escaped = false;
    for (let i = start; i < text.length; i += 1) {
      const ch = text[i];
      if (inString) {
        if (escaped) escaped = false;
        else if (ch === '\\') escaped = true;
        else if (ch === '"') inString = false;
        continue;
      }
      if (ch === '"') { inString = true; continue; }
      if (ch === '{') depth += 1;
      else if (ch === '}') {
        depth -= 1;
        if (depth === 0) {
          try {
            const parsed: unknown = JSON.parse(text.slice(start, i + 1));
            return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed as Record<string, unknown> : null;
          } catch {
            return null;
          }
        }
      }
    }
    return null;
  }
}

function logoBox(value: unknown): Box | null {
  if (!Array.isArray(value) || value.length !== 4 || !value.every(x => Number.isFinite(x) && x >= 0 && x <= 1)) return null;
  const [x1, y1, x2, y2] = value as [number, number, number, number];
  return x2 > x1 && y2 > y1 && (x2 - x1) * (y2 - y1) <= 0.4 ? [x1, y1, x2, y2] : null;
}

export async function inspectProductMedia(input: {
  path: string; workDir: string; timesMs: readonly number[]; still?: boolean;
  identity: ProductIdentity | null; referencePaths: readonly string[]; worker: WorkerLike;
  stage: 'SOURCE_SHOT' | 'FINAL_VIDEO'; captions?: readonly string[]; checkNarration?: boolean;
  confirmedDefectId?: string;
}) {
  const request = async <T>(action: string, payload: Record<string, unknown>): Promise<T | null> => {
    try {
      const response = await input.worker.request(action, payload, 240_000);
      return response.status === 'OK' ? response.result as T : null;
    } catch {
      return null;
    }
  };
  const frames: IdentityFrame[] = [];
  fs.mkdirSync(input.workDir, { recursive: true });
  const sampled = input.still ? { frames: [{ timeMs: 0, path: input.path }] } :
    await request<{ frames: { timeMs: number; path: string | null }[] }>('extract_frames', {
      path: input.path, outDir: input.workDir, timesMs: [...input.timesMs],
    });
  const refPaths = input.referencePaths.filter(p => fs.existsSync(p)).slice(0, 2);
  const ocr = async (image: string, region?: Box) => (await request<{ texts?: string[] }>('ocr', {
    image, ...(region ? { region } : {}),
  }))?.texts ?? [];
  for (const sample of sampled?.frames ?? []) {
    if (!sample.path) continue;
    const allText = await ocr(sample.path);
    // 结构判定与 Logo 判定拆成两次视觉调用：单次调用同时要求 6 个字段时，
    // 视觉模型会把「无 Logo 判 ABSENT」的约束串到结构字段上，导致整帧全 MISMATCH 或全 UNKNOWN，
    // 两个问题各自单独问时判定稳定。两次调用都用同一张对照图，互不推断。
    const structureResponse = input.identity && refPaths.length > 0 ? await request<{ response?: string }>('vlm', {
      image: sample.path, referenceImages: refPaths,
      question: [
        'Panel A is the candidate video frame; all other panels are real product reference photos.',
        ...(input.identity.dogRampDetailedReview ? dogRampTruth.constraints : []),
        ...(input.identity.dogRampDetailedReview ? ['Include ramp_checks object with four_panels, raised_rails, end_fabric, middle_no_fabric and rigid_shape. For each use MATCH only if the candidate visibly proves it, MISMATCH if visibly wrong, otherwise UNKNOWN. Do not infer obscured fabric, hinges or panels.'] : []),
        'Compare only visible product parts and proportions. Judge panel A only.',
        'Return JSON only with structure (MATCH, MISMATCH or UNKNOWN) and ramp_checks.',
      ].join(' '),
      jsonSchema: structureSchema,
    }) : null;
    const logoResponse = input.identity && refPaths.length > 0 ? await request<{ response?: string }>('vlm', {
      image: sample.path, referenceImages: refPaths,
      question: [
        'Panel A is the candidate video frame; all other panels are real product reference photos.',
        'Scan the product side rails, panel surfaces and end panel for brand text printed on the physical product.',
        'Text that appears as a caption, subtitle or graphic laid over the video frame is NOT printed on the product and must not decide visible_logo; report it in overlay_text instead.',
        ...(input.identity.noPhysicalLogo ? ['Use ABSENT only when the physical product is clearly visible and you can verify it bears no logo. Use UNKNOWN if it is obscured or unreadable.'] : []),
        `Places to examine: ${input.identity.logoLocations}. Unknown or unreadable means UNKNOWN.`,
        'Transcribe letters on the physical product in A exactly, without correcting them from the reference or reading subtitles.',
        'Return JSON only with visible_logo, logo_area, logo_box [x1,y1,x2,y2] normalized relative to the image inside panel A, and overlay_text of candidate (caption text drawn over the frame, not on the product). Use null for an unlocatable logo box.',
      ].join(' '),
      jsonSchema: logoSchema,
    }) : null;
    const raw = [structureResponse?.response, logoResponse?.response].filter(Boolean).join('\n');
    const fields = { ...visionFields(logoResponse?.response ?? ''), ...visionFields(structureResponse?.response ?? '') };
    const rawChecks = fields.ramp_checks && typeof fields.ramp_checks === 'object' ? fields.ramp_checks as Record<string,unknown> : {};
    const rampChecks = Object.fromEntries(detailedRampChecks.map(key => [key,
      rawChecks[key] === 'MATCH' || rawChecks[key] === 'MISMATCH' ? rawChecks[key] : 'UNKNOWN'])) as NonNullable<IdentityFrame['rampChecks']>;
    const box = logoBox(fields.logo_box);
    const stringField = (key: string) => typeof fields[key] === 'string' && fields[key].trim() ? fields[key].trim() : 'UNKNOWN';
    // 逐项证据存在时，structure 由五项子检查确定性归并，不再采信模型的整体印象：
    // 同一帧曾出现「五项全 MATCH 但 structure=MISMATCH」的自相矛盾，整体印象是噪声源。
    const structural = input.identity?.dogRampDetailedReview
      ? (detailedRampChecks.every(key => rampChecks[key] === 'MATCH') ? 'MATCH'
        : detailedRampChecks.some(key => rampChecks[key] === 'MISMATCH') ? 'MISMATCH' : 'UNKNOWN')
      : (fields.structure === 'MATCH' || fields.structure === 'MISMATCH' ? fields.structure : 'UNKNOWN');
    // 无 Logo 的判定依据要可追溯：
    // 特写镜头只拍到产品局部，「证明整件产品都没有 Logo」在证据上不可完成，
    // 视觉模型只能给 UNKNOWN；此时改用正向证据——整帧 OCR 未读到任何文字、
    // 无 Logo 框、五项结构检查全 MATCH，则记 NO_TEXT_IN_FRAME 并按 ABSENT 采信。
    // 模型报 TEXT_PRESENT 或 OCR 读到任何文字时一律不采信，禁用品牌词比对不受影响。
    const modelLogo = normalizeLogoText(stringField('visible_logo'));
    const frameHasText = allText.some(text => text.trim().length > 0);
    const logoBasis = modelLogo === 'ABSENT' ? 'MODEL_ABSENT'
      : modelLogo === 'UNKNOWN' && !frameHasText && box === null && structural === 'MATCH' ? 'NO_TEXT_IN_FRAME'
        : modelLogo;
    frames.push({
      timeMs: sample.timeMs, path: sample.path, logoBox: box, logoArea: stringField('logo_area'),
      visibleLogo: logoBasis === 'NO_TEXT_IN_FRAME' ? 'ABSENT' : modelLogo,
      structure: structural,
      logoBasis,
      overlayText: stringField('overlay_text'), ocr: allText, regionOcr: box ? await ocr(sample.path, box) : [], vlm: raw || null,
      ...(input.identity?.dogRampDetailedReview ? {rampChecks} : {}),
    });
  }
  let narration: string | null = null;
  if (input.checkNarration && !input.still) {
    const wav = path.join(input.workDir, 'voice.wav');
    if (await request('extract_audio', { path: input.path, outPath: wav })) {
      const speech = await request<{ segments?: { text: string; noSpeechProb: number }[] }>('asr_segments', { audio: wav, lang: 'en' });
      narration = speech?.segments?.filter(s => s.noSpeechProb < 0.6).map(s => s.text.trim()).filter(Boolean).join(' ') || null;
    }
  }
  const assessment = assessIdentity(input.identity, frames, input.still ? 1 : input.timesMs.length,
    input.confirmedDefectId ?? null, input.captions ?? [], narration);
  const last = input.stage === 'FINAL_VIDEO' ? frames.at(-1) : undefined;
  return { ...assessment, stage: input.stage, identity: input.identity, referencePaths: refPaths, frames,
    finalBrandCard: last ? { status: 'NEEDS_REVIEW', timeMs: last.timeMs, overlayText: last.overlayText, ocr: last.ocr } : null };
}
