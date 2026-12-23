/**
 * Product DNA / Brand DNA —— 商品与品牌事实层。
 *
 * 硬规则（LOOP22 §6）：
 * - 商品事实必须有来源。AI 不得自行编造尺寸、材料、功能。
 * - 任何缺失字段返回 `null` + 明确的 gap，**不填默认值**。用假数据补齐会污染下游生成。
 * - Logo 必须引用真实素材资产；没有 logo 就是没有，不允许"用 AI 生成一个 Logo"。
 */

import type { DatabaseSync } from 'node:sqlite';
import crypto from 'node:crypto';

export type DnaFieldState = 'PRESENT' | 'MISSING' | 'UNVERIFIED';

export interface DnaField {
  readonly field: string;
  readonly state: DnaFieldState;
  readonly value: string | null;
  readonly note: string | null;
}

export interface ProductDna {
  readonly skuId: string;
  readonly projectId: string;
  readonly skuCode: string;
  readonly name: string;
  readonly category: string | null;
  readonly market: string | null;
  readonly language: string | null;
  readonly description: string | null;
  readonly dimensions: string | null;
  readonly materials: readonly string[];
  readonly colors: readonly string[];
  readonly structure: string | null;
  readonly features: readonly string[];
  readonly accessories: readonly string[];
  readonly usage: string | null;
  readonly verifiedClaims: readonly string[];
  readonly forbiddenClaims: readonly string[];
  readonly referenceImages: readonly { assetId: string; role: string | null; relPath: string }[];
  readonly provenance: string;
  readonly verified: boolean;
  /** 0–1。按必需字段加权，缺失即扣分。 */
  readonly completeness: number;
  readonly fields: readonly DnaField[];
  readonly gaps: readonly string[];
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface BrandDna {
  readonly brandId: string;
  readonly projectId: string;
  readonly brandName: string;
  readonly logoAssetId: string | null;
  readonly logoRelPath: string | null;
  readonly colors: readonly string[];
  readonly fonts: readonly string[];
  readonly brandVoice: string | null;
  readonly description: string | null;
  readonly targetMarket: string | null;
  readonly approvedCopy: readonly string[];
  readonly forbiddenCopy: readonly string[];
  readonly visualGuidelines: string | null;
  readonly provenance: string;
  readonly completeness: number;
  readonly gaps: readonly string[];
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface BrandDnaInput {
  readonly brandId?: string;
  readonly projectId: string;
  readonly brandName: string;
  readonly logoAssetId?: string | null;
  readonly colors?: readonly string[];
  readonly fonts?: readonly string[];
  readonly brandVoice?: string | null;
  readonly description?: string | null;
  readonly targetMarket?: string | null;
  readonly approvedCopy?: readonly string[];
  readonly forbiddenCopy?: readonly string[];
  readonly visualGuidelines?: string | null;
  readonly provenance?: string;
}

export interface ProductDnaExtInput {
  readonly skuId: string;
  readonly structureNote?: string | null;
  readonly features?: readonly string[];
  readonly accessories?: readonly string[];
  readonly usageNote?: string | null;
  readonly colors?: readonly string[];
  readonly dimensions?: Readonly<Record<string, string>>;
  readonly materials?: readonly string[];
  readonly referenceAssetIds?: readonly string[];
}

function parseJsonArray(v: unknown): string[] {
  if (typeof v !== 'string' || v.trim() === '') return [];
  try {
    const p = JSON.parse(v) as unknown;
    return Array.isArray(p) ? p.map((x) => String(x)).filter((x) => x.trim() !== '') : [];
  } catch {
    return [];
  }
}

function parseJsonObject(v: unknown): Record<string, string> {
  if (typeof v !== 'string' || v.trim() === '') return {};
  try {
    const p = JSON.parse(v) as unknown;
    if (!p || typeof p !== 'object' || Array.isArray(p)) return {};
    const out: Record<string, string> = {};
    for (const [k, val] of Object.entries(p as Record<string, unknown>)) {
      out[k] = typeof val === 'string' ? val : JSON.stringify(val);
    }
    return out;
  } catch {
    return {};
  }
}

function str(v: unknown): string | null {
  if (typeof v !== 'string') return null;
  const t = v.trim();
  return t === '' ? null : t;
}

/**
 * 读商品 DNA。合并 product_truth 与 product_dna_ext，缺失字段如实标 MISSING。
 * 不做任何推断补齐 —— 尺寸为空就是为空。
 */
export function resolveProductDna(db: DatabaseSync, projectId: string): ProductDna | null {
  const truth = db
    .prepare('SELECT * FROM product_truth WHERE project_id = ? ORDER BY verified DESC, updated_at DESC LIMIT 1')
    .get(projectId) as Record<string, unknown> | undefined;
  if (!truth) return null;

  const skuId = String(truth['sku_id']);
  const ext = db.prepare('SELECT * FROM product_dna_ext WHERE sku_id = ?').get(skuId) as
    | Record<string, unknown>
    | undefined;

  const assets = db
    .prepare(
      "SELECT asset_id, role, rel_path FROM asset WHERE project_id = ? AND kind = 'image' AND role IS NOT NULL AND role != 'REFERENCE_COVER' ORDER BY role, created_at",
    )
    .all(projectId) as { asset_id: string; role: string | null; rel_path: string }[];

  const attributes = parseJsonObject(truth['attributes_json']);
  // 商品页的 marketing copy 不是 description。"The perfect gift" 这类是卖点文案。
  const description =
    str(attributes['description']) ??
    str(attributes['product_description']) ??
    str(attributes['Description']);

  const dims = ext ? parseJsonObject(ext['dimensions_json']) : {};
  const dimensions =
    str(truth['dimension_note']) ??
    (Object.keys(dims).length > 0
      ? Object.entries(dims)
          .map(([k, v]) => `${k}: ${v}`)
          .join('; ')
      : null);

  const materialsFromExt = ext ? parseJsonArray(ext['materials_json']) : [];
  const materialNote = str(truth['material_note']);
  const materials = materialsFromExt.length > 0 ? materialsFromExt : materialNote ? [materialNote] : [];

  const colors = ext ? parseJsonArray(ext['colors_json']) : [];
  const features = ext ? parseJsonArray(ext['features_json']) : [];
  const accessories = ext ? parseJsonArray(ext['accessories_json']) : [];
  const structure = ext ? str(ext['structure_note']) : null;
  const usage = ext ? str(ext['usage_note']) : null;

  const fields: DnaField[] = [
    { field: 'name', state: str(truth['name']) ? 'PRESENT' : 'MISSING', value: str(truth['name']), note: null },
    { field: 'category', state: str(truth['category']) ? 'PRESENT' : 'MISSING', value: str(truth['category']), note: null },
    {
      field: 'description',
      state: description ? 'PRESENT' : 'MISSING',
      value: description,
      note: description ? null : '商品页未提供 description 字段；marketing copy 不能冒充产品描述',
    },
    {
      field: 'dimensions',
      state: dimensions ? 'PRESENT' : 'MISSING',
      value: dimensions,
      note: dimensions ? null : 'product_truth.dimension_note 与 product_dna_ext.dimensions 均为空',
    },
    {
      field: 'materials',
      state: materials.length > 0 ? 'PRESENT' : 'MISSING',
      value: materials.length > 0 ? materials.join('; ') : null,
      note: materials.length > 0 ? null : 'product_truth.material_note 与 product_dna_ext.materials 均为空',
    },
    { field: 'colors', state: colors.length > 0 ? 'PRESENT' : 'MISSING', value: colors.join('; ') || null, note: null },
    { field: 'structure', state: structure ? 'PRESENT' : 'MISSING', value: structure, note: null },
    { field: 'features', state: features.length > 0 ? 'PRESENT' : 'MISSING', value: features.join('; ') || null, note: null },
    { field: 'accessories', state: accessories.length > 0 ? 'PRESENT' : 'MISSING', value: accessories.join('; ') || null, note: null },
    { field: 'usage', state: usage ? 'PRESENT' : 'MISSING', value: usage, note: null },
    {
      field: 'referenceImages',
      state: assets.length > 0 ? 'PRESENT' : 'MISSING',
      value: assets.length > 0 ? `${assets.length} 张` : null,
      note: assets.length > 0 ? null : '没有带 role 的商品图，无法绑定产品参考',
    },
    {
      field: 'forbiddenClaims',
      state: parseJsonArray(truth['forbidden_claims']).length > 0 ? 'PRESENT' : 'MISSING',
      value: parseJsonArray(truth['forbidden_claims']).join('; ') || null,
      note: null,
    },
  ];

  const gaps = fields.filter((f) => f.state !== 'PRESENT').map((f) => `${f.field}: ${f.note ?? '缺失'}`);
  if (!truth['verified']) gaps.push('verified: 商品事实未经人工核验（verified=0）');

  const presentCount = fields.filter((f) => f.state === 'PRESENT').length;
  const completeness = Math.round((presentCount / fields.length) * 100) / 100;

  return {
    skuId,
    projectId,
    skuCode: String(truth['sku_code']),
    name: String(truth['name']),
    category: str(truth['category']),
    market: str(truth['market']),
    language: str(truth['language']),
    description,
    dimensions,
    materials,
    colors,
    structure,
    features,
    accessories,
    usage,
    verifiedClaims: parseJsonArray(truth['core_selling_points']),
    forbiddenClaims: parseJsonArray(truth['forbidden_claims']),
    referenceImages: assets.map((a) => ({ assetId: a.asset_id, role: a.role, relPath: a.rel_path })),
    provenance: String(truth['provenance']),
    verified: Boolean(truth['verified']),
    completeness,
    fields,
    gaps,
    createdAt: String(truth['created_at']),
    updatedAt: String(truth['updated_at']),
  };
}

/** 写入 Product DNA 扩展字段。只写调用方显式给出的键，未给出的保持原样。 */
export function saveProductDnaExt(db: DatabaseSync, input: ProductDnaExtInput, now: string): void {
  const exist = db.prepare('SELECT * FROM product_dna_ext WHERE sku_id = ?').get(input.skuId) as
    | Record<string, unknown>
    | undefined;

  const merged = {
    structure_note: input.structureNote !== undefined ? input.structureNote : (exist?.['structure_note'] as string | null) ?? null,
    features_json:
      input.features !== undefined ? JSON.stringify(input.features) : String(exist?.['features_json'] ?? '[]'),
    accessories_json:
      input.accessories !== undefined ? JSON.stringify(input.accessories) : String(exist?.['accessories_json'] ?? '[]'),
    usage_note: input.usageNote !== undefined ? input.usageNote : (exist?.['usage_note'] as string | null) ?? null,
    colors_json: input.colors !== undefined ? JSON.stringify(input.colors) : String(exist?.['colors_json'] ?? '[]'),
    dimensions_json:
      input.dimensions !== undefined ? JSON.stringify(input.dimensions) : String(exist?.['dimensions_json'] ?? '{}'),
    materials_json:
      input.materials !== undefined ? JSON.stringify(input.materials) : String(exist?.['materials_json'] ?? '[]'),
    reference_asset_ids_json:
      input.referenceAssetIds !== undefined
        ? JSON.stringify(input.referenceAssetIds)
        : String(exist?.['reference_asset_ids_json'] ?? '[]'),
  };

  const filled = [
    merged.structure_note,
    merged.features_json !== '[]' ? merged.features_json : null,
    merged.accessories_json !== '[]' ? merged.accessories_json : null,
    merged.usage_note,
    merged.colors_json !== '[]' ? merged.colors_json : null,
    merged.dimensions_json !== '{}' ? merged.dimensions_json : null,
    merged.materials_json !== '[]' ? merged.materials_json : null,
    merged.reference_asset_ids_json !== '[]' ? merged.reference_asset_ids_json : null,
  ].filter((v) => v !== null && v !== '').length;
  const completeness = Math.round((filled / 8) * 100) / 100;

  db.prepare(
    `INSERT INTO product_dna_ext
      (sku_id, structure_note, features_json, accessories_json, usage_note,
       colors_json, dimensions_json, materials_json, reference_asset_ids_json, completeness, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(sku_id) DO UPDATE SET
       structure_note = excluded.structure_note,
       features_json = excluded.features_json,
       accessories_json = excluded.accessories_json,
       usage_note = excluded.usage_note,
       colors_json = excluded.colors_json,
       dimensions_json = excluded.dimensions_json,
       materials_json = excluded.materials_json,
       reference_asset_ids_json = excluded.reference_asset_ids_json,
       completeness = excluded.completeness,
       updated_at = excluded.updated_at`,
  ).run(
    input.skuId,
    merged.structure_note,
    merged.features_json,
    merged.accessories_json,
    merged.usage_note,
    merged.colors_json,
    merged.dimensions_json,
    merged.materials_json,
    merged.reference_asset_ids_json,
    completeness,
    now,
  );
}

export function getBrandDna(db: DatabaseSync, projectId: string): BrandDna | null {
  const row = db
    .prepare('SELECT * FROM brand_dna WHERE project_id = ? ORDER BY updated_at DESC LIMIT 1')
    .get(projectId) as Record<string, unknown> | undefined;
  if (!row) return null;

  const logoAssetId = str(row['logo_asset_id']);
  const logoRel = logoAssetId
    ? ((db.prepare('SELECT rel_path FROM asset WHERE asset_id = ?').get(logoAssetId) as
        | { rel_path?: string }
        | undefined)?.rel_path ?? null)
    : null;

  const colors = parseJsonArray(row['colors_json']);
  const fonts = parseJsonArray(row['fonts_json']);
  const approvedCopy = parseJsonArray(row['approved_copy_json']);
  const forbiddenCopy = parseJsonArray(row['forbidden_copy_json']);
  const description = str(row['description']);
  const voice = str(row['brand_voice']);

  const gaps: string[] = [];
  if (!logoAssetId) gaps.push('logoAssetId: 缺少原始品牌 Logo 资产（不允许 AI 生成替代）');
  else if (!logoRel) gaps.push(`logoAssetId: ${logoAssetId} 在 asset 表中无 rel_path`);
  if (colors.length === 0) gaps.push('colors: 品牌色未定义');
  if (!description) gaps.push('description: 品牌介绍缺失');
  if (!voice) gaps.push('brandVoice: 品牌语气未定义');
  if (forbiddenCopy.length === 0) gaps.push('forbiddenCopy: 禁用文案未定义');

  const checks = [logoAssetId !== null, colors.length > 0, description !== null, voice !== null, forbiddenCopy.length > 0];
  const completeness = Math.round((checks.filter(Boolean).length / checks.length) * 100) / 100;

  return {
    brandId: String(row['brand_id']),
    projectId: String(row['project_id']),
    brandName: String(row['brand_name']),
    logoAssetId,
    logoRelPath: logoRel,
    colors,
    fonts,
    brandVoice: voice,
    description,
    targetMarket: str(row['target_market']),
    approvedCopy,
    forbiddenCopy,
    visualGuidelines: str(row['visual_guidelines']),
    provenance: String(row['provenance']),
    completeness,
    gaps,
    createdAt: String(row['created_at']),
    updatedAt: String(row['updated_at']),
  };
}

export function saveBrandDna(db: DatabaseSync, input: BrandDnaInput, now: string): BrandDna {
  if (input.logoAssetId) {
    const asset = db.prepare('SELECT asset_id FROM asset WHERE asset_id = ?').get(input.logoAssetId) as
      | { asset_id?: string }
      | undefined;
    if (!asset) throw new Error(`Logo 素材不存在：${input.logoAssetId}`);
  }

  const existing = db
    .prepare('SELECT brand_id, created_at FROM brand_dna WHERE project_id = ? ORDER BY updated_at DESC LIMIT 1')
    .get(input.projectId) as { brand_id: string; created_at: string } | undefined;

  const brandId = input.brandId ?? existing?.brand_id ?? `brand_${crypto.randomUUID().replace(/-/g, '').slice(0, 20)}`;
  const createdAt = existing?.created_at ?? now;

  db.prepare(
    `INSERT INTO brand_dna
      (brand_id, project_id, brand_name, logo_asset_id, colors_json, fonts_json, brand_voice,
       description, target_market, approved_copy_json, forbidden_copy_json, visual_guidelines,
       provenance, completeness, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(brand_id) DO UPDATE SET
       brand_name = excluded.brand_name,
       logo_asset_id = excluded.logo_asset_id,
       colors_json = excluded.colors_json,
       fonts_json = excluded.fonts_json,
       brand_voice = excluded.brand_voice,
       description = excluded.description,
       target_market = excluded.target_market,
       approved_copy_json = excluded.approved_copy_json,
       forbidden_copy_json = excluded.forbidden_copy_json,
       visual_guidelines = excluded.visual_guidelines,
       provenance = excluded.provenance,
       completeness = excluded.completeness,
       updated_at = excluded.updated_at`,
  ).run(
    brandId,
    input.projectId,
    input.brandName,
    input.logoAssetId ?? null,
    JSON.stringify(input.colors ?? []),
    JSON.stringify(input.fonts ?? []),
    input.brandVoice ?? null,
    input.description ?? null,
    input.targetMarket ?? null,
    JSON.stringify(input.approvedCopy ?? []),
    JSON.stringify(input.forbiddenCopy ?? []),
    input.visualGuidelines ?? null,
    input.provenance ?? 'USER_SUPPLIED',
    0,
    createdAt,
    now,
  );

  const saved = getBrandDna(db, input.projectId);
  if (!saved) throw new Error('Brand DNA 写入后读取失败');
  db.prepare('UPDATE brand_dna SET completeness = ? WHERE brand_id = ?').run(saved.completeness, saved.brandId);
  return { ...saved, completeness: saved.completeness };
}
