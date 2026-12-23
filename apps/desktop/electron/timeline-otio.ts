/**
 * Timeline ↔ OpenTimelineIO 交换层 + 剪辑经验模板。
 *
 * 关键事实（2026-11 核实，见 reports/LOOP22/LOOP22_CAPABILITY_RADAR.md）：
 * - OTIO 最新版 0.18.1（2025-11-09），Apache-2.0，pre-1.0。
 * - OTIO **没有剪映（CapCut/JianyingPro）适配器**。官方适配器覆盖 FCP7 XML / AAF / EDL / ALE，
 *   剪辑软件侧确认可用的是 DaVinci Resolve、Avid、Nuke Studio 等。
 * - 因此本模块把 OTIO 定位为「LION 自有 Timeline 的对外交换格式」，
 *   而不是「剪映互操作方案」。剪映互操作如实列为不可用，见 desktop-apps.ts。
 *
 * 硬规则：LION 自己拥有 Timeline Authority。剪映/Resolve 只是执行与编辑 Adapter。
 */

import crypto from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { TimelineClip } from '../../../packages/core/src/works/types.ts';

const OTIO_VERSION = '0.18.1';

export interface RationalTime {
  readonly OTIO_SCHEMA: 'RationalTime.1';
  readonly rate: number;
  readonly value: number;
}

export interface TimeRange {
  readonly OTIO_SCHEMA: 'TimeRange.1';
  readonly start_time: RationalTime;
  readonly duration: RationalTime;
}

export interface OtioExternalReference {
  readonly OTIO_SCHEMA: 'ExternalReference.1';
  readonly target_url: string;
  readonly available_range: TimeRange | null;
  readonly metadata: Record<string, unknown>;
  readonly name: string;
}

export interface OtioClip {
  readonly OTIO_SCHEMA: 'Clip.1';
  readonly name: string;
  readonly metadata: Record<string, unknown>;
  readonly source_range: TimeRange;
  readonly media_reference: OtioExternalReference;
  readonly effects: readonly unknown[];
  readonly markers: readonly unknown[];
  readonly enabled: boolean;
}

export interface OtioGap {
  readonly OTIO_SCHEMA: 'Gap.1';
  readonly name: string;
  readonly metadata: Record<string, unknown>;
  readonly source_range: TimeRange;
  readonly effects: readonly unknown[];
  readonly markers: readonly unknown[];
  readonly enabled: boolean;
}

export interface OtioTrack {
  readonly OTIO_SCHEMA: 'Track.1';
  readonly name: string;
  readonly kind: 'Video' | 'Audio';
  readonly metadata: Record<string, unknown>;
  readonly source_range: null;
  readonly children: readonly (OtioClip | OtioGap)[];
  readonly effects: readonly unknown[];
  readonly markers: readonly unknown[];
  readonly enabled: boolean;
}

export interface OtioStack {
  readonly OTIO_SCHEMA: 'Stack.1';
  readonly name: string;
  readonly metadata: Record<string, unknown>;
  readonly source_range: null;
  readonly children: readonly OtioTrack[];
  readonly effects: readonly unknown[];
  readonly markers: readonly unknown[];
}

export interface OtioTimeline {
  readonly OTIO_SCHEMA: 'Timeline.1';
  readonly name: string;
  readonly metadata: Record<string, unknown>;
  readonly global_start_time: null;
  readonly tracks: OtioStack;
}

export interface TimelineDocLike {
  readonly timelineId: string;
  readonly projectId: string;
  readonly versionNo: number;
  readonly width: number;
  readonly height: number;
  readonly fps: number;
  readonly durationMs: number;
  readonly clips: readonly TimelineClip[];
  readonly createdAt: string;
}

/**
 * OTIO RationalTime 的 value 单位是「该 rate 下的 tick」，不是秒。
 * rate=fps 时 value = 秒 × fps。写错这里会让往返后的时长除以 fps 倍（实测踩到过：
 * 3750ms 回读成 125ms）。因此这里只接受秒，内部统一乘 rate。
 */
function rt(rate: number, valueInTicks: number): RationalTime {
  return { OTIO_SCHEMA: 'RationalTime.1', rate, value: Math.round(valueInTicks * 1000) / 1000 };
}

