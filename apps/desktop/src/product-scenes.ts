/**
 * LOOP-IMPERFECTION-01 P3：场景建议由商品类目驱动，不再硬编码摩托车/车库。
 * 输入是商品档案里的 category（自由文本），输出一组通用营销场景建议。
 * 未命中的类目回退到通用电商场景，绝不出现某个具体商品的固定文案。
 */
export interface SceneSuggestion {
  key: string;
  label: string;
  hint: string;
}

const GENERIC_SCENES: SceneSuggestion[] = [
  { key: 'clean_studio', label: '干净棚拍', hint: '纯色背景，柔和棚灯，突出商品轮廓' },
  { key: 'daily_life', label: '日常使用', hint: '真实生活场景，商品处于自然使用状态' },
  { key: 'detail_closeup', label: '细节特写', hint: '近景展示材质与关键结构，浅景深' },
  { key: 'flat_lay', label: '平铺俯拍', hint: '俯视平铺，适合配件与小件商品' },
];

/** 类目关键词 → 场景建议。仅提供营销语境，不改变商品主体。 */
const CATEGORY_SCENES: { match: RegExp; scenes: SceneSuggestion[] }[] = [
  {
    match: /服饰|服装|女装|男装|童装|连衣裙|上衣|裤|裙|鞋|帽|包|apparel|shoe|clothing|dress/i,
    scenes: [
      { key: 'wearable', label: '上身效果', hint: '模特自然穿着，日常光线' },
      { key: 'fabric_detail', label: '面料特写', hint: '近景展示面料纹理与做工' },
      { key: 'clean_studio', label: '干净棚拍', hint: '纯色背景，突出版型' },
    ],
  },
  {
    match: /家居|家具|home|furniture|厨具/i,
    scenes: [
      { key: 'room', label: '居家环境', hint: '放在真实家居环境中，自然日光' },
      { key: 'clean_studio', label: '干净棚拍', hint: '纯色背景，突出商品' },
      { key: 'detail_closeup', label: '细节特写', hint: '近景展示材质与工艺' },
    ],
  },
  {
    match: /电子|数码|3c|electronic|device|手机|耳机/i,
    scenes: [
      { key: 'desk', label: '桌面场景', hint: '干净桌面，商品自然摆放' },
      { key: 'clean_studio', label: '干净棚拍', hint: '深色背景，突出产品质感' },
      { key: 'detail_closeup', label: '细节特写', hint: '接口与按键近景' },
    ],
  },
  {
    match: /美妆|护肤|cosmetic|beauty|skincare/i,
    scenes: [
      { key: 'vanity', label: '梳妆台', hint: '柔和自然光，生活化陈列' },
      { key: 'clean_studio', label: '干净棚拍', hint: '浅色背景，突出包装' },
      { key: 'texture', label: '质地特写', hint: '近景展示产品质地' },
    ],
  },
];

export function scenesForCategory(category?: string | null): SceneSuggestion[] {
  const c = (category ?? '').trim();
  if (!c) return GENERIC_SCENES;
  for (const entry of CATEGORY_SCENES) {
    if (entry.match.test(c)) return entry.scenes;
  }
  return GENERIC_SCENES;
}
