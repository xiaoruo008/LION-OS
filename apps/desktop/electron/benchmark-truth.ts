/**
 * BenchmarkToProductTruth —— 通用「竞品表达复刻 + 商品事实保护」引擎。
 *
 * 设计约束：
 * - 纯逻辑，不绑定任何客户 / 品类 / 语言。所有客户专属数据由调用方以 profile 注入。
 * - 不建立第二套数据库、任务系统或素材系统；持久化由调用方经 WorksRepo 现有领域表完成。
 * - 只复刻表达的「形式」（Hook、镜头顺序、节奏、字幕风格、CTA），绝不继承竞品的「产品功能」。
 *
 * 事实状态与迁移判定严格区分，UNKNOWN 永不被当作具备的功能。
 */

export type FactState = 'VERIFIED' | 'UNKNOWN' | 'CONTRADICTED';
export type TransferDecision = 'MATCH' | 'ADAPT' | 'NO_MATCH' | 'UNKNOWN' | 'PARTIAL';
export type OverlayPolicy = 'MIRROR_REFERENCE_PRESENCE' | 'NONE' | 'ALWAYS_VERIFIED_ONLY';

export interface ReferenceFeature {
  featureId: string;
  label: string;
  category: 'structure' | 'claim' | 'overlay' | 'audio' | 'cta' | 'shot';
  description?: string;
  sourceRefId?: string;
}

export interface TruthField {
  key: string;
  value: string;
  state: FactState;
  evidenceId?: string | undefined;
  note?: string | undefined;
}

export interface ProductTruthProfile {
  productId: string;
  name: string;
  fields: TruthField[];
  forbiddenClaims: string[];
}

export interface ClaimMappingRow {
  featureId: string;
  label: string;
  category: ReferenceFeature['category'];
  targetField?: string | undefined;
  targetValue?: string | undefined;
  decision: TransferDecision;
  reason: string;
  evidenceId?: string | undefined;
}

export interface OverlayItem {
  text: string;
  timing: string;
  evidenceId?: string | undefined;
}

export interface OverlayDecision {
  allowed: boolean;
  reason: string;
  policy: OverlayPolicy;
  items: OverlayItem[];
}

export interface CreativeDraft {
  hook?: string;
  subtitles?: string[];
  overlays?: string[];
  voiceover?: string;
  cta?: string;
}

export interface PreflightBlocker {
  code: string;
  field: string;
  text: string;
  reason: string;
}

export interface PreflightReport {
  ready: boolean;
  blockers: PreflightBlocker[];
  checkedFields: string[];
}

/** 从 CONTRADICTED 事实中抽取禁止出现的表达 token。 */
export function prohibitedTokens(profile: ProductTruthProfile): string[] {
  const tokens = new Set<string>();
  for (const f of profile.fields) {
    if (f.state === 'CONTRADICTED') {
      tokens.add(f.key.toLowerCase());
      if (f.note) {
        for (const t of f.note.split(/[,;|/]/)) {
          const n = t.trim().toLowerCase();
          if (n.length >= 3) tokens.add(n);
        }
      }
    }
  }
  for (const c of profile.forbiddenClaims) {
    const n = c.trim().toLowerCase();
    if (n.length >= 3) tokens.add(n);
  }
  return [...tokens];
}

/** 判定某段文本是否命中禁止宣称；返回命中的 token 列表。 */
export function scanForbidden(text: string, profile: ProductTruthProfile): string[] {
  const lower = text.toLowerCase();
  return prohibitedTokens(profile).filter((t) => lower.includes(t));
}

/**
 * 核心：竞品特征 → 目标商品事实 的映射。
 * 结构/镜头/音频/CTA 类只做「形式适配」，不涉及产品功能，判定 ADAPT。
 * 功能宣称类必须命中 VERIFIED 事实才 MATCH；命中 CONTRADICTED 一律 NO_MATCH；
 * 命中 UNKNOWN 或找不到证据一律 UNKNOWN。
 */
