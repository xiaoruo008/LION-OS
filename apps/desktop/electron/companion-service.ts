/**
 * LOOP35 —— 虚拟伴侣编排服务（知识库驱动 + 本地 LLM 组织 + 情绪价值）。
 *
 * 纪律：
 * - 回答只基于 software_knowledge 的真实命中条目，本地 LLM 仅负责「组织语言」，
 *   不允许引入知识库之外的软件事实（prompt 内显式约束）。
 * - LLM 不可用/超时 → 降级为命中条目的原文，附真实来源，不编造、不假装。
 * - 无命中 → 明确说明能力边界，给可操作的下一步，不胡编页面/按钮。
 * - 纯函数 + 依赖注入：不 import WorkerSupervisor/WorksDb 实例，由主控注入。
 */
import type { KnowledgeHit, CompanionAskResult, ModelCallResult } from '../../../packages/core/src/ipc/contract.ts';
import { queryKnowledgeDb } from './knowledge-service.ts';
import { humanizeRules, humanizeError, humanizeSource } from './humanize-service.ts';
import type { WorksDb } from './works-db.ts';

export interface CompanionDeps {
  readonly db: WorksDb;
  /** 调用 worker 的 capability（llm/vlm/asr/tts），返回统一结果。 */
  readonly modelCall: (capability: string, payload: Record<string, unknown>) => Promise<ModelCallResult>;
  readonly now?: () => string;
}

/** 无知识命中时的真实能力边界话术（不是编造功能，而是说明如何查证）。 */
const NO_HIT_ANSWER =
  '我在软件知识库里没有找到与这个问题直接对应的条目。为避免误导，我不会凭空描述页面或按钮。你可以换个说法，或直接问「工作台怎么用」「怎么看待审项」「能力边界是什么」，我会基于已登记的真实资料回答。';

/** 情绪价值收尾：按命中条目的 tone 选择，简短、不喧宾夺主。 */
const EMOTION_TAIL: Readonly<Record<string, string>> = {
  warm: ' 我会一直在这儿，慢慢来就好。',
  calm: ' 别急，一步一步来，我都陪着你。',
  celebrate: ' 有需要的话，我们可以继续。',
  neutral: '',
};

function pickTone(hits: readonly KnowledgeHit[]): string {
  // 取分数最高条目的 tone；并列时优先 celebrate > warm > calm > neutral。
  const top = [...hits].sort((a, b) => b.score - a.score)[0];
  return top?.tone ?? 'neutral';
}

/** Stable directions for the current shell. A model does not infer navigation from an older guide. */
export function currentWorkspaceGuide(question: string, lang: 'zh' | 'en'): CompanionAskResult | null {
  const text = question.split('\n', 1)[0] ?? '';
  const directions = [
    { match: /(?:上传|导入).*(?:图片|商品|素材|视频)|(?:产品|商品).*(?:怎么|如何).*(?:上传|导入)|(?:attach|upload|import).*(?:media|picture|video|product|file)/iu,
      zh: '点击输入框下方的加号，选取商品图片或视频。视频默认仅供参考，只有你有权剪辑的片段才选「自有素材」。',
      en: 'Select + and add your photos or videos. Choose owned footage only for videos you have permission to edit.' },
    { match: /工作台.*(?:怎么|如何|哪里)|(?:怎么|如何).*(?:开始新工作|打开工作台)|(?:how|where).*(?:workbench|workspace|start editing|open studio)/iu,
      zh: '在首页输入创作需求，点击发送即可开始。已有任务可以从右上角「最近创作」接着做。',
      en: 'Send a brief on the home screen or reopen a recent creation.' },
    { match: /(?:怎么|如何|在哪).*(?:审核|时间线|作品)|(?:how|where).*(?:review drafts|open works|view the timeline)/iu,
      zh: '打开「最近创作」，选择你要继续的工作。加入自有片段后可在「剪辑」调整时间线。导出后在「作品」预览。',
      en: 'Open a recent creation. Add owned clips to edit the timeline, then preview exported drafts in Works.' },
  ];
  const guide = directions.find(direction => direction.match.test(text));
  return guide ? { answer: guide[lang], hits: [], source: 'guide', error: null } : null;
}

/** 从 LLM 结构化输出中取 answer 文本（兼容 worker 的 JSON 契约）。 */
function extractAnswer(output: unknown): string | null {
  if (typeof output === 'string') return output.trim() || null;
  if (!output || typeof output !== 'object') return null;
  const obj = output as Record<string, unknown>;
  const parsed = obj.parsed_json;
  if (parsed && typeof parsed === 'object') {
    const p = parsed as Record<string, unknown>;
    for (const key of ['answer', 'response', 'text', 'result']) {
      const v = p[key];
      if (typeof v === 'string' && v.trim()) return v.trim();
    }
  }
  for (const key of ['response', 'text', 'answer']) {
    const v = obj[key];
    if (typeof v === 'string' && v.trim()) return v.trim();
  }
  return null;
}

/**
 * 伴侣问答：知识库检索 → 本地 LLM组织 → 情绪价值收尾。
 * LLM 失败时降级为命中原文，source 标注为 'knowledge'，绝不静默假装用了模型。
 */
