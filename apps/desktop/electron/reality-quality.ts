/**
 * PHASE5 真实世界质量检查契约 —— 瑕疵理论的工程化落地。
 *
 * 原则：Preserve Reality. Learn from Imperfection.
 * - 真实产品事实不能为画面好看而更改。
 * - 产品通用事实与单件样品差异分开保存。
 * - AI 推断不能自动升级为 VERIFIED。
 * - 禁止 AI 擅自增加不存在的功能/认证/销量/评论/材质/参数/品牌声明。
 *
 * 本模块只定义检查维度与判定规则，不伪造检查结果；实际检查由 qa.ts / 人工审核执行。
 */

import type { KnowledgeType } from '@lion-os/core';

export type QualityDimension =
  | 'shape' | 'proportion' | 'color' | 'material' | 'structure' | 'accessory' | 'keyFeature';

export interface QualityDimensionDef {
  readonly dimension: QualityDimension;
  readonly label: string;
  readonly check: string;
}

/** 七个必须对照原始商品事实的维度。 */
export const QUALITY_DIMENSIONS: readonly QualityDimensionDef[] = [
  { dimension: 'shape', label: '形状', check: '生成结果外形轮廓是否与原始商品事实一致' },
  { dimension: 'proportion', label: '比例', check: '各部件相对尺寸比例是否被 AI 改写' },
  { dimension: 'color', label: '颜色', check: '颜色是否与实测参考图一致（不允许为美观改色）' },
  { dimension: 'material', label: '材质', check: '表面材质/纹理是否被更改' },
  { dimension: 'structure', label: '结构', check: '部件数量与连接方式是否一致（如两轮不得变三轮）' },
  { dimension: 'accessory', label: '配件', check: '是否擅自增加或删除配件' },
  { dimension: 'keyFeature', label: '关键特征', check: 'Logo/铭牌/关键识别特征是否被重绘或丢失' },
] as const;

export interface DeviationFinding {
  readonly dimension: QualityDimension;
  readonly knowledgeType: KnowledgeType;
  readonly observed: string;
  readonly expected: string;
  readonly status: 'INFERRED' | 'PENDING_VERIFICATION' | 'VERIFIED';
  readonly evidenceRef: string;
}

/** 禁止 AI 擅自新增的声明类型（出现即 FORBID）。 */
export const FORBIDDEN_AUTO_CLAIMS: readonly string[] = [
  '功能', '认证', '销量', '评论', '材质声明', '参数', '品牌声明',
] as const;

/** 差异分类判定：不知道就归 CAPTURE_ARTIFACT / AI_REALITY_DEVIATION 并标 INFERRED，不冒充 VERIFIED。 */
export function classifyDeviation(input: {
  readonly dimension: QualityDimension;
  readonly observed: string;
  readonly expected: string;
  readonly source: 'REAL_SPECIMEN' | 'GENERATED_IMAGE' | 'GENERATED_VIDEO' | 'CAPTURE';
  readonly evidenceRef: string;
}): DeviationFinding {
  let knowledgeType: KnowledgeType;
  if (input.source === 'GENERATED_IMAGE' || input.source === 'GENERATED_VIDEO') {
    knowledgeType = 'AI_REALITY_DEVIATION';
  } else if (input.source === 'CAPTURE') {
    knowledgeType = 'CAPTURE_ARTIFACT';
  } else {
    knowledgeType = 'PRODUCT_VARIATION';
  }
  return {
    dimension: input.dimension,
    knowledgeType,
    observed: input.observed,
    expected: input.expected,
    status: 'INFERRED',
    evidenceRef: input.evidenceRef,
  };
}

/** 周易工程解释（非用户原话；历史检索未找到原始定义，按任务书授权采用工程解释）。 */
export const YIJING_ENGINEERING_INTERPRETATION = {
  source: 'ENGINEERING_INTERPRETATION_NOT_USER_QUOTE',
  note: '历史对话检索 0 结果、项目记忆无原话；以下为工程解释，不自称理解用户原话',
  dimensions: {
    变易: '平台趋势、用户偏好、内容形式、创意策略持续变化，系统持续观察与调整',
    不易: '客户产品事实、真实素材、版权规则、数据隔离和质量底线不可随意改变',
    简易: '把复杂内容生产转成简单、稳定、可复用的工作流',
  },
} as const;