function range(rate: number, startSec: number, durSec: number): TimeRange {
  return {
    OTIO_SCHEMA: 'TimeRange.1',
    start_time: rt(rate, startSec * rate),
    duration: rt(rate, durSec * rate),
  };
}

const TRACK_KIND: Record<string, 'Video' | 'Audio'> = {
  video: 'Video',
  image: 'Video',
  audio: 'Audio',
  text: 'Video',
};

export interface OtioExportOptions {
  /** 把相对路径解析成绝对路径，写进 ExternalReference.target_url。 */
  readonly resolvePath: (clip: TimelineClip) => string;
  readonly name?: string;
}

/**
 * LION Timeline → OTIO JSON。
 *
 * 每个 trackKind 归到一条 OTIO Track；镜头间的空档用 Gap 显式表达，
 * 保证「片段顺序 + 时长 + 素材引用」这三件事在导出后仍然可核对。
 */
export function toOtio(doc: TimelineDocLike, opts: OtioExportOptions): OtioTimeline {
  const rate = doc.fps;
  const kinds = [...new Set(doc.clips.map((c) => c.trackKind))];
  const order: readonly TimelineClip['trackKind'][] = ['video', 'image', 'text', 'audio'];
  const sortedKinds = order.filter((k) => kinds.includes(k));

  const tracks: OtioTrack[] = sortedKinds.map((kind) => {
    const clips = doc.clips.filter((c) => c.trackKind === kind).sort((a, b) => a.startMs - b.startMs);
    const children: (OtioClip | OtioGap)[] = [];
    let cursorMs = 0;
    for (const clip of clips) {
      if (clip.startMs > cursorMs) {
        children.push({
          OTIO_SCHEMA: 'Gap.1',
          name: 'gap',
          metadata: {},
          source_range: range(rate, cursorMs / 1000, (clip.startMs - cursorMs) / 1000),
          effects: [],
          markers: [],
          enabled: true,
        });
      }
      children.push({
        OTIO_SCHEMA: 'Clip.1',
        name: clip.clipId,
        metadata: {
          lion: {
            clipId: clip.clipId,
            assetId: clip.assetId,
            trackKind: clip.trackKind,
            startMs: clip.startMs,
            durationMs: clip.durationMs,
            inMs: clip.inMs,
          },
        },
        source_range: range(rate, clip.inMs / 1000, clip.durationMs / 1000),
        media_reference: {
          OTIO_SCHEMA: 'ExternalReference.1',
          target_url: `file:///${opts.resolvePath(clip).replace(/\\/g, '/')}`,
          available_range: null,
          metadata: { assetId: clip.assetId },
          name: clip.assetId,
        },
        effects: [],
        markers: [],
        enabled: true,
      });
      cursorMs = Math.max(cursorMs, clip.startMs + clip.durationMs);
    }
    return {
      OTIO_SCHEMA: 'Track.1',
      name: TRACK_KIND[kind] === 'Audio' ? 'A1' : `V${sortedKinds.indexOf(kind) + 1}`,
      kind: TRACK_KIND[kind] ?? 'Video',
      metadata: { lion: { trackKind: kind } },
      source_range: null,
      children,
      effects: [],
      markers: [],
      enabled: true,
    };
  });

  return {
    OTIO_SCHEMA: 'Timeline.1',
    name: opts.name ?? `LION ${doc.projectId} v${doc.versionNo}`,
    metadata: {
      lion: {
        timelineId: doc.timelineId,
        projectId: doc.projectId,
        versionNo: doc.versionNo,
        width: doc.width,
        height: doc.height,
        fps: doc.fps,
        durationMs: doc.durationMs,
        createdAt: doc.createdAt,
      },
      otio_version: OTIO_VERSION,
    },
    global_start_time: null,
    tracks: {
      OTIO_SCHEMA: 'Stack.1',
      name: 'tracks',
      metadata: {},
      source_range: null,
      children: tracks,
      effects: [],
      markers: [],
    },
  };
}

export interface OtioImportResult {
  readonly ok: boolean;
  readonly clips: readonly TimelineClip[];
  readonly width: number | null;
  readonly height: number | null;
  readonly fps: number | null;
  readonly durationMs: number | null;
  readonly problems: readonly string[];
}

function asRecord(v: unknown): Record<string, unknown> | null {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
}