export function mapReferenceToTruth(
  features: ReferenceFeature[],
  profile: ProductTruthProfile,
): ClaimMappingRow[] {
  const fieldsByKey = new Map(profile.fields.map((f) => [f.key.toLowerCase(), f]));
  const banned = prohibitedTokens(profile);

  return features.map((feat) => {
    const key = feat.label.toLowerCase();
    const matched = [...fieldsByKey.values()].find(
      (f) => key.includes(f.key.toLowerCase()) || f.key.toLowerCase().includes(key),
    );

    if (feat.category !== 'claim') {
      return {
        featureId: feat.featureId,
        label: feat.label,
        category: feat.category,
        decision: 'ADAPT',
        reason: `表达形式层（结构/镜头/音频/CTA），复刻形式不继承竞品产品功能${
          feat.sourceRefId ? `；来源 ${feat.sourceRefId}` : ''
        }`,
      };
    }

    if (banned.some((t) => key.includes(t))) {
      return {
        featureId: feat.featureId,
        label: feat.label,
        category: feat.category,
        targetField: matched?.key,
        decision: 'NO_MATCH',
        reason: '命中目标商品 CONTRADICTED 事实或禁止宣称，禁止移植该功能表达',
        evidenceId: matched?.evidenceId,
      };
    }

    if (!matched || matched.state === 'UNKNOWN') {
      return {
        featureId: feat.featureId,
        label: feat.label,
        category: feat.category,
        targetField: matched?.key,
        decision: 'UNKNOWN',
        reason: matched ? '目标商品该事实待核实，禁止作具体产品承诺' : '目标商品无对应事实字段，禁止推断',
        evidenceId: matched?.evidenceId,
      };
    }

    if (matched.state === 'CONTRADICTED') {
      return {
        featureId: feat.featureId,
        label: feat.label,
        category: feat.category,
        targetField: matched.key,
        decision: 'NO_MATCH',
        reason: '目标商品该事实与之矛盾，禁止移植',
        evidenceId: matched.evidenceId,
      };
    }

    return {
      featureId: feat.featureId,
      label: feat.label,
      category: feat.category,
      targetField: matched.key,
      targetValue: matched.value,
      decision: 'MATCH',
      reason: '命中目标商品 VERIFIED 事实，可等价表达',
      evidenceId: matched.evidenceId,
    };
  });
}

/**
 * Overlay Policy = MIRROR_REFERENCE_PRESENCE：
 * 竞品无标语则默认不加；竞品有标语才允许，且每条标语必须关联 VERIFIED 事实并通过禁词扫描。
 */
export function evaluateOverlay(
  referenceHasOverlay: boolean,
  candidateOverlays: OverlayItem[],
  profile: ProductTruthProfile,
  policy: OverlayPolicy = 'MIRROR_REFERENCE_PRESENCE',
): OverlayDecision {
  if (policy === 'NONE') {
    return { allowed: false, reason: 'policy=NONE，禁止任何标语', policy, items: [] };
  }
  if (policy === 'MIRROR_REFERENCE_PRESENCE' && !referenceHasOverlay) {
    return {
      allowed: false,
      reason: '竞品参考无标语/贴纸，按 MIRROR_REFERENCE_PRESENCE 默认不添加',
      policy,
      items: [],
    };
  }
  // 证据 ID 同时接受「字段名」与「字段证据 ID」（如 officialFact2 / CEO_DIRECTIVE）。
  const verifiedKeys = new Set<string>();
  for (const f of profile.fields.filter((x) => x.state === 'VERIFIED')) {
    verifiedKeys.add(f.key.toLowerCase());
    if (f.evidenceId) verifiedKeys.add(f.evidenceId.toLowerCase());
  }
  const accepted: OverlayItem[] = [];
  const rejected: string[] = [];
  for (const item of candidateOverlays) {
    const hits = scanForbidden(item.text, profile);
    if (hits.length > 0) {
      rejected.push(`${item.text}（禁词：${hits.join(',')}）`);
      continue;
    }
    if (!item.evidenceId || !verifiedKeys.has(item.evidenceId.toLowerCase())) {
      rejected.push(`${item.text}（未关联 VERIFIED 事实字段）`);
      continue;
    }
    accepted.push(item);
  }
  return {
    allowed: true,
    reason:
      rejected.length > 0
        ? `竞品有标语，允许同形式呈现；已剔除未关联事实或含禁词的候选：${rejected.join('；')}`
        : '竞品有标语，允许同形式呈现；全部候选关联 VERIFIED 事实',
    policy,
    items: accepted,
  };
}

