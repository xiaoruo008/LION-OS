/**
 * LOOP-IMPERFECTION-01 · P4
 * Amazon 6 张详情图 + 4 张 A+ 的真实任务规划。
 *
 * 每个交付位都有：目的、卖点、所需证据、视觉方案、文案、质检项、资料状态。
 * 文案只用已验证事实；未知字段不会被写成商品事实。
 */

import {
  assessCompleteness,
  type EvidenceSource,
  type GoalKey,
  type TruthFacts,
} from './product-completeness.ts';

export type SlotId =
  | 'listing-01' | 'listing-02' | 'listing-03' | 'listing-04' | 'listing-05' | 'listing-06'
  | 'aplus-01' | 'aplus-02' | 'aplus-03' | 'aplus-04';

export interface ListingSlot {
  readonly id: SlotId;
  readonly title: string;
  readonly group: 'LISTING' | 'APLUS';
  readonly goal: GoalKey;
  readonly purpose: string;
  readonly evidenceNote: string;
  readonly visualPlan: string;
  readonly copy: string;
  readonly qaChecks: readonly string[];
}

export interface ListingSlotView extends ListingSlot {
  readonly ready: boolean;
  readonly score: number;
  readonly status: 'READY' | 'PARTIAL' | 'BLOCKED';
  readonly missing: readonly string[];
}

export interface ListingPlan {
  readonly slots: readonly ListingSlotView[];
  readonly readyCount: number;
  readonly blockedCount: number;
  readonly canDeliver: boolean;
  readonly note: string;
}

const SLOT_TEMPLATES: readonly ListingSlot[] = [
  {
    id: 'listing-01', title: '主图', group: 'LISTING', goal: 'white-main',
    purpose: '让客户一眼看到商品真实全貌',
    evidenceNote: '需要真实正面外观',
    visualPlan: '纯白背景，商品居中，保留真实形状、颜色与比例',
    copy: '不叠加促销文字，遵守平台主图规范',
    qaChecks: ['商品形状与真实照片一致', '颜色无偏移', '数量为一个主体', '无多余装饰'],
  },
  {
    id: 'listing-02', title: '场景图', group: 'LISTING', goal: 'scene',
    purpose: '展示商品在真实使用环境中的样子',
    evidenceNote: '需要真实正面与关键细节',
    visualPlan: '与商品类别匹配的日常场景，主体清晰、环境自然',
    copy: '一句话说明使用场景，不虚构功能',
    qaChecks: ['商品结构未被改变', '场景与用途匹配', '主体不被环境遮挡'],
  },
  {
    id: 'listing-03', title: '核心卖点图', group: 'LISTING', goal: 'feature',
    purpose: '用一个可验证卖点建立购买理由',
    evidenceNote: '需要正面与细节证据',
    visualPlan: '局部放大真实卖点位置，配简洁标注',
    copy: '只使用商品档案中已确认的卖点',
    qaChecks: ['卖点有真实依据', '标注位置正确', '不夸大功效'],
  },
  {
    id: 'listing-04', title: '功能细节图', group: 'LISTING', goal: 'material',
    purpose: '展示材质、纹理或关键结构',
    evidenceNote: '需要清晰细节近照',
    visualPlan: '细节特写，保留真实纹理与物理痕迹',
    copy: '描述可见材质与结构，不推断不可见部分',
    qaChecks: ['纹理与真实照片一致', '真实物理痕迹未被 AI 美化掉', '结构数量正确'],
  },
  {
    id: 'listing-05', title: '尺寸对比图', group: 'LISTING', goal: 'size',
    purpose: '让客户准确理解尺寸',
    evidenceNote: '需要可靠规格或尺寸表',
    visualPlan: '用真实尺寸数据排版，配合比例为示意而非实测的部分需明确标注',
    copy: '只写已验证的数字，未知尺寸写「待补充」',
    qaChecks: ['数字来自可靠规格', '不编造尺寸', '单位清楚'],
  },
  {
    id: 'listing-06', title: '使用或补充展示图', group: 'LISTING', goal: 'back',
    purpose: '补充背面或其他角度，减少购买疑虑',
    evidenceNote: '需要背面或多角度照片',
    visualPlan: '使用真实照片角度，不凭空补结构',
    copy: '描述可见内容，不猜测不可见结构',
    qaChecks: ['角度有真实来源', '接口/标签位置正确'],
  },
  {
    id: 'aplus-01', title: 'A+ 品牌概览', group: 'APLUS', goal: 'white-main',
    purpose: '建立品牌第一印象',
    evidenceNote: '需要正面商品与品牌 Logo',
    visualPlan: '品牌色 + 真实商品主视觉，Logo 使用原始文件',
    copy: '品牌介绍只用客户确认的信息',
    qaChecks: ['Logo 与原件一致', '不重绘商标'],
  },
  {
    id: 'aplus-02', title: 'A+ 核心卖点', group: 'APLUS', goal: 'feature',
    purpose: '系统化呈现已验证卖点',
    evidenceNote: '需要正面与细节证据',
    visualPlan: '分栏排版，真实细节图 + 短文案',
    copy: '卖点来自商品档案，逐条可追溯',
    qaChecks: ['每条卖点有证据', '文字与图像对应'],
  },
  {
    id: 'aplus-03', title: 'A+ 细节与材质', group: 'APLUS', goal: 'material',
    purpose: '展示真实做工与材质',
    evidenceNote: '需要细节近照',
    visualPlan: '多张真实细节并列，标注可见特征',
    copy: '只描述可见事实',
    qaChecks: ['纹理真实', '无结构错误'],
  },
  {
    id: 'aplus-04', title: 'A+ 规格与包装', group: 'APLUS', goal: 'aplus',
    purpose: '交付前给出完整规格信息',
    evidenceNote: '需要正面、细节与规格',
    visualPlan: '规格表格 + 商品图，排版优先用模板而非图像模型生成文字',
    copy: '未知项明确留空，不用推断值填充',
    qaChecks: ['数字可追溯', '无编造参数', '文字清晰可读'],
  },
];

