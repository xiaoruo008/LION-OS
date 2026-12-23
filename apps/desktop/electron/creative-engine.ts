/**
 * Creative Engine —— 创作 Brief、图片工作流、视频工作流、镜头级任务、成本台账。
 *
 * 硬规则：
 * - Brief 用确定性规则从 Product DNA / Brand DNA / 参考镜头分析推导，**不依赖 LLM**。
 *   这样即使没有任何 Provider 凭证，也能产出可核对的创作方案 —— 而不是干等模型。
 * - 每一步都带真实状态。没执行就是 SKIPPED/BLOCKED，并写清原因。
 *   绝不把「代码路径存在」写成「能力已具备」。
 * - 商品事实（结构/材质/颜色/Logo）归入 KEEP，永不由 AI 重绘。
 */

import crypto from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { resolveProductDna, getBrandDna, type BrandDna, type ProductDna } from './creative-dna.ts';
import { listEditTemplates, type EditTemplate } from './timeline-otio.ts';

export type StepStatus = 'EXECUTED' | 'SKIPPED' | 'BLOCKED' | 'PENDING';

export interface WorkflowStep {
  readonly idx: number;
  readonly name: string;
  readonly status: StepStatus;
  readonly detail: string;
  /** 产物或证据的位置。没有就是 null。 */
  readonly artifact: string | null;
}

export interface BriefElement {
  readonly kind: 'KEEP' | 'BORROW' | 'REPLACE' | 'FORBID';
  readonly item: string;
  readonly reason: string;
}

export interface CreativeBrief {
  readonly briefId: string;
  readonly projectId: string;
  readonly workflowType: 'IMAGE' | 'VIDEO';
  readonly refAnalysisId: string | null;
  readonly skuId: string | null;
  readonly brandId: string | null;
  readonly objective: string;
  readonly elements: readonly BriefElement[];
  readonly promptSkeleton: string;
  readonly promptVariables: Readonly<Record<string, string>>;
  readonly qcCriteria: readonly string[];
  readonly generator: 'DETERMINISTIC';
  readonly createdAt: string;
  /** 生成 brief 时已知的缺口，直接来自 DNA 层，不做修饰。 */
  readonly inputGaps: readonly string[];
}

export interface RefShotSummary {
  readonly shotId: string;
  readonly idx: number;
  readonly startMs: number;
  readonly endMs: number;
  readonly shotType: string | null;
  readonly cameraMotion: string | null;
  readonly onScreenText: string | null;
  readonly hookRole: string | null;
  readonly transition: string | null;
}

export interface RefAnalysisSummary {
  readonly analysisId: string;
  readonly refId: string;
  readonly modelId: string;
  readonly durationMs: number;
  readonly shotCount: number;
  readonly hookText: string | null;
  readonly shots: readonly RefShotSummary[];
}

export function getAnalysisSummary(db: DatabaseSync, analysisId: string): RefAnalysisSummary | null {
  const a = db.prepare('SELECT * FROM reference_analysis WHERE analysis_id = ?').get(analysisId) as
    | Record<string, unknown>
    | undefined;
  if (!a) return null;
  const shots = db
    .prepare('SELECT * FROM reference_shot WHERE analysis_id = ? ORDER BY idx')
    .all(analysisId) as Record<string, unknown>[];
  return {
    analysisId: String(a['analysis_id']),
    refId: String(a['ref_id']),
    modelId: String(a['model_id']),
    durationMs: Number(a['duration_ms'] ?? 0),
    shotCount: Number(a['shot_count'] ?? shots.length),
    hookText: (a['hook_text'] as string | null) ?? null,
    shots: shots.map((s) => ({
      shotId: String(s['shot_id']),
      idx: Number(s['idx']),
      startMs: Number(s['start_ms']),
      endMs: Number(s['end_ms']),
      shotType: (s['shot_type'] as string | null) ?? null,
      cameraMotion: (s['camera_motion'] as string | null) ?? null,
      onScreenText: (s['on_screen_text'] as string | null) ?? null,
      hookRole: (s['hook_role'] as string | null) ?? null,
      transition: (s['transition'] as string | null) ?? null,
    })),
  };
}

export function latestAnalysisForProject(db: DatabaseSync, projectId: string): RefAnalysisSummary | null {
  const row = db
    .prepare(
      `SELECT a.analysis_id FROM reference_analysis a
       JOIN reference_video r ON r.ref_id = a.ref_id
       WHERE r.project_id = ?
       ORDER BY a.created_at DESC LIMIT 1`,
    )
    .get(projectId) as { analysis_id?: string } | undefined;
  return row?.analysis_id ? getAnalysisSummary(db, row.analysis_id) : null;
}

/**
 * 构造创作 Brief。
 *
 * 分区逻辑（§7.2 / §8）：
 * - KEEP：产品结构/材质/颜色/Logo/品牌名/禁用词 —— 必须来自真实资产
 * - BORROW：构图、镜头顺序、时长节奏、运镜、转场、字幕位置 —— 可借鉴视觉表达
 * - REPLACE：模特、场景、道具、文案 —— 必须换成本品牌的
 * - FORBID：竞品 Logo/商标、肖像权未授权素材、禁用claim、复制竞品原文案
 */
