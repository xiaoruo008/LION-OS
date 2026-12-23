/**
 * UGC 创意生成。
 *
 * 输入：Product Truth + 参考分析 + 目标市场 + 目标。
 * 输出：结构化原创方案。硬约束：不得编造规格，不得冒用他人体验。
 */

import type { AnalysisRow, ProductTruthRow, StrategyRow } from '../../../packages/core/src/ipc/contract.ts';
import { extractJson, type WorkerLike } from './analyzer.ts';

export interface StrategyInput {
  projectId: string;
  truth: ProductTruthRow;
  analysis: AnalysisRow | null;
  objective?: string | undefined;
  creatorType?: 'REAL_CREATOR' | 'AI_CREATOR' | undefined;
  durationSec?: number | undefined;
  aspect?: string | undefined;
  worker: WorkerLike;
  onProgress?: (step: string, detail: string) => void;
}

export interface StrategyOutcome {
  ok: boolean;
  detail: string;
  strategy: StrategyRow | null;
  modelId: string;
  raw: string | null;
  truthCheck: TruthCheck;
}

export interface TruthCheck {
  passed: boolean;
  forbiddenHits: string[];
  unverifiedNumbers: string[];
  disclosureRequired: string[];
  notes: string[];
}

const NUM_RE = /\b\d+(?:[.,]\d+)?\s?(?:mm|cm|m|g|kg|ml|l|inch|in|%|hours?|hrs?|days?)\b/gi;

/** 真值检查：数字型规格必须来自 Product Truth，否则视为编造风险。 */
export function checkTruth(script: string, truth: ProductTruthRow): TruthCheck {
  const forbidden = (truth.forbiddenClaims ?? []).map((f) => String(f).toLowerCase()).filter(Boolean);
  const lower = script.toLowerCase();
  const forbiddenHits = forbidden.filter((f) => lower.includes(f));

  const allowedText = JSON.stringify(truth.attributes ?? {}).toLowerCase() + ' ' + (truth.dimensionNote ?? '').toLowerCase() + ' ' + (truth.materialNote ?? '').toLowerCase();
  const found = script.match(NUM_RE) ?? [];
  const unverifiedNumbers = Array.from(new Set(found)).filter(
    (n) => !allowedText.includes(n.toLowerCase().replace(/\s+/g, ' ')) && !allowedText.includes(n.toLowerCase()),
  );

  const disclosureRequired: string[] = [];
  if (truth.verified !== true) {
    disclosureRequired.push('Product Truth 未标记为已验证 —— 不得对外声称这些参数为已核实事实');
  }
  if (truth.provenance === 'UNAVAILABLE' || !truth.provenance) {
    disclosureRequired.push('缺少事实来源（provenance），参数不可用于对外宣传');
  }
  if (unverifiedNumbers.length > 0) {
    disclosureRequired.push(`脚本含未在 Product Truth 中出现的量化规格：${unverifiedNumbers.join(', ')}`);
  }
  if (forbiddenHits.length > 0) {
    disclosureRequired.push(`脚本触碰禁止声明：${forbiddenHits.join(', ')}`);
  }

  return {
    passed: forbiddenHits.length === 0 && unverifiedNumbers.length === 0,
    forbiddenHits,
    unverifiedNumbers,
    disclosureRequired,
    notes: [
      '检查基于字符串比对，不是语义审核；仍需人工确认。',
      'AI_CREATOR 内容须按平台政策披露为 AI 生成。',
    ],
  };
}

const UGC_PRESET = {
  id: 'NATURAL_SMARTPHONE_UGC_V1',
  rules: [
    'handheld phone camera feel, slight natural shake, no gimbal smoothness',
    'available daylight or normal room light, no studio softbox lighting',
    'real home or street background, everyday objects visible',
    'creator speaks like a normal person, not a voice-over announcer',
    'no full-screen oversized captions, no shouting text',
    'no flashy commercial transitions, straight cuts only',
    'product held naturally in hand, shown at face level or on a table',
    'do not alter product shape, colour, or proportions',
  ],
};