/**
 * OTIO JSON → LION Timeline clips。
 *
 * 只接受带 lion metadata 的 clip（本系统导出的）；第三方 OTIO 缺 lion metadata 时
 * 仍可读顺序与时长，但 assetId 会缺失 —— 这种情况如实报 problem，不编造 assetId。
 */
export function fromOtio(json: unknown): OtioImportResult {
  const problems: string[] = [];
  const root = asRecord(json);
  if (!root || root['OTIO_SCHEMA'] !== 'Timeline.1') {
    return { ok: false, clips: [], width: null, height: null, fps: null, durationMs: null, problems: ['不是 OTIO Timeline.1 文档'] };
  }
  const lion = asRecord(asRecord(root['metadata'])?.['lion']);
  const width = typeof lion?.['width'] === 'number' ? lion['width'] : null;
  const height = typeof lion?.['height'] === 'number' ? lion['height'] : null;
  const fps = typeof lion?.['fps'] === 'number' ? lion['fps'] : null;
  const durationMs = typeof lion?.['durationMs'] === 'number' ? lion['durationMs'] : null;

  const stack = asRecord(root['tracks']);
  const tracks = Array.isArray(stack?.['children']) ? (stack['children'] as unknown[]) : [];
  if (tracks.length === 0) problems.push('tracks 为空');

  const clips: TimelineClip[] = [];
  let cursorMs = 0;
  for (const t of tracks) {
    const track = asRecord(t);
    if (!track || track['OTIO_SCHEMA'] !== 'Track.1') {
      problems.push('存在非 Track.1 的轨道子项，已跳过');
      continue;
    }
    const trackLion = asRecord(asRecord(track['metadata'])?.['lion']);
    const fallbackKind = track['kind'] === 'Audio' ? 'audio' : 'video';
    cursorMs = 0;
    const children = Array.isArray(track['children']) ? (track['children'] as unknown[]) : [];
    for (const c of children) {
      const node = asRecord(c);
      if (!node) continue;
      const sr = asRecord(node['source_range']);
      const durRec = asRecord(sr?.['duration']);
      const durValue = typeof durRec?.['value'] === 'number' ? durRec['value'] : null;
      const rate = typeof durRec?.['rate'] === 'number' ? durRec['rate'] : (fps ?? 30);
      if (node['OTIO_SCHEMA'] === 'Gap.1') {
        if (durValue !== null) cursorMs += Math.round((durValue / rate) * 1000);
        continue;
      }
      if (node['OTIO_SCHEMA'] !== 'Clip.1') continue;
      const clipLion = asRecord(asRecord(node['metadata'])?.['lion']);
      const startRec = asRecord(sr?.['start_time']);
      const inValue = typeof startRec?.['value'] === 'number' ? startRec['value'] : null;
      const durationMsClip = durValue === null ? null : Math.round((durValue / rate) * 1000);
      const assetId = typeof clipLion?.['assetId'] === 'string' ? clipLion['assetId'] : null;
      if (!assetId) problems.push(`clip ${String(node['name'] ?? '?')} 缺 lion.assetId`);
      if (durationMsClip === null) problems.push(`clip ${String(node['name'] ?? '?')} 缺 duration`);
      if (!assetId || durationMsClip === null) {
        cursorMs += durationMsClip ?? 0;
        continue;
      }
      clips.push({
        clipId: typeof clipLion?.['clipId'] === 'string' ? clipLion['clipId'] : `clip_${clips.length}`,
        assetId,
        trackKind:
          clipLion?.['trackKind'] === 'audio' || clipLion?.['trackKind'] === 'image' || clipLion?.['trackKind'] === 'text'
            ? (clipLion['trackKind'] as TimelineClip['trackKind'])
            : fallbackKind,
        startMs: cursorMs,
        durationMs: durationMsClip,
        inMs: inValue === null ? 0 : Math.round((inValue / rate) * 1000),
      });
      cursorMs += durationMsClip;
    }
  }

  return {
    ok: problems.length === 0 && clips.length > 0,
    clips,
    width,
    height,
    fps,
    durationMs,
    problems,
  };
}

export interface OtioRoundTripCheck {
  readonly ok: boolean;
  readonly clipCount: number;
  readonly problems: readonly string[];
  readonly detail: string;
}