export function buildCreativeBrief(
  db: DatabaseSync,
  input: {
    projectId: string;
    workflowType: 'IMAGE' | 'VIDEO';
    refAnalysisId?: string | null;
    objective?: string;
  },
  now: string,
): CreativeBrief {
  const product = resolveProductDna(db, input.projectId);
  const brand = getBrandDna(db, input.projectId);
  const analysis = input.refAnalysisId
    ? getAnalysisSummary(db, input.refAnalysisId)
    : latestAnalysisForProject(db, input.projectId);

  const elements: BriefElement[] = [];
  const gaps: string[] = [];

  if (!product) gaps.push('缺少 Product DNA：无法确定必须保持的商品事实');
  if (!brand) gaps.push('缺少 Brand DNA：Logo 与品牌文案无法绑定');

  // KEEP —— 商品事实
  if (product) {
    elements.push({ kind: 'KEEP', item: `商品结构：${product.structure ?? '未提供（缺口）'}`, reason: 'AI 重绘会改变产品结构，属禁止项' });
    elements.push({
      kind: 'KEEP',
      item: `材质：${product.materials.length > 0 ? product.materials.join('/') : '未提供（缺口）'}`,
      reason: '材质错误直接影响可信度与退货率',
    });
    elements.push({
      kind: 'KEEP',
      item: `颜色：${product.colors.length > 0 ? product.colors.join('/') : '以 referenceImages 实测色为准'}`,
      reason: '颜色偏差是电商图最常见投诉',
    });
    for (const img of product.referenceImages.slice(0, 6)) {
      elements.push({ kind: 'KEEP', item: `产品图 ${img.role ?? '?'} (${img.assetId})`, reason: '生成时必须作为产品参考输入' });
    }
    if (product.forbiddenClaims.length > 0) {
      elements.push({
        kind: 'FORBID',
        item: `禁用 claim：${product.forbiddenClaims.join(' / ')}`,
        reason: '来自 Product Truth，写入即违规',
      });
    }
    gaps.push(...product.gaps);
  }

  // KEEP —— 品牌事实
  if (brand) {
    elements.push({
      kind: 'KEEP',
      item: `品牌 Logo：${brand.logoAssetId ?? '未提供（缺口）'}`,
      reason: 'Logo 必须使用原始资产，不允许图像模型重绘',
    });
    elements.push({ kind: 'KEEP', item: `品牌名：${brand.brandName}`, reason: '品牌名不得由模型自由拼写' });
    if (brand.forbiddenCopy.length > 0) {
      elements.push({ kind: 'FORBID', item: `品牌禁用文案：${brand.forbiddenCopy.join(' / ')}`, reason: '品牌合规要求' });
    }
    gaps.push(...brand.gaps);
  }

  // BORROW / REPLACE —— 来自参考分析
  if (analysis && analysis.shots.length > 0) {
    const hookShot = analysis.shots.find((s) => s.hookRole !== null) ?? analysis.shots[0];
    if (hookShot) {
      elements.push({
        kind: 'BORROW',
        item: `Hook 节奏：${hookShot.startMs}–${hookShot.endMs}ms（${hookShot.shotType ?? '未标注'}）`,
        reason: '开场结构是最值得复用的部分',
      });
    }
    const motions = [...new Set(analysis.shots.map((s) => s.cameraMotion).filter((m): m is string => Boolean(m)))];
    if (motions.length > 0) {
      elements.push({ kind: 'BORROW', item: `运镜：${motions.join(' / ')}`, reason: '运镜可跨产品复用' });
    }
    const transitions = [...new Set(analysis.shots.map((s) => s.transition).filter((m): m is string => Boolean(m)))];
    if (transitions.length > 0) {
      elements.push({ kind: 'BORROW', item: `转场：${transitions.join(' / ')}`, reason: '节奏感来源' });
    }
    elements.push({
      kind: 'BORROW',
      item: `镜头数与总时长：${analysis.shotCount} 镜 / ${Math.round(analysis.durationMs / 1000)}s`,
      reason: '结构比例可直接套用',
    });
    elements.push({ kind: 'REPLACE', item: '模特 / 出镜人', reason: '竞品人物涉及肖像权，必须替换' });
    elements.push({ kind: 'REPLACE', item: '场景与环境道具', reason: '场景可重构，不属于商品事实' });
    elements.push({ kind: 'REPLACE', item: '全部文案与旁白', reason: '禁止复制竞品原文案' });
    elements.push({ kind: 'FORBID', item: '竞品 Logo / 商标 / 品牌名', reason: '商标侵权' });
    elements.push({ kind: 'FORBID', item: '未授权肖像与音乐', reason: '版权与肖像权' });
  } else {
    gaps.push('缺少参考分析：无法借鉴对标结构，只能按模板生成');
  }

  const keepItems = elements.filter((e) => e.kind === 'KEEP').map((e) => e.item);
  const borrowItems = elements.filter((e) => e.kind === 'BORROW').map((e) => e.item);
  const forbidItems = elements.filter((e) => e.kind === 'FORBID').map((e) => e.item);

  const promptSkeleton =
    input.workflowType === 'IMAGE'
      ? [
          'Subject: {productName} ({category}) — 严格按产品参考图还原结构、材质、颜色。',
          'Brand: {brandName} — Logo 使用原始资产贴入，不重绘。',
          'Composition: {borrowedComposition}',
          'Scene: {sceneReplacement}（可重构，不含竞品元素）',
          'Lighting: {lighting}',
          'Text overlay: {copyBlocks}（文案由品牌提供，不生成品牌名）',
          'NEGATIVE: {forbidden}',
        ].join('\n')
      : [
          'Shot {shotIdx}/{shotTotal} ({startMs}-{endMs}ms, {shotType}).',
          'Product: {productName} — 产品参考图 @{productRefAssetId} 必须保持结构/材质/颜色一致。',
          'Action: {shotAction}',
          'Camera: {cameraMotion}',
          'Brand: {brandName} — 出现 Logo 时用原始资产。',
          'No competitor logo, no unauthorized likeness. NEGATIVE: {forbidden}',
        ].join('\n');

  const promptVariables: Record<string, string> = {
    productName: product?.name ?? '（缺 Product DNA）',
    category: product?.category ?? '（缺）',
    brandName: brand?.brandName ?? '（缺 Brand DNA）',
    borrowedComposition: borrowItems[0] ?? '（无参考分析，按模板默认构图）',
    sceneReplacement: '按品牌调性重构场景（模特与道具替换）',
    lighting: '主光 + 一个重点高光，保持与产品图一致的色温',
    copyBlocks: brand?.approvedCopy.length ? brand.approvedCopy.join(' | ') : '（品牌文案未提供）',
    forbidden: forbidItems.join('; ') || '（未定义）',
    shotTotal: String(analysis?.shotCount ?? 0),
    productRefAssetId: product?.referenceImages[0]?.assetId ?? '（无）',
  };

  const qcCriteria: string[] = [
    '产品结构与参考图一致（形态/接缝/零件位置）',
    '产品颜色与参考图一致（ΔE 可测）',
    'Logo 来自原始资产，无重绘痕迹',
    '品牌名拼写正确',
    '文案与品牌 approvedCopy 一致，无禁用 claim',
    '输出尺寸与格式符合渠道规范',
    '无生成伪影（多余手指/文字乱码/结构融合）',
    '模特与产品比例真实',
  ];
  if (input.workflowType === 'VIDEO') {
    qcCriteria.push('镜头时长与计划偏差 ≤ 15%', '音画同步，字幕时间戳覆盖全片', '总时长符合平台上限');
  }

  const briefId = `brief_${crypto.randomUUID().replace(/-/g, '').slice(0, 20)}`;
  const objective =
    input.objective ??
    (input.workflowType === 'IMAGE'
      ? `用 ${product?.name ?? '自有商品'} 复刻对标 A+ 图文结构，产出本品牌 A+ 图`
      : `用 ${product?.name ?? '自有商品'} 复刻对标短视频结构，产出本品牌营销视频`);

  const uniqGaps = [...new Set(gaps)];

  db.prepare(
    `INSERT INTO creative_brief
      (brief_id, project_id, workflow_type, ref_analysis_id, sku_id, brand_id, objective,
       keep_json, borrow_json, replace_json, forbid_json, prompt_skeleton, prompt_variables_json,
       qc_criteria_json, generator, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'DETERMINISTIC', ?)`,
  ).run(
    briefId,
    input.projectId,
    input.workflowType,
    analysis?.analysisId ?? null,
    product?.skuId ?? null,
    brand?.brandId ?? null,
    objective,
    JSON.stringify(elements.filter((e) => e.kind === 'KEEP')),
    JSON.stringify(elements.filter((e) => e.kind === 'BORROW')),
    JSON.stringify(elements.filter((e) => e.kind === 'REPLACE')),
    JSON.stringify(elements.filter((e) => e.kind === 'FORBID')),
    promptSkeleton,
    JSON.stringify(promptVariables),
    JSON.stringify(qcCriteria),
    now,
  );

  return {
    briefId,
    projectId: input.projectId,
    workflowType: input.workflowType,
    refAnalysisId: analysis?.analysisId ?? null,
    skuId: product?.skuId ?? null,
    brandId: brand?.brandId ?? null,
    objective,
    elements,
    promptSkeleton,
    promptVariables,
    qcCriteria,
    generator: 'DETERMINISTIC',
    createdAt: now,
    inputGaps: uniqGaps,
  };
}

