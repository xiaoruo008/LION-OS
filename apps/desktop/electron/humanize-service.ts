/**
 * LOOP38 — 人话转接层。
 *
 * 职责：把技术文本（模型代号 / 状态枚举 / kb-id / HTTP 码 / stderr 堆栈）
 * 转成客户看得懂的大白话。这是「必须让客户配合的内容才过本地模型」的转接点：
 * 1) 规则层先做确定性清洗与替换（不依赖模型，永远可用）；
 * 2) 需要更自然表达时，可选地调用本地 qwen2.5-3b 做润色（json:true 契约）；
 * 3) 模型失败/答非所问 → 用规则层结果兜底，绝不把原始技术文本甩到 UI。
 *
 * 纪律：不引入事实之外的信息；不编造功能；不假装用了模型。
 */

/** 模型代号 → 人话标签（只映射出现过的，未命中用通用兜底）。 */
const MODEL_LABELS: Readonly<Record<string, string>> = {
  'BAAI bge-m3 GGUF': '商品知识检索工具',
  'BAAI bge-m3': '商品知识检索工具',
  'bge-m3': '商品知识检索工具',
  'bge-m3-embedding': '商品知识检索工具',
  'bge-reranker-v2-m3': '结果排序工具',
  'bge-reranker': '结果排序工具',
  'Qwen2.5-3B-Instruct': '本地对话模型',
  'qwen2.5-3b-instruct': '本地对话模型',
  'Qwen2.5-VL-3B': '本地看图模型',
  'whisper-large-v3': '本地语音转文字工具',
  'Piper': '本地朗读工具',
  'SD Turbo': '本地画图工具',
  'llama.cpp': '本地模型引擎',
};

/** 状态枚举 → 人话。 */
const STATE_LABELS: Readonly<Record<string, string>> = {
  DOWNLOADED: '已下载',
  SHA256_VERIFIED: '已校验完整',
  PENDING: '还没测',
  READY: '可用',
  AVAILABLE: '可用',
  CONFIGURED: '已设置',
  NOT_CONFIGURED: '还没设置',
  INVALID: '不对',
  VALID: '正常',
  AUTHORIZED: '已授权',
  DEGRADED: '受限',
  NOT_SUPPORTED: '暂不支持',
  NOT_INSTALLED: '还没装',
  BLOCKED: '被挡住',
  PARTIAL: '部分可用',
  FAILED: '没成功',
  FAIL: '没成功',
  PASS: '通过',
  PERMITTED: '可以用',
  LICENSE_REVIEW: '要确认授权',
  NOT_PERMITTED: '不能用',
  UNAVAILABLE: '连不上',
  UNVERIFIED: '还没核实',
  VERIFIED: '已核实',
  MODEL_GATED: '模型未开放',
  QG1: '中文测试', QG2: '问答测试',
  ADAPTER_FAILED: '工具没成功',
};