export async function companionAsk(
  deps: CompanionDeps,
  question: string,
  projectId?: string | null,
  lang: 'zh' | 'en' = 'zh',
): Promise<CompanionAskResult> {
  const q = String(question ?? '').trim().slice(0, 1600);
  if (!q) {
    return { answer: lang === 'en' ? 'What would you like help with?' : '请告诉我你想了解什么。', hits: [], source: 'none', error: null };
  }

  // LOOP38：hits 里可能有原始技术术语；数据层也清洗一遍（id 保留用于溯源，UI 不显示）。
  if (/(?:文案|广告|短句|写一|口播|标题|slogan|tagline|copywriting|caption|ad copy)/i.test(q) && !/(?:怎么|如何|哪里|按钮|界面|how to)/iu.test(q)) {
    const english = /英文|英语|English/i.test(q) || (lang==='en' && !/中文/.test(q));
    const prompt = [
      english ? 'Write a single US English headline in 5 to 12 words for this request. Describe only the requested idea. Return JSON with one English string in "answer".'
        : '写一句简短自然的中文文案。仅返回含 answer 字段的 JSON。',
      'Do not promise any services, safety, results, features or discounts. No company voice. Do not add a greeting, advice or explanation.',
      q,
    ].join('\n');
    try {
      const result=await deps.modelCall('llm',{prompt:english?prompt+'\nOne short English invitation. End after the first sentence.':prompt,json:true,englishOnly:english,projectId:projectId??undefined});
      const line=result.ok ? extractAnswer(result.output)?.trim() : null;
      const commercialClaim=/(?:\b(?:we|our|safest|guarantee[d]?|certified|ensure[sd]?|risk[- ]free|free shipping|proven|take care of)\b|100%|绝对安全|保证|包邮|百分百|免费托管)/iu;
      if(line && !commercialClaim.test(line) && line.length<=180 && (!english ||
        (/^[a-z][a-z,' -]{3,95}[.?!]$/i.test(line)&&line.split(/\s+/).length<=14))) {
        return {answer:line,hits:[],source:'llm',error:null};
      }
    }catch{/* No unrelated knowledge-base fallback for copywriting. */}
    return {answer:'本机模型未返回符合要求的文案。可以换一种表达再试。',hits:[],source:'none',error:'COPY_UNAVAILABLE'};
  }
  const hits = queryKnowledgeDb(deps.db, q, undefined, 6).map((h) => ({
    ...h,
    answer: humanizeRules(h.answer).text,
    intent: humanizeRules(h.intent).text,
    question: humanizeRules(h.question).text,
  }));
  if (hits.length === 0) {
    return { answer: lang === 'en' ? 'I could not find a matching guide. Try asking about a specific screen or action.' : NO_HIT_ANSWER,
      hits: [], source: 'none', error: null };
  }

  // LOOP38：客户看到的每条文本都要过人话层。先把知识原文清洗成人话，
  // 再交给本地模型在「不新增事实」的前提下润色；模型失败则用清洗结果兜底。
  const rawFallback = hits.slice(0, 2).map((h) => h.answer).join(' ');
  const cleanedFallback = humanizeRules(rawFallback).text;
  const tail = lang === 'zh' ? EMOTION_TAIL[pickTone(hits)] ?? '' : '';
  const context = hits.slice(0, 3).map((h, i) => {
    const steps = h.steps.length > 0 ? `\n    操作路径：${h.steps.join(' → ')}` : '';
    const bounds = h.boundaries.length > 0 ? `\n    边界：${h.boundaries.join('；')}` : '';
    const cleanAnswer = humanizeRules(h.answer).text;
    return `${i + 1}. [${humanizeSource(h.scope, h.page)}] 问：${h.question}\n    答：${cleanAnswer}${steps}${bounds}`.slice(0, 380);
  }).join('\n');
  const prompt = [
    '你是 LION OS 的内置助手。把下面的资料用大白话讲给用户，规则：',
    '1. 只用资料里的事，不添加资料之外的功能、页面或按钮。',
    `2. 使用${lang === 'en' ? '英文' : '中文'}日常说法，隐藏模型代号、状态编号和技术缩写。`,
    '3. 简短友好，不超过 120 字，直接给能朗读的话。',
    '',
    `用户问题：${q}`,
    `资料：${context}`,
    '大白话回答：',
  ].join('\n');

  try {
    // LOOP38：启用 schema 约束（worker a_llm 的 json:true → llama -jf），
    // 否则 3B 模型自由输出不满足 adapter 的 JSON 契约，必然 FAIL 并把 stderr 甩给 UI。
    const res = await deps.modelCall('llm', { prompt, json: true, projectId: projectId ?? undefined });
    const rawText = res.ok ? extractAnswer(res.output) : null;
    // 3B 模型可能答非所问（实测输出过 "1875"）：只接受通过人话清洗且像正常回答的文本。
    const text = rawText ? humanizeRules(rawText).text : null;
    const plausible = text && text.length >= 8 && text.length <= 520 && !/^\d+$/.test(text.trim());
    if (plausible) {
      return { answer: `${text}${tail}`, hits, source: 'llm', error: null };
    }
    // LLM 不可用/答非所问 → 用规则清洗的知识原文兜底；error 也转人话，绝不裸奔 stderr。
    return {
      answer: `${cleanedFallback}${tail}`,
      hits,
      source: 'knowledge',
      error: humanizeError(res.error ?? '模型这会儿没回应'),
    };
  } catch (err) {
    return {
      answer: `${cleanedFallback}${tail}`,
      hits,
      source: 'knowledge',
      error: humanizeError(String(err)),
    };
  }
}