// ─── 工作流 ────────────────────────────────────────────────────────────────

export interface WorkflowPreflight {
  readonly canProduce: boolean;
  readonly blockers: readonly string[];
  readonly warnings: readonly string[];
  readonly product: ProductDna | null;
  readonly brand: BrandDna | null;
  readonly analysis: RefAnalysisSummary | null;
}

/**
 * 生产前置检查。
 *
 * 判定口径：要真正产出可交付给客户的图/片，必须同时具备
 * 商品事实（结构+材质+颜色+参考图）、品牌资产（Logo）、参考结构、可用图像/视频 Provider。
 * 缺任何一项都返回 canProduce=false 并列出缺口 —— 不用"部分完成"含糊过去。
 */
export function preflight(
  db: DatabaseSync,
  input: { projectId: string; workflowType: 'IMAGE' | 'VIDEO'; refAnalysisId?: string | null },
): WorkflowPreflight {
  const product = resolveProductDna(db, input.projectId);
  const brand = getBrandDna(db, input.projectId);
  const analysis = input.refAnalysisId
    ? getAnalysisSummary(db, input.refAnalysisId)
    : latestAnalysisForProject(db, input.projectId);

  const blockers: string[] = [];
  const warnings: string[] = [];

  if (!product) blockers.push('缺少 Product DNA（product_truth 无该项目的记录）');
  else {
    if (!product.structure && product.materials.length === 0) {
      blockers.push('商品结构与材质均未登记：无法约束"产品不被改变"');
    }
    if (product.referenceImages.length === 0) blockers.push('缺少带 role 的商品参考图');
    if (!product.verified) warnings.push('商品事实 verified=0，尚未人工核验');
  }
  if (!brand) blockers.push('缺少 Brand DNA（无 Logo 资产与品牌文案）');
  else if (!brand.logoAssetId) blockers.push('Brand DNA 缺原始 Logo 资产');
  if (!analysis) warnings.push('无参考分析：结构只能按模板生成，不能声称"复刻对标"');

  return {
    canProduce: blockers.length === 0,
    blockers,
    warnings,
    product,
    brand,
    analysis,
  };
}