/** 规划 10 个交付位；每个位置独立判断资料是否够用。 */
export function planListing(
  assets: readonly EvidenceSource[],
  truth: TruthFacts | null,
): ListingPlan {
  const slots: ListingSlotView[] = SLOT_TEMPLATES.map((slot) => {
    const result = assessCompleteness(slot.goal, assets, truth);
    return {
      ...slot,
      ready: result.status === 'READY',
      score: result.score,
      status: result.status,
      missing: result.retakes.map((r) => r.title),
    };
  });
  const readyCount = slots.filter((s) => s.ready).length;
  const blockedCount = slots.filter((s) => s.status === 'BLOCKED').length;
  return {
    slots,
    readyCount,
    blockedCount,
    canDeliver: readyCount === slots.length,
    note: readyCount === slots.length
      ? '10 个交付位资料齐备，可以开始生成。'
      : `${readyCount}/10 个交付位资料齐备；其余先按补拍提示补充，不会用 AI 猜测填充。`,
  };
}

/** 客户交付目录结构（相对路径）。文件名不含内部 ID。 */
export const DELIVERY_FOLDERS = [
  '01_Originals',
  '02_Product_Truth',
  '03_Competitor_References',
  '04_Listing_Images',
  '05_Aplus',
  '06_Candidates',
  '07_Reviews',
  '08_Final',
  '09_Reports',
] as const;

export function deliveryPath(customer: string, brand: string, product: string): string {
  const clean = (v: string) => v.replace(/[\\/:*?"<>|]/g, '_').replace(/^\.+/, '').trim() || '未命名';
  return `Customer/${clean(customer)}/${clean(brand)}/${clean(product)}`;
}