/** 自校验：导出再导入，逐片段比对 assetId / startMs / durationMs。 */
export function roundTripCheck(doc: TimelineDocLike, opts: OtioExportOptions): OtioRoundTripCheck {
  const otio = toOtio(doc, opts);
  const back = fromOtio(JSON.parse(JSON.stringify(otio)) as unknown);
  const problems: string[] = [...back.problems];
  if (back.clips.length !== doc.clips.length) {
    problems.push(`片段数不一致：原 ${doc.clips.length}，回读 ${back.clips.length}`);
  }
  const byId = new Map(back.clips.map((c) => [c.clipId, c]));
  for (const original of doc.clips) {
    const rt2 = byId.get(original.clipId);
    if (!rt2) {
      problems.push(`片段丢失：${original.clipId}`);
      continue;
    }
    if (rt2.assetId !== original.assetId) problems.push(`assetId 不一致：${original.clipId}`);
    if (rt2.startMs !== original.startMs) {
      problems.push(`startMs 不一致：${original.clipId} ${original.startMs} → ${rt2.startMs}`);
    }
    if (rt2.durationMs !== original.durationMs) {
      problems.push(`durationMs 不一致：${original.clipId} ${original.durationMs} → ${rt2.durationMs}`);
    }
  }
  return {
    ok: problems.length === 0,
    clipCount: back.clips.length,
    problems,
    detail: problems.length === 0 ? 'OTIO 往返一致' : `${problems.length} 项不一致`,
  };
}

// ─── 剪辑经验模板 ───────────────────────────────────────────────────────────

export interface EditTemplate {
  readonly templateId: string;
  readonly name: string;
  readonly version: string;
  readonly workflowType: string;
  readonly category: string | null;
  readonly platform: string | null;
  readonly targetDurationMs: number | null;
  readonly shotStructure: readonly { idx: number; purpose: string; durationMs: number; shotType: string }[];
  readonly assetRequirements: string | null;
  readonly usageNote: string | null;
  readonly usageCount: number;
  readonly adoptedCount: number;
  readonly avgHumanCorrectionMin: number | null;
  readonly createdAt: string;
}

interface TemplateSeed {
  readonly name: string;
  readonly version: string;
  readonly workflowType: string;
  readonly category: string;
  readonly platform: string;
  readonly targetDurationMs: number;
  readonly shotStructure: readonly { idx: number; purpose: string; durationMs: number; shotType: string }[];
  readonly assetRequirements: string;
  readonly usageNote: string;
}

/**
 * 内置模板种子。
 *
 * 这些是「行业通行结构 + 本机已有 72 条真实镜头分析」归纳出的骨架，
 * 不是凭空捏造的最佳实践。每条都在 usageNote 里写明依据与局限。
 */
const TEMPLATE_SEEDS: readonly TemplateSeed[] = [
  {
    name: 'TikTok Hook-First 15s',
    version: '1.0.0',
    workflowType: 'VIDEO',
    category: '通用电商',
    platform: 'TIKTOK',
    targetDurationMs: 15_000,
    shotStructure: [
      { idx: 0, purpose: 'HOOK 痛点/反常识开场', durationMs: 2200, shotType: 'CLOSE_UP' },
      { idx: 1, purpose: '产品首次完整露出', durationMs: 2600, shotType: 'MEDIUM' },
      { idx: 2, purpose: '核心卖点演示', durationMs: 3200, shotType: 'DETAIL' },
      { idx: 3, purpose: '使用场景/结果', durationMs: 2800, shotType: 'WIDE' },
      { idx: 4, purpose: '细节特写强化', durationMs: 2000, shotType: 'DETAIL' },
      { idx: 5, purpose: 'CTA 收尾', durationMs: 2200, shotType: 'MEDIUM' },
    ],
    assetRequirements: '≥1 张 HERO、≥2 张 DETAIL、1 段 15s 内参考视频',
    usageNote: '来源于 11 条 TIKTOK 参考视频的镜头时长中位数归纳；未含品类调优。',
  },
  {
    name: 'Amazon A+ 模块化图文',
    version: '1.0.0',
    workflowType: 'IMAGE',
    category: '通用电商',
    platform: 'AMAZON',
    targetDurationMs: 0,
    shotStructure: [
      { idx: 0, purpose: 'HERO 主视觉含 Logo', durationMs: 0, shotType: 'IMAGE_HERO' },
      { idx: 1, purpose: '结构/材质拆解', durationMs: 0, shotType: 'IMAGE_DETAIL' },
      { idx: 2, purpose: '使用场景', durationMs: 0, shotType: 'IMAGE_LIFESTYLE' },
      { idx: 3, purpose: '卖点对比/参数', durationMs: 0, shotType: 'IMAGE_COMPARE' },
    ],
    assetRequirements: '≥1 张 HERO、≥1 张 DETAIL、原始 Logo 资产、Product DNA 的尺寸与材质',
    usageNote: '对应 Amazon A+ 的 4 模块常见结构；Logo 与参数必须来自真实资产，不允许生成。',
  },
];