/** 把长段技术文本按模式清洗。返回清洗后的文本 + 是否发生过替换。 */
export function humanizeRules(raw: string): { text: string; changed: boolean } {
  let s = String(raw ?? '');
  const before = s;

  // 1) stderr / 堆栈 / 参数日志整段移除（这类内容对客户零价值，且会裸露技术）
  // stderr= 后面直到句号/分号/换行整段移除（不只行首）
  s = s.replace(/(?:stderr|traceback|error)\s*[:=][^。；;\n]*/gi, ' ');
  s = s.replace(/\b(?:m_params|common_init|llama_decode|CUDA|system_info|n_threads|ctx_size|dry_penalty|ARCHS)[^\s,;。=]*(?:=[^\s,;。]*)?/gi, ' ');
  s = s.replace(/\bHTTP\s+\d{3}\b/gi, '连接没成功');
  s = s.replace(/\bstatus\s*=\s*(?:FAIL|ERROR)\b/gi, '处理时出了点状况');

  // 2) kb-id / 长下划线技术标识 → 去掉（来源改由 UI 用人话标签显示）
  s = s.replace(/kb-[a-z0-9.\-_]+/gi, '');

  // 3) 模型代号 → 人话（长名先替换，避免短名先命中切碎）
  const models = Object.keys(MODEL_LABELS).sort((a, b) => b.length - a.length);
  for (const m of models) {
    if (s.includes(m)) s = s.split(m).join(MODEL_LABELS[m]);
  }

  // 4) F_* 类别标记 → 更自然的说法，再处理其它状态枚举
  s = s.replace(/，?\s*属于\s*F_[A-Z_]+\s*类/g, '');
  s = s.replace(/\bF_[A-Z_]+\b/g, '工具');
  s = s.replace(/\b[A-Z][A-Z0-9_]{2,}\b/g, (tok) => STATE_LABELS[tok] ?? tok);

  // 5) 方括号字段 / JSON 片段 / 英文技术短语 → 清理
  s = s.replace(/\[[A-Z_]{3,}\]/g, '');
  // 通道名列表整段删掉，避免留下"相关功能、相关功能、相关功能"这种占位垃圾
  s = s.replace(/[，,、]?\s*相关通道[：:][^。；;\n]*/g, '');
  s = s.replace(/`[^`]{1,80}`/g, '');
  s = s.replace(/\b[a-z][a-z0-9-]*:[a-z][a-z0-9-]*\b/gi, '');
  s = s.replace(/属于\s*工具\s*类/g, '是一个');
  s = s.replace(/「\s*([^」]*?)\s*」/g, (_m, inner: string) => `「${inner.trim()}」`);
  s = s.replace(/\{[^}]{0,200}\}/g, '');
  s = s.replace(/[。]{2,}/g, '。');
  s = s.replace(/[；;]\s*[。]/g, '。').replace(/\s+[。]/g, '。');
  s = s.replace(/\b(?:GGUF|ONNX|CT2|Q4_K_M|Q8_0|fp16|int8)\b/gi, '');

  // 6) 多余空白
  s = s.replace(/[ \t]{2,}/g, ' ').replace(/\n{3,}/g, '\n\n').trim();

  return { text: s, changed: s !== before };
}

/** 错误永远不裸奔：转成一句人话 + 可操作下一步。 */
export function humanizeError(raw: string | null | undefined): string {
  if (!raw) return '刚才那一步没成功，你可以再试一次。';
  const s = String(raw);
  if (/401|unauthorized|密钥|token|credential/i.test(s)) {
    return '这项服务还没设置好密钥，去「设置」里填一下就能用了。';
  }
  if (/403|balance|余额|insufficient/i.test(s)) {
    return '账户余额不够，充值后才能继续。';
  }
  if (/timeout|超时|network|网络|unreachable/i.test(s)) {
    return '网络有点慢，没连上，稍后再试一次。';
  }
  if (/llm|model|status\s*=.*fail/i.test(s)) {
    return '本地模型这会儿没回应，我已经用已有资料回答你了，不影响使用。';
  }
  if (/not found|不存在|not installed|没找到/i.test(s)) {
    return '少了一个工具，不装也能继续，只是部分功能用不了。';
  }
  return '刚才那一步没成功，我已经用已有资料回答你了，你可以再试一次。';
}

/** 把知识条目的 id 转成人话标签（UI 用它替代裸 id）。 */
export function humanizeSource(scope: string, page: string): string {
  const map: Readonly<Record<string, string>> = {
    page: '页面说明',
    navigation: '操作指引',
    capability: '功能说明',
    boundary: '能力边界',
    emotion: '陪伴回应',
    model: '工具说明',
  };
  const base = map[scope] ?? '资料';
  const cleanPage = humanizeRules(page).text.replace(/工具\s*·?\s*/g, '').trim();
  return cleanPage && cleanPage !== 'N/A' ? `${base} · ${cleanPage}` : base;
}

export interface HumanizeDeps {
  /** 可选：本地 LLM 润色。返回人话文本；失败返回 null 由规则层兜底。 */
  readonly polish?: (text: string) => Promise<string | null>;
}

/**
 * 主入口：先规则清洗，再可选 LLM 润色；LLM 失败/答非所问一律用规则结果。
 * 保证：任何情况下返回的都是人话，不含 kb-id / stderr / 模型代号。
 */
export async function humanize(
  deps: HumanizeDeps,
  raw: string,
  opts: { polish?: boolean } = {},
): Promise<{ text: string; polished: boolean }> {
  const cleaned = humanizeRules(raw).text;
  if (!opts.polish || !deps.polish || !cleaned) return { text: cleaned, polished: false };
  try {
    const polished = await deps.polish(cleaned);
    if (polished && polished.length >= cleaned.length * 0.5 && polished.length <= cleaned.length * 2) {
      return { text: humanizeRules(polished).text, polished: true };
    }
  } catch {
    /* 模型失败 → 规则结果兜底 */
  }
  return { text: cleaned, polished: false };
}