export async function generateStrategy(input: StrategyInput): Promise<StrategyOutcome> {
  const { truth, analysis } = input;
  const objective = input.objective ?? '';
  const creatorType = input.creatorType ?? 'AI_CREATOR';
  const durationSec = input.durationSec ?? 15;
  const aspect = input.aspect ?? '9:16';
  const forbidden = (truth.forbiddenClaims ?? []).join('; ') || 'none';
  const points = (truth.coreSellingPoints ?? []).join('; ') || 'none';
  const refBlock = analysis
    ? `Reference: ${analysis.shotCount} shots, hook: ${analysis.hookText ?? 'unknown'}.`
    : 'No reference. Original structure.';

  // 注意：本地 llama.cpp 的上下文预算有限（-c 1024 -n 300），
  // 提示词必须紧凑，否则会被截断导致 JSON 解析失败。
  const prompt = [
    'You are a UGC creative director. Reply with JSON only.',
    `Product: ${truth.name} | SKU ${truth.skuCode} | ${truth.category} | market ${truth.market} | lang ${truth.language}`,
    `Allowed selling points: ${points}`,
    `Forbidden claims: ${forbidden}`,
    `Objective: ${objective} | creator ${creatorType} | ${durationSec}s | ${aspect}`,
    'UGC rules: handheld phone feel, natural light, real background, no full-screen big captions, straight cuts only, keep product shape/colour.',
    refBlock,
    'Reply with exactly four keys: hook, script, shot_plan, cta. All four are required.',
    `hook is one spoken line for 0-3s. script is 2 spoken lines for 3-9s and 9-${durationSec}s.`,
    'Write each spoken line on its own line in this exact form: 0-3s: the words',
    'One sentence per line. Never put shot directions or camera moves in them.',
    'Do not use these words anywhere: ' + (forbidden || 'none') + '.',
    'shot_plan is an array of 2 objects, each with seconds, visual, action.',
    'hook and cta are short strings. Never invent specs, prices, certifications or medical claims.',
  ].join('\n');

  input.onProgress?.('llm', 'start');
  let raw: string | null = null;
  const parsedRef: { current: Record<string, unknown> | null } = { current: null };
  let modelId = process.env.LION_LOCAL_TEXT_MODEL_ID ?? 'qwen2.5-3b-instruct';
  let llmError: string | null = null;

  const attempt = async (p: string): Promise<void> => {
    const res = await input.worker.request('llm', { prompt: p }, 900_000);
    if (res.status !== 'OK') throw new Error(res.error?.message ?? 'llm error');
    const d = res.result as { response?: string; text?: string; model?: string; raw_json?: string };
    raw = (d.raw_json || d.response || d.text || '').trim();
    if (d.model) modelId = d.model;
    const j = extractJson(raw);
    if (j && typeof j === 'object' && !Array.isArray(j)) {
      parsedRef.current = j as Record<string, unknown>;
    } else if (raw) {
      const rawText: string = raw;
      const grab = (key: string): string | null => {
        const m = new RegExp(`"${key}"\\s*:\\s*"((?:[^"\\\\]|\\\\.)*)"`).exec(rawText);
        return m && m[1] ? m[1].replace(/\\n/g, '\n').replace(/\\"/g, '"') : null;
      };
      const salvage: Record<string, unknown> = {};
      for (const k of ['hook', 'script', 'cta', 'persona', 'voice_strategy']) {
        const v = grab(k);
        if (v) salvage[k] = v;
      }
      if (salvage.script) parsedRef.current = salvage;
    }
  };

  // 本地 llama.cpp 偶发非零退出（显存抖动等），失败重试一次再判定。
  for (let i = 0; i < 2; i += 1) {
    try {
      await attempt(prompt);
      llmError = null;
      break;
    } catch (err) {
      llmError = err instanceof Error ? err.message : String(err);
      input.onProgress?.('llm', `fail(${i + 1}): ${llmError.slice(0, 100)}`);
      if (i === 0) await new Promise((r) => setTimeout(r, 1500));
    }
  }

  const asText = (v: unknown): string | null => {
    if (typeof v === 'string') return v.trim() || null;
    if (Array.isArray(v)) {
      const parts = v.map((x) => (typeof x === 'string' ? x.trim() : '')).filter(Boolean);
      return parts.length ? parts.join('\n') : null;
    }
    if (v && typeof v === 'object') {
      const inner = (v as Record<string, unknown>).lines ?? (v as Record<string, unknown>).text;
      return asText(inner);
    }
    return null;
  };
  const str = (k: string): string | null => asText(parsedRef.current?.[k]);

  let shotPlan = Array.isArray(parsedRef.current?.shot_plan)
    ? (parsedRef.current?.shot_plan as Array<Record<string, unknown>>)
    : [];

  if (parsedRef.current && !asText(parsedRef.current.script)) {
    // 模型偶尔只回 hook/cta。用更硬的指令重试一次，仍失败就如实报错。
    try {
      const retryPrompt = `${prompt}\nIMPORTANT: the JSON MUST contain the key script with real spoken lines. Do not omit it.`;
      const res2 = await input.worker.request('llm', { prompt: retryPrompt }, 900_000);
      if (res2.status === 'OK') {
        const d2 = res2.result as { raw_json?: string };
        const j2 = extractJson((d2.raw_json ?? '').trim());
        if (j2 && typeof j2 === 'object' && !Array.isArray(j2)) {
          const cand = asText((j2 as Record<string, unknown>).script);
          if (cand) {
            parsedRef.current = j2 as Record<string, unknown>;
            raw = d2.raw_json ?? raw;
          }
        }
      }
    } catch {
      /* 重试失败保持原状 */
    }
  }

  let script = str('script');

  /**
   * 脚本兜底：模型有时四键里只回 hook/cta/shot_plan。
   * 再单独要一次「只要 script」——提示词短、输出短，命中率高得多。
   * 仍拿不到就如实失败，不编造台词。
   */
  let scriptSource = script ? 'PRIMARY_CALL' : 'NONE';
  if (!script) {
    const scriptPrompt = [
      'Output a JSON object. Key: script. script is one string with exactly 2 lines.',
      'Each line is a spoken sentence the creator says to camera, starting with a time range like 3-6s.',
      `Product: ${truth.name}. Market ${truth.market}, language ${truth.language}.`,
      `Allowed selling points: ${points}`,
      'Max 12 words per line. No specs, prices, certifications or medical claims.',
      'JSON only, no markdown.',
    ].join('\n');
    try {
      input.onProgress?.('llm', 'script_only');
      const res4 = await input.worker.request('llm', { prompt: scriptPrompt }, 900_000);
      if (res4.status === 'OK') {
        const d4 = res4.result as { raw_json?: string };
        const j4 = extractJson((d4.raw_json ?? '').trim());
        const cand = j4 && typeof j4 === 'object' && !Array.isArray(j4) ? asText((j4 as Record<string, unknown>).script) : null;
        if (cand) {
          script = cand;
          scriptSource = 'SECOND_CALL';
        }
      }
    } catch {
      /* 保持空，走失败分支 */
    }
  }

  if (!script) {
    return {
      ok: false,
      detail: llmError
        ? `LLM 调用失败：${llmError.slice(0, 300)}`
        : parsedRef.current
          ? 'LLM 返回 JSON 但缺少 script 字段'
          : `LLM 未产出可用结构化方案（${raw ? `原始输出前 200 字：${raw.slice(0, 200)}` : '无输出'}）`,
      strategy: null,
      modelId,
      raw,
      truthCheck: { passed: false, forbiddenHits: [], unverifiedNumbers: [], disclosureRequired: ['无脚本可检查'], notes: [] },
    };
  }

  let hook = str('hook') ?? '';
  let cta = str('cta') ?? '';
  let truthCheck = checkTruth(script + ' ' + hook + ' ' + cta, truth);

  /**
   * 命中禁止声明就重写一次。
   * 这不是兜底美化：模型确实写了 "fastest" 这类不可证实的话，
   * 产品必须拒收并明确要求换词；仍命中就保留失败结果，由上层拦下。
   */
  if (!truthCheck.passed && truthCheck.forbiddenHits.length > 0) {
    const rewritePrompt = [
      'Rewrite only the spoken lines. Output JSON with keys: hook, script, cta.',
      `Banned words (never use): ${truthCheck.forbiddenHits.join(', ')}.`,
      `Product: ${truth.name}. Allowed selling points: ${points}.`,
      `hook covers 0-3s. script covers 3-9s and 9-${durationSec}s, each line starting with its time range.`,
      'Keep the same idea, use plain words a rider would say. JSON only.',
    ].join('\n');
    try {
      input.onProgress?.('llm', 'rewrite_after_forbidden_hit');
      const rr = await input.worker.request('llm', { prompt: rewritePrompt }, 900_000);
      if (rr.status === 'OK') {
        const d = rr.result as { raw_json?: string };
        const j = extractJson((d.raw_json ?? '').trim());
        const obj = (Array.isArray(j) ? j[0] : j) as Record<string, unknown> | null;
        const newScript = obj ? asText(obj.script) : null;
        if (newScript) {
          const recheck = checkTruth(
            newScript + ' ' + (asText(obj?.hook) ?? hook) + ' ' + (asText(obj?.cta) ?? cta),
            truth,
          );
          if (recheck.forbiddenHits.length < truthCheck.forbiddenHits.length) {
            script = newScript;
            hook = asText(obj?.hook) ?? hook;
            cta = asText(obj?.cta) ?? cta;
            truthCheck = recheck;
          }
        }
      }
    } catch {
      /* 重写失败则保留原结果与告警 */
    }
  }

  /**
   * 分镜单独再要一次。
   * 原因：本地 llama.cpp 的输出预算很紧（-n 300），四键一次吐完时
   * shot_plan 常被截断成残缺数组，抢救后为 0 条。分镜结构小、字段短，
   * 单独调用一次产出率明显更高；仍失败就保持 0 条并如实上报，不补造。
   */
  let shotPlanSource = shotPlan.length > 0 ? 'PRIMARY_CALL' : 'NONE';
  if (shotPlan.length === 0) {
    // 提示词写法经实测校准：带 "..." 占位符或塞入整段脚本都会让 3B 模型
    // 吐不出合法 JSON（adapter 直接 ADAPTER_FAILED）。只用陈述式 schema。
    const shotPrompt = [
      'Output a JSON object. Key: shots. shots is a list of 3 items.',
      'Each item has keys: seconds, visual, action.',
      `Product: ${truth.name}. ${truth.category} for ${truth.market}.`,
      'Shots: 0-3s close-up face, 3-6s product in hand, 6-9s walking outside.',
      'Use your own words for visual and action, max 8 words each.',
      'Handheld phone feel, natural light. No specs, prices, certifications or medical claims.',
      'JSON only, no markdown.',
    ].join('\n');
    try {
      input.onProgress?.('llm', 'shot_plan');
      const res3 = await input.worker.request('llm', { prompt: shotPrompt }, 900_000);
      if (res3.status === 'OK') {
        const d3 = res3.result as { raw_json?: string };
        const j3 = extractJson((d3.raw_json ?? '').trim());
        const arr = Array.isArray(j3)
          ? j3
          : j3 && typeof j3 === 'object'
            ? ((j3 as Record<string, unknown>).shots ?? (j3 as Record<string, unknown>).shot_plan)
            : null;
        if (Array.isArray(arr) && arr.length > 0) {
          shotPlan = arr as Array<Record<string, unknown>>;
          shotPlanSource = 'SECOND_CALL';
        }
      }
    } catch {
      /* 保持 0 条，由 detail 如实说明 */
    }
  }

  const strategy: StrategyRow = {
    strategyId: `st-${input.projectId}-${Date.now()}`,
    projectId: input.projectId,
    modelId,
    persona: str('persona'),
    hook,
    script,
    shotPlan,
    voiceStrategy: str('voice_strategy'),
    subtitleStyle: str('subtitle_style') ? `${str('subtitle_style')} [preset MINIMAL_UGC_V1]` : 'MINIMAL_UGC_V1',
    cta,
    riskNotes: [str('risk_notes'), ...truthCheck.disclosureRequired].filter(Boolean).join(' | ') || null,
    truthCheck: JSON.stringify(truthCheck),
    createdAt: new Date().toISOString(),
  };

  return {
    ok: true,
    detail: `创意方案已生成（脚本来源 ${scriptSource}；${shotPlan.length} 个镜头计划${shotPlan.length > 0 ? `，来源 ${shotPlanSource}` : '，分镜未产出'}）${truthCheck.passed ? '' : '；真值检查有告警'}`,
    strategy,
    modelId,
    raw,
    truthCheck,
  };
}

export { UGC_PRESET };