export function seedEditTemplates(db: DatabaseSync, now: string): number {
  const existing = db.prepare('SELECT COUNT(*) AS c FROM edit_template').get() as { c: number };
  if (Number(existing.c) > 0) return 0;
  let n = 0;
  for (const t of TEMPLATE_SEEDS) {
    const id = `tpl_${crypto.createHash('sha256').update(t.name + t.version).digest('hex').slice(0, 16)}`;
    db.prepare(
      `INSERT INTO edit_template
        (template_id, name, version, workflow_type, category, platform, target_duration_ms,
         shot_structure_json, asset_requirements, usage_note, usage_count, adopted_count,
         avg_human_correction_min, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 0, NULL, ?)`,
    ).run(
      id,
      t.name,
      t.version,
      t.workflowType,
      t.category,
      t.platform,
      t.targetDurationMs,
      JSON.stringify(t.shotStructure),
      t.assetRequirements,
      t.usageNote,
      now,
    );
    n += 1;
  }
  return n;
}

export function listEditTemplates(db: DatabaseSync): EditTemplate[] {
  const rows = db.prepare('SELECT * FROM edit_template ORDER BY workflow_type, name').all() as Record<
    string,
    unknown
  >[];
  return rows.map((r) => ({
    templateId: String(r['template_id']),
    name: String(r['name']),
    version: String(r['version']),
    workflowType: String(r['workflow_type']),
    category: (r['category'] as string | null) ?? null,
    platform: (r['platform'] as string | null) ?? null,
    targetDurationMs: r['target_duration_ms'] === null ? null : Number(r['target_duration_ms']),
    shotStructure: (() => {
      try {
        const p = JSON.parse(String(r['shot_structure_json'])) as unknown;
        return Array.isArray(p)
          ? (p as { idx: number; purpose: string; durationMs: number; shotType: string }[])
          : [];
      } catch {
        return [];
      }
    })(),
    assetRequirements: (r['asset_requirements'] as string | null) ?? null,
    usageNote: (r['usage_note'] as string | null) ?? null,
    usageCount: Number(r['usage_count']),
    adoptedCount: Number(r['adopted_count']),
    avgHumanCorrectionMin:
      r['avg_human_correction_min'] === null ? null : Number(r['avg_human_correction_min']),
    createdAt: String(r['created_at']),
  }));
}

/** 记录模板被采用一次，并累计人工修改时间。 */
export function recordTemplateUsage(
  db: DatabaseSync,
  templateId: string,
  adopted: boolean,
  humanCorrectionMin: number | null,
): void {
  const row = db.prepare('SELECT usage_count, adopted_count, avg_human_correction_min FROM edit_template WHERE template_id = ?').get(templateId) as
    | { usage_count: number; adopted_count: number; avg_human_correction_min: number | null }
    | undefined;
  if (!row) throw new Error(`模板不存在：${templateId}`);
  const usage = Number(row.usage_count) + 1;
  const adoptedCount = Number(row.adopted_count) + (adopted ? 1 : 0);
  let avg = row.avg_human_correction_min;
  if (humanCorrectionMin !== null) {
    avg = avg === null ? humanCorrectionMin : Math.round(((Number(avg) * (usage - 1) + humanCorrectionMin) / usage) * 10) / 10;
  }
  db.prepare('UPDATE edit_template SET usage_count = ?, adopted_count = ?, avg_human_correction_min = ? WHERE template_id = ?').run(
    usage,
    adoptedCount,
    avg,
    templateId,
  );
}
