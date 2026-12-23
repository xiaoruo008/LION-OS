/**
 * 镜头来源分流器 —— 通用内容工厂核心能力。
 *
 * 将每个分镜明确归类为：
 *   AI_GENERATED    适合 AI 生成（背景、抽象画面、无需真实产品的场景）
 *   CUSTOMER_SHOOT  必须真实拍摄（真实产品特写、材质/结构证明、人手持握）
 *   EXISTING_ASSET  使用客户已有素材（已验证产品图、Logo、历史素材）
 *
 * 不做行业假设；任何行业共用同一套规则 + 显式人工覆盖。
 * 分类只是建议，不自动升级为 VERIFIED；人工决策写入 human_decision Authority。
 */

export type ShotSource = 'AI_GENERATED' | 'CUSTOMER_SHOOT' | 'EXISTING_ASSET';

export interface ShotForClassification {
  readonly shotId: string;
  readonly description: string;
  readonly purpose?: string | undefined;
  readonly hasCustomerAsset?: boolean | undefined;
  readonly assetId?: string | undefined;
}

export interface ClassifiedShot {
  readonly shotId: string;
  readonly source: ShotSource;
  readonly reason: string;
  readonly confidence: 'HIGH' | 'MEDIUM' | 'LOW';
  readonly requiresHuman: boolean;
}

// 规则按优先级排列；命中多条时取第一个（显式人工覆盖始终最高）。
const RULES: ReadonlyArray<{
  source: ShotSource;
  confidence: ClassifiedShot['confidence'];
  reason: string;
  test: (s: ShotForClassification) => boolean;
}> = [
  {
    source: 'EXISTING_ASSET',
    confidence: 'HIGH',
    reason: '存在已关联的客户素材，优先复用已验证原件',
    test: (s) => Boolean(s.hasCustomerAsset || s.assetId),
  },
  {
    source: 'CUSTOMER_SHOOT',
    confidence: 'HIGH',
    reason: '涉及真实产品结构/材质/配件/认证/Logo 特写，AI 重绘会改变事实',
    test: (s) => /材质|结构|配件|接口|认证|标签|铭牌|logo|商标|包装|尺寸|刻度|real|authentic|detail/i.test(
      `${s.description} ${s.purpose ?? ''}`,
    ),
  },
  {
    source: 'CUSTOMER_SHOOT',
    confidence: 'MEDIUM',
    reason: '涉及人手真实握持或使用场景，需真实拍摄以避免物理失真',
    test: (s) => /手持|握持|试用|使用|对比|安装|佩戴|试穿|hold|hand|wear|use|unbox/i.test(
      `${s.description} ${s.purpose ?? ''}`,
    ),
  },
  {
    source: 'AI_GENERATED',
    confidence: 'MEDIUM',
    reason: '抽象/氛围/背景画面，不含必须保持的商品事实',
    test: (s) => /背景|氛围|抽象|天空|光效|粒子|纹理|转场|空镜|abstract|sky|particle|gradient|b-roll/i.test(
      `${s.description} ${s.purpose ?? ''}`,
    ),
  },
];

export function classifyShot(shot: ShotForClassification): ClassifiedShot {
  for (const rule of RULES) {
    if (rule.test(shot)) {
      return {
        shotId: shot.shotId,
        source: rule.source,
        reason: rule.reason,
        confidence: rule.confidence,
        requiresHuman: rule.confidence === 'LOW',
      };
    }
  }
  return {
    shotId: shot.shotId,
    source: 'AI_GENERATED',
    reason: '未命中真实产品/已有素材规则，默认按 AI 生成处理；需人工确认',
    confidence: 'LOW',
    requiresHuman: true,
  };
}

export function classifyShots(shots: readonly ShotForClassification[]): readonly ClassifiedShot[] {
  return shots.map(classifyShot);
}

export interface ShotPlanSummary {
  readonly total: number;
  readonly bySource: Readonly<Record<ShotSource, number>>;
  readonly needsHuman: number;
}

export function summarizeShotPlan(shots: readonly ClassifiedShot[]): ShotPlanSummary {
  const bySource: Record<ShotSource, number> = {
    AI_GENERATED: 0,
    CUSTOMER_SHOOT: 0,
    EXISTING_ASSET: 0,
  };
  let needsHuman = 0;
  for (const s of shots) {
    bySource[s.source] += 1;
    if (s.requiresHuman) needsHuman += 1;
  }
  return { total: shots.length, bySource, needsHuman };
}