export interface ProductionTask {
  readonly taskId: string;
  readonly projectId: string;
  readonly workflowType: string;
  readonly skuId: string | null;
  readonly brandId: string | null;
  readonly refAnalysisId: string | null;
  readonly briefId: string | null;
  readonly providerId: string | null;
  readonly modelId: string | null;
  readonly promptVersion: string | null;
  readonly toolVersion: string | null;
  readonly state: string;
  readonly attempts: number;
  readonly rejected: readonly string[];
  readonly acceptedAssetId: string | null;
  readonly acceptedExportId: string | null;
  readonly generationCost: number | null;
  readonly processingCost: number | null;
  readonly humanTimeMin: number | null;
  readonly finalStatus: string;
  readonly customerFeedback: string | null;
  readonly marketingOutcome: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface ProductionShot {
  readonly shotId: string;
  readonly taskId: string;
  readonly idx: number;
  readonly startMs: number;
  readonly endMs: number;
  readonly purpose: string | null;
  readonly prompt: string | null;
  readonly refAssetIds: readonly string[];
  readonly providerId: string | null;
  readonly modelId: string | null;
  readonly providerTaskId: string | null;
  readonly state: string;
  readonly attempts: number;
  readonly outputAssetId: string | null;
  readonly qaId: string | null;
  readonly error: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
}

function mapTask(r: Record<string, unknown>): ProductionTask {
  const parseArr = (v: unknown): string[] => {
    try {
      const p = JSON.parse(String(v ?? '[]')) as unknown;
      return Array.isArray(p) ? p.map((x) => String(x)) : [];
    } catch {
      return [];
    }
  };
  return {
    taskId: String(r['task_id']),
    projectId: String(r['project_id']),
    workflowType: String(r['workflow_type']),
    skuId: (r['sku_id'] as string | null) ?? null,
    brandId: (r['brand_id'] as string | null) ?? null,
    refAnalysisId: (r['ref_analysis_id'] as string | null) ?? null,
    briefId: (r['brief_id'] as string | null) ?? null,
    providerId: (r['provider_id'] as string | null) ?? null,
    modelId: (r['model_id'] as string | null) ?? null,
    promptVersion: (r['prompt_version'] as string | null) ?? null,
    toolVersion: (r['tool_version'] as string | null) ?? null,
    state: String(r['state']),
    attempts: Number(r['attempts'] ?? 0),
    rejected: parseArr(r['rejected_json']),
    acceptedAssetId: (r['accepted_asset_id'] as string | null) ?? null,
    acceptedExportId: (r['accepted_export_id'] as string | null) ?? null,
    generationCost: r['generation_cost'] === null ? null : Number(r['generation_cost']),
    processingCost: r['processing_cost'] === null ? null : Number(r['processing_cost']),
    humanTimeMin: r['human_time_min'] === null ? null : Number(r['human_time_min']),
    finalStatus: String(r['final_status']),
    customerFeedback: (r['customer_feedback'] as string | null) ?? null,
    marketingOutcome: (r['marketing_outcome'] as string | null) ?? null,
    createdAt: String(r['created_at']),
    updatedAt: String(r['updated_at']),
  };
}

function mapShot(r: Record<string, unknown>): ProductionShot {
  let refs: string[] = [];
  try {
    const p = JSON.parse(String(r['ref_asset_ids_json'] ?? '[]')) as unknown;
    refs = Array.isArray(p) ? p.map((x) => String(x)) : [];
  } catch {
    refs = [];
  }
  return {
    shotId: String(r['shot_id']),
    taskId: String(r['task_id']),
    idx: Number(r['idx']),
    startMs: Number(r['start_ms']),
    endMs: Number(r['end_ms']),
    purpose: (r['purpose'] as string | null) ?? null,
    prompt: (r['prompt'] as string | null) ?? null,
    refAssetIds: refs,
    providerId: (r['provider_id'] as string | null) ?? null,
    modelId: (r['model_id'] as string | null) ?? null,
    providerTaskId: (r['provider_task_id'] as string | null) ?? null,
    state: String(r['state']),
    attempts: Number(r['attempts'] ?? 0),
    outputAssetId: (r['output_asset_id'] as string | null) ?? null,
    qaId: (r['qa_id'] as string | null) ?? null,
    error: (r['error'] as string | null) ?? null,
    createdAt: String(r['created_at']),
    updatedAt: String(r['updated_at']),
  };
}

export function getProductionTask(db: DatabaseSync, taskId: string): ProductionTask | null {
  const r = db.prepare('SELECT * FROM production_task WHERE task_id = ?').get(taskId) as
    | Record<string, unknown>
    | undefined;
  return r ? mapTask(r) : null;
}

export function listProductionTasks(db: DatabaseSync, projectId: string): ProductionTask[] {
  const rows = db
    .prepare('SELECT * FROM production_task WHERE project_id = ? ORDER BY created_at DESC')
    .all(projectId) as Record<string, unknown>[];
  return rows.map(mapTask);
}

export function listShots(db: DatabaseSync, taskId: string): ProductionShot[] {
  const rows = db.prepare('SELECT * FROM production_shot WHERE task_id = ? ORDER BY idx').all(taskId) as Record<
    string,
    unknown
  >[];
  return rows.map(mapShot);
}

export interface CreateTaskResult {
  readonly ok: boolean;
  readonly task: ProductionTask | null;
  readonly brief: CreativeBrief | null;
  readonly steps: readonly WorkflowStep[];
  readonly shots: readonly ProductionShot[];
  readonly blockers: readonly string[];
}

/**
 * 建立生产任务。
 *
 * 这里**不**调用任何付费 Provider。它做的是：
 * 1) 前置检查 2) 生成 Brief 3) 按模板/参考分析切出镜头计划 4) 落库，状态 PLANNED/BLOCKED。
 * 真正的生成由调用方在拿到凭证与预算批准后逐镜头触发。
 */
export function createProductionTask(
  db: DatabaseSync,
  input: {
    projectId: string;
    workflowType: 'IMAGE' | 'VIDEO';
    refAnalysisId?: string | null;
    objective?: string;
    templateId?: string | null;
    width?: number;
    height?: number;
    fps?: number;
  },
  now: string,
): CreateTaskResult {
  const pf = preflight(db, {
    projectId: input.projectId,
    workflowType: input.workflowType,
    refAnalysisId: input.refAnalysisId ?? null,
  });

  const steps: WorkflowStep[] = [];
  let i = 0;
  const push = (name: string, status: StepStatus, detail: string, artifact: string | null = null): void => {
    steps.push({ idx: i++, name, status, detail, artifact });
  };

  if (!pf.product) {
    push('load_product_dna', 'BLOCKED', '缺少 Product DNA，无法继续', null);
    return { ok: false, task: null, brief: null, steps, shots: [], blockers: pf.blockers };
  }
  push('load_product_dna', 'EXECUTED', `${pf.product.skuCode} completeness=${pf.product.completeness}`, pf.product.skuId);
  if (pf.brand) push('load_brand_dna', 'EXECUTED', `${pf.brand.brandName} completeness=${pf.brand.completeness}`, pf.brand.brandId);
  else push('load_brand_dna', 'BLOCKED', '缺少 Brand DNA：Logo 与品牌文案无法绑定', null);

  const briefIn: {
    projectId: string;
    workflowType: 'IMAGE' | 'VIDEO';
    refAnalysisId?: string | null;
    objective?: string;
  } = {
    projectId: input.projectId,
    workflowType: input.workflowType,
    refAnalysisId: input.refAnalysisId ?? null,
  };
  if (input.objective !== undefined) briefIn.objective = input.objective;
  const brief = buildCreativeBrief(db, briefIn, now);
  push(
    'build_brief',
    'EXECUTED',
    `KEEP ${brief.elements.filter((e) => e.kind === 'KEEP').length} / BORROW ${brief.elements.filter((e) => e.kind === 'BORROW').length} / REPLACE ${brief.elements.filter((e) => e.kind === 'REPLACE').length} / FORBID ${brief.elements.filter((e) => e.kind === 'FORBID').length}`,
    brief.briefId,
  );

  if (pf.analysis) {
    push('bind_reference_structure', 'EXECUTED', `${pf.analysis.shotCount} 镜 / ${pf.analysis.durationMs}ms（model=${pf.analysis.modelId}）`, pf.analysis.analysisId);
  } else {
    push('bind_reference_structure', 'SKIPPED', '无参考分析可用，改用模板结构', null);
  }

  // 镜头计划：优先参考分析，其次模板
  let plan: { idx: number; startMs: number; endMs: number; purpose: string; shotType: string }[] = [];
  if (input.workflowType === 'VIDEO') {
    if (pf.analysis && pf.analysis.shots.length > 0) {
      plan = pf.analysis.shots.map((s, idx2) => ({
        idx: idx2,
        startMs: s.startMs,
        endMs: s.endMs,
        purpose: s.hookRole ?? s.shotType ?? `shot ${idx2 + 1}`,
        shotType: s.shotType ?? 'UNKNOWN',
      }));
      push('plan_shots', 'EXECUTED', `从参考分析派生 ${plan.length} 个镜头（时长沿用对标）`, null);
    } else {
      const templates = listEditTemplates(db).filter((t) => t.workflowType === 'VIDEO');
      const tpl: EditTemplate | undefined = input.templateId
        ? templates.find((t) => t.templateId === input.templateId)
        : templates[0];
      if (tpl) {
        let cursor = 0;
        plan = tpl.shotStructure.map((s) => {
          const start = cursor;
          cursor += s.durationMs;
          return { idx: s.idx, startMs: start, endMs: cursor, purpose: s.purpose, shotType: s.shotType };
        });
        push('plan_shots', 'EXECUTED', `按模板 ${tpl.name}@${tpl.version} 生成 ${plan.length} 个镜头`, tpl.templateId);
      } else {
        push('plan_shots', 'BLOCKED', '既无参考分析也无可用视频模板', null);
      }
    }
  } else {
    push('plan_image_modules', 'EXECUTED', input.workflowType === 'IMAGE' ? '图像工作流按 A+ 模块清单执行' : '', null);
  }

  const taskId = `ptask_${crypto.randomUUID().replace(/-/g, '').slice(0, 20)}`;
  const state = pf.canProduce ? 'PLANNED' : 'BLOCKED';
  db.prepare(
    `INSERT INTO production_task
      (task_id, project_id, workflow_type, sku_id, brand_id, ref_analysis_id, brief_id,
       provider_id, model_id, prompt_version, tool_version, state, attempts, rejected_json,
       accepted_asset_id, accepted_export_id, generation_cost, processing_cost, human_time_min,
       final_status, customer_feedback, marketing_outcome, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, NULL, NULL, 'prompt-v1', 'loop22-1', ?, 0, '[]', NULL, NULL, NULL, NULL, NULL, 'OPEN', NULL, NULL, ?, ?)`,
  ).run(
    taskId,
    input.projectId,
    input.workflowType,
    pf.product.skuId,
    pf.brand?.brandId ?? null,
    pf.analysis?.analysisId ?? null,
    brief.briefId,
    state,
    now,
    now,
  );

  const shots: ProductionShot[] = [];
  for (const s of plan) {
    const shotId = `pshot_${crypto.randomUUID().replace(/-/g, '').slice(0, 20)}`;
    const prompt = [
      `Shot ${s.idx + 1}/${plan.length} (${s.startMs}-${s.endMs}ms, ${s.shotType}).`,
      `Purpose: ${s.purpose}.`,
      `Product: ${pf.product.name} — 产品参考图 ${pf.product.referenceImages[0]?.assetId ?? '（无）'} 必须保持结构/材质/颜色一致。`,
      `Brand: ${pf.brand?.brandName ?? '（缺 Brand DNA）'} — Logo 用原始资产。`,
      `No competitor logo, no unauthorized likeness.`,
      `NEGATIVE: ${pf.product.forbiddenClaims.join('; ') || '（未定义）'}`,
    ].join(' ');
    const refs = pf.product.referenceImages.slice(0, 2).map((r) => r.assetId);
    db.prepare(
      `INSERT INTO production_shot
        (shot_id, task_id, idx, start_ms, end_ms, purpose, prompt, ref_asset_ids_json,
         provider_id, model_id, provider_task_id, state, attempts, output_asset_id, qa_id,
         error, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, NULL, ?, 0, NULL, NULL, NULL, ?, ?)`,
    ).run(
      shotId,
      taskId,
      s.idx,
      s.startMs,
      s.endMs,
      s.purpose,
      prompt,
      JSON.stringify(refs),
      pf.canProduce ? 'PLANNED' : 'BLOCKED',
      now,
      now,
    );
    shots.push({
      shotId,
      taskId,
      idx: s.idx,
      startMs: s.startMs,
      endMs: s.endMs,
      purpose: s.purpose,
      prompt,
      refAssetIds: refs,
      providerId: null,
      modelId: null,
      providerTaskId: null,
      state: pf.canProduce ? 'PLANNED' : 'BLOCKED',
      attempts: 0,
      outputAssetId: null,
      qaId: null,
      error: null,
      createdAt: now,
      updatedAt: now,
    });
  }

  push(
    'persist_task',
    'EXECUTED',
    `task=${taskId} state=${state} shots=${shots.length}`,
    taskId,
  );
  push(
    'provider_generation',
    pf.canProduce ? 'PENDING' : 'BLOCKED',
    pf.canProduce
      ? '等待逐镜头调用 Provider（需凭证 + 预算批准）'
      : `前置条件未满足：${pf.blockers.join('；')}`,
    null,
  );

  const task = getProductionTask(db, taskId);
  return { ok: true, task, brief, steps, shots, blockers: pf.blockers };
}

/** 记录镜头生成结果（成功或失败都写）。失败必须写 error，不允许静默。 */
export function recordShotResult(
  db: DatabaseSync,
  input: {
    shotId: string;
    state: 'GENERATED' | 'FAILED' | 'APPROVED' | 'REJECTED' | 'BLOCKED';
    providerTaskId?: string | null;
    outputAssetId?: string | null;
    qaId?: string | null;
    error?: string | null;
    /** LOOP25：把真正下发的 prompt 与 provider/model 钉在镜头上，保证可反向追溯。 */
    prompt?: string | null;
    providerId?: string | null;
    modelId?: string | null;
    purpose?: string | null;
  },
  now: string,
): ProductionShot {
  const row = db.prepare('SELECT * FROM production_shot WHERE shot_id = ?').get(input.shotId) as
    | Record<string, unknown>
    | undefined;
  if (!row) throw new Error(`镜头不存在：${input.shotId}`);
  const attempts = Number(row['attempts'] ?? 0) + (input.state === 'FAILED' || input.state === 'GENERATED' ? 1 : 0);
  db.prepare(
    `UPDATE production_shot
       SET state = ?, attempts = ?,
           provider_task_id = COALESCE(?, provider_task_id),
           output_asset_id = COALESCE(?, output_asset_id),
           qa_id = COALESCE(?, qa_id),
           prompt = COALESCE(?, prompt),
           provider_id = COALESCE(?, provider_id),
           model_id = COALESCE(?, model_id),
           purpose = COALESCE(?, purpose),
           error = ?, updated_at = ?
     WHERE shot_id = ?`,
  ).run(
    input.state,
    attempts,
    input.providerTaskId ?? null,
    input.outputAssetId ?? null,
    input.qaId ?? null,
    input.prompt ?? null,
    input.providerId ?? null,
    input.modelId ?? null,
    input.purpose ?? null,
    input.error ?? null,
    now,
    input.shotId,
  );
  const updated = db.prepare('SELECT * FROM production_shot WHERE shot_id = ?').get(input.shotId) as Record<
    string,
    unknown
  >;
  return mapShot(updated);
}

/** 任务级状态更新（含成本、废弃输出、人工时间、最终结论）。 */
export function updateTask(
  db: DatabaseSync,
  input: {
    taskId: string;
    state?: string;
    finalStatus?: string;
    generationCost?: number | null;
    processingCost?: number | null;
    humanTimeMin?: number | null;
    acceptedAssetId?: string | null;
    acceptedExportId?: string | null;
    rejectedNote?: string | null;
    customerFeedback?: string | null;
    marketingOutcome?: string | null;
  },
  now: string,
): ProductionTask {
  const current = getProductionTask(db, input.taskId);
  if (!current) throw new Error(`任务不存在：${input.taskId}`);
  const rejected = [...current.rejected];
  if (input.rejectedNote) rejected.push(input.rejectedNote);
  db.prepare(
    `UPDATE production_task SET
       state = ?, final_status = ?,
       generation_cost = ?, processing_cost = ?, human_time_min = ?,
       accepted_asset_id = COALESCE(?, accepted_asset_id),
       accepted_export_id = COALESCE(?, accepted_export_id),
       rejected_json = ?,
       customer_feedback = COALESCE(?, customer_feedback),
       marketing_outcome = COALESCE(?, marketing_outcome),
       updated_at = ?
     WHERE task_id = ?`,
  ).run(
    input.state ?? current.state,
    input.finalStatus ?? current.finalStatus,
    input.generationCost !== undefined ? input.generationCost : current.generationCost,
    input.processingCost !== undefined ? input.processingCost : current.processingCost,
    input.humanTimeMin !== undefined ? input.humanTimeMin : current.humanTimeMin,
    input.acceptedAssetId ?? null,
    input.acceptedExportId ?? null,
    JSON.stringify(rejected),
    input.customerFeedback ?? null,
    input.marketingOutcome ?? null,
    now,
    input.taskId,
  );
  const updated = getProductionTask(db, input.taskId);
  if (!updated) throw new Error('任务更新后读取失败');
  return updated;
}

// ─── 成本台账 ──────────────────────────────────────────────────────────────

export interface CostLine {
  readonly label: string;
  readonly value: number | null;
  readonly note: string;
}

export interface ProjectLedger {
  readonly projectId: string;
  readonly tasks: number;
  readonly tasksWithAcceptedOutput: number;
  readonly totalAttempts: number;
  readonly rejectedCount: number;
  readonly generationCost: number | null;
  readonly processingCost: number | null;
  readonly humanTimeMin: number | null;
  readonly costPerAccepted: number | null;
  readonly lines: readonly CostLine[];
  readonly notes: readonly string[];
}

/**
 * 成本台账。
 *
 * 关键口径（§9 / §13）：成本按「合格交付」摊。任何一项为 null 时，
 * costPerAccepted 必须为 null，不能用 0 冒充"免费"。
 */
export function computeLedger(db: DatabaseSync, projectId: string): ProjectLedger {
  const tasks = listProductionTasks(db, projectId);
  const accepted = tasks.filter((t) => t.acceptedAssetId !== null || t.acceptedExportId !== null);
  const sumOrNull = (values: (number | null)[]): number | null => {
    const real = values.filter((v): v is number => v !== null);
    if (real.length === 0) return null;
    if (real.length !== values.length) return null; // 有未知项时总额不可信
    return Math.round(real.reduce((a, b) => a + b, 0) * 100) / 100;
  };
  const genCost = sumOrNull(accepted.map((t) => t.generationCost));
  const procCost = sumOrNull(accepted.map((t) => t.processingCost));
  const humanMin = sumOrNull(accepted.map((t) => t.humanTimeMin));
  const totalCost = genCost === null || procCost === null ? null : genCost + procCost;
  const costPerAccepted =
    totalCost === null || accepted.length === 0 ? null : Math.round((totalCost / accepted.length) * 100) / 100;

  const notes: string[] = [];
  const unknownGen = accepted.filter((t) => t.generationCost === null).length;
  const unknownProc = accepted.filter((t) => t.processingCost === null).length;
  if (unknownGen > 0) notes.push(`${unknownGen} 个已验收任务的 generationCost 未登记 —— 总额与单价保持 null，不按 0 计算`);
  if (unknownProc > 0) notes.push(`${unknownProc} 个已验收任务的 processingCost 未登记`);
  if (accepted.length === 0) notes.push('尚无已验收产出，无法计算"每张/每条合格成本"');
  notes.push('本台账只统计 LION 侧登记的成本。Provider 侧真实账单需与供应商对账后回填。');

  const lines: CostLine[] = [
    { label: '任务总数', value: tasks.length, note: '含 BLOCKED / OPEN' },
    { label: '已验收产出数', value: accepted.length, note: 'acceptedAssetId 或 acceptedExportId 非空' },
    { label: '生成尝试次数', value: tasks.reduce((a, t) => a + t.attempts, 0), note: '含失败重试' },
    { label: '废弃输出数', value: tasks.reduce((a, t) => a + t.rejected.length, 0), note: 'rejected_json 条目数' },
    { label: '生成成本合计', value: genCost, note: '单位：USD，null=未登记' },
    { label: '处理成本合计', value: procCost, note: 'FFmpeg / 本地算力，单位：USD' },
    { label: '人工修改时间', value: humanMin, note: '单位：分钟' },
    { label: '每合格产出成本', value: costPerAccepted, note: '(生成+处理) / 已验收数' },
  ];

  return {
    projectId,
    tasks: tasks.length,
    tasksWithAcceptedOutput: accepted.length,
    totalAttempts: tasks.reduce((a, t) => a + t.attempts, 0),
    rejectedCount: tasks.reduce((a, t) => a + t.rejected.length, 0),
    generationCost: genCost,
    processingCost: procCost,
    humanTimeMin: humanMin,
    costPerAccepted,
    lines,
    notes,
  };
}

/** 素材血缘：记录 AI 产出 → 人工修改 → 交付的链路，防止原始素材被覆盖后断链。 */
export function addLineage(
  db: DatabaseSync,
  input: { childAssetId: string; parentAssetId?: string | null; relation: string; taskId?: string | null; note?: string | null },
  now: string,
): void {
  const id = `lin_${crypto.randomUUID().replace(/-/g, '').slice(0, 20)}`;
  db.prepare(
    `INSERT INTO asset_lineage (lineage_id, child_asset_id, parent_asset_id, relation, task_id, note, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  ).run(id, input.childAssetId, input.parentAssetId ?? null, input.relation, input.taskId ?? null, input.note ?? null, now);
}

export interface LineageEdge {
  readonly lineageId: string;
  readonly childAssetId: string;
  readonly parentAssetId: string | null;
  readonly relation: string;
  readonly taskId: string | null;
  readonly note: string | null;
  readonly createdAt: string;
}

export function listLineage(db: DatabaseSync, projectId: string): LineageEdge[] {
  const rows = db
    .prepare(
      `SELECT l.* FROM asset_lineage l
       JOIN asset a ON a.asset_id = l.child_asset_id
       WHERE a.project_id = ?
       ORDER BY l.created_at`,
    )
    .all(projectId) as Record<string, unknown>[];
  return rows.map((r) => ({
    lineageId: String(r['lineage_id']),
    childAssetId: String(r['child_asset_id']),
    parentAssetId: (r['parent_asset_id'] as string | null) ?? null,
    relation: String(r['relation']),
    taskId: (r['task_id'] as string | null) ?? null,
    note: (r['note'] as string | null) ?? null,
    createdAt: String(r['created_at']),
  }));
}
