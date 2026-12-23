/**
 * LION OS 生成前 Prompt Builder（Product Intelligence 接入点）。
 *
 * 职责：把真实产品认知（CONFIRMED/CONTRADICTED/UNKNOWN 事实 + 缺陷记忆的正确替代）
 * 在进入模型调用之前编译进提示词。摩托车硬编码规则归位到品类层，不再污染通用入口。
 *
 * 复用：main.ts 的 moyu:prepare 与 CLI `pi prepare-prompt` 共用本模块，
 * 保证「验证通过」与「真实生成准备」走同一段代码。
 */
import type { MemoryBundle } from './product-intelligence.ts';

export interface PromptTruthInput {
  name: string;
  category?: string | null;
  attributes: Readonly<Record<string, string>>;
  coreSellingPoints?: readonly string[];
  forbiddenClaims?: readonly string[];
}

function isMiniBike(truth: PromptTruthInput): boolean {
  const cat = (truth.category ?? '').toLowerCase();
  return cat.includes('mini-bike') || cat.includes('minibike') || cat.includes('motorcycle') ||
    Object.keys(truth.attributes).some((k) => /displacement|top speed|fuel tank/i.test(k));
}

/** 品类层：摩托车（GMB100）原有逻辑，原样保留，不破坏现有业务。 */
function buildMotorcyclePrompt(truth: PromptTruthInput): string {
  const name = truth.name ?? 'the product';
  const a = truth.attributes ?? {};
  const pick = (k: string): string | null => {
    const hit = Object.keys(a).find((x) => x.toLowerCase() === k.toLowerCase());
    return hit ? a[hit]! : null;
  };
  const facts: string[] = [];
  const disp = pick('Displacement');
  if (disp) facts.push(`${disp} 4-stroke OHV engine`);
  const top = pick('Top Speed');
  if (top) facts.push(`top speed up to ${top}`);
  const range = pick('Range');
  if (range) facts.push(`range up to ${range}`);
  const load = pick('Max Load');
  if (load) facts.push(`max load ${load}`);
  const brake = pick('Brake');
  if (brake) facts.push(`${brake} disc brake`);
  const tank = pick('Fuel Tank');
  if (tank) facts.push(`${tank} fuel tank`);
  const frame = pick('Frame');
  if (frame) facts.push(`${frame} frame`);
  const colour = pick('Color') ?? pick('Colour');
  return [
    'Create an original, natural smartphone-style UGC video for the product in the reference images.',
    `Product: ${name}${colour ? `, color ${colour}` : ''}.`,
    facts.length > 0 ? `Verified product facts (use only these, never invent specs): ${facts.join('; ')}.` : '',
    'The reference videos are for creative pacing only: shot rhythm, camera movement, how the creator appears, and the casual filming language. Do not copy the original creator, identity, face, voice, music, branding, or any exact footage.',
    'The product reference images are the exact visual source: keep the true frame shape, wheel size and structure, engine layout, body color and brand logo. Never substitute a different brand or model, never add foot pegs, pedals or accessories that are not in the reference images.',
    'Story: an adult creator in a private off-road practice area on a dry sunny day walks around the bike, points out the engine and the rear disc brake, then rides it at a relaxed pace on dirt. Natural daylight, handheld camera, slight breathing motion, no gimbal smoothness, no studio lighting, no exaggerated transitions, no oversized subtitles.',
    'Safety: adult rider only, helmet and gloves on, private land only, no public-road riding implied, no wheelies, no jumps, no stunts.',
    'Deliver one continuous 15s vertical 9:16 clip with natural location audio and casual spoken English.',
  ].filter(Boolean).join('\n');
}

/**
 * 通用层 + 产品认知：按当前镜头主题检索到的记忆编译提示词。
 * 只把 CONFIRMED 作为确定性事实；CONTRADICTED 转禁止表达；UNKNOWN 明确禁止编造；
 * 缺陷记忆输出「正确替代行为」，不只堆禁止词。
 */
export function buildProductAwarePrompt(truth: PromptTruthInput, memory: MemoryBundle | null): string {
  if (isMiniBike(truth)) return buildMotorcyclePrompt(truth);

  const name = truth.name ?? 'the product';
  const lines: string[] = [
    'Create an original, natural smartphone-style UGC video for the product in the reference images.',
    `Product: ${name}${truth.category ? ` (${truth.category})` : ''}.`,
  ];

  if (memory) {
    const confirmed = memory.facts.filter((f) => f.status === 'CONFIRMED');
    const contradicted = memory.facts.filter((f) => f.status === 'CONTRADICTED');

    if (confirmed.length > 0) {
      lines.push(
        `Verified product facts (state only these, never invent): ${confirmed
          .map((f) => `${f.attributeKey}=${f.attributeValue}`)
          .join('; ')}.`,
      );
    }
    if (contradicted.length > 0) {
      const banned = contradicted.flatMap((f) => f.forbiddenExpressions ?? [f.attributeKey]);
      lines.push(
        `Unsupported product features — do not depict or mention: ${[...new Set(banned)].join(', ')}.`,
      );
    }
    if (memory.unknownBlockers.length > 0) {
      lines.push(
        `Unknown / unverified attributes — do not assert any value, number, or claim: ${memory.unknownBlockers.join(', ')}.`,
      );
    }
    if (memory.defectRules.length > 0) {
      const rules = memory.defectRules.map(
        (d) => `[${d.defectType}] avoid: ${d.observedError}; instead: ${d.correctReplacement}`,
      );
      lines.push(`Known product-motion defects for this shot — ${rules.join(' | ')}.`);
    }
    if (memory.categoryNotes.length > 0) {
      lines.push(`Category knowledge: ${memory.categoryNotes.join('; ')}.`);
    }
  }

  lines.push(
    'The reference videos are for creative pacing only: shot rhythm, camera movement, and casual filming language. Do not copy the original creator, identity, voice, music, branding, or exact footage.',
    'The product reference images are the exact visual source: keep the true structure, parts count, material, color and real proportions. Only the pet, people, camera and scene may change. Do not add structures or functions not present in the reference images.',
    'Deliver one continuous 15s vertical 9:16 clip with natural location audio.',
  );
  return lines.filter(Boolean).join('\n');
}

/** main.ts 兼容入口：无 memory 时退化为按品类的基础 prompt。 */
export function buildSeedancePromptCompat(
  truth: PromptTruthInput | null,
  memory: MemoryBundle | null = null,
): string {
  if (!truth) return buildProductAwarePrompt({ name: 'the product', attributes: {} }, memory);
  return buildProductAwarePrompt(truth, memory);
}