/** 生成前检查：任何输出文本命中禁止宣称即拦截，不允许进入渲染。 */
export function creativePreflight(
  draft: CreativeDraft,
  profile: ProductTruthProfile,
  mapping: ClaimMappingRow[],
): PreflightReport {
  const blockers: PreflightBlocker[] = [];
  const checkedFields: string[] = [];
  const groups: [keyof CreativeDraft, string[] | undefined][] = [
    ['hook', draft.hook ? [draft.hook] : undefined],
    ['subtitles', draft.subtitles],
    ['overlays', draft.overlays],
    ['voiceover', draft.voiceover ? [draft.voiceover] : undefined],
    ['cta', draft.cta ? [draft.cta] : undefined],
  ];
  for (const [field, texts] of groups) {
    if (!texts) continue;
    checkedFields.push(field);
    for (const text of texts) {
      for (const token of scanForbidden(text, profile)) {
        blockers.push({
          code: 'FORBIDDEN_CLAIM',
          field,
          text,
          reason: `命中禁止宣称 token「${token}」：该事实为 CONTRADICTED 或列入 forbiddenClaims`,
        });
      }
    }
  }
  const forbiddenMappings = mapping.filter((m) => m.decision === 'NO_MATCH' && m.category === 'claim');
  for (const m of forbiddenMappings) {
    const allText = groups.flatMap(([, t]) => t ?? []).join(' ').toLowerCase();
    if (allText.includes(m.label.toLowerCase())) {
      blockers.push({
        code: 'NO_MATCH_FEATURE_LEAK',
        field: 'mapping',
        text: m.label,
        reason: `Claim Mapping 判定 NO_MATCH 的功能出现在创作稿中：${m.reason}`,
      });
    }
  }
  return { ready: blockers.length === 0, blockers, checkedFields };
}

/**
 * 通用字幕断行：按词切成不超过 maxChars 的短行（英文场景）。
 * 仅改变排版，不改变文字内容，因此不影响禁词扫描结果。
 */
export function splitCaptionLines(text: string, maxChars: number, breakLongWords = true): string[] {
  const limit = Number.isFinite(maxChars) && maxChars > 0 ? Math.floor(maxChars) : 28;
  const source = String(text ?? '').trim();
  if (!source) return [];
  const words = source.split(/\s+/);
  const lines: string[] = [];
  let current = '';
  const push = (): void => {
    if (current) lines.push(current);
    current = '';
  };
  for (const word of words) {
    if (breakLongWords && word.length > limit) {
      push();
      for (let i = 0; i < word.length; i += limit) lines.push(word.slice(i, i + limit));
      continue;
    }
    const candidate = current ? `${current} ${word}` : word;
    if (candidate.length <= limit) {
      current = candidate;
    } else {
      push();
      current = word;
    }
  }
  push();
  return lines;
}

/** 单条迭代状态机（通用），当前状态与允许的下一状态。 */
export const SINGLE_ITEM_STATES = [
  'PRODUCT_FACT_CHECK',
  'REFERENCE_ANALYSIS',
  'CREATIVE_DRAFT',
  'CEO_APPROVAL',
  'SINGLE_GENERATION',
  'PREVIEW',
  'HUMAN_FEEDBACK',
  'REVISION',
  'HUMAN_ACCEPTANCE',
] as const;

export type SingleItemState = (typeof SINGLE_ITEM_STATES)[number];

export function nextStateAllowed(current: SingleItemState, next: SingleItemState): boolean {
  const i = SINGLE_ITEM_STATES.indexOf(current);
  const j = SINGLE_ITEM_STATES.indexOf(next);
  return j === i + 1;
}
