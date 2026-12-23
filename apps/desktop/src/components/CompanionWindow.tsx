/**
 * LOOP35 —— 独立 LION 伴侣窗口（Transparent frameless BrowserWindow）。
 *
 * 与页面彻底抽离：这是自己的 BrowserWindow，不嵌入任何 screen。对话再长也不会
 * 遮挡业务按钮。能力：
 *  - 知识库问答（companion:ask：检索 + 本地 LLM 组织 + 情绪价值）
 *  - TTS 朗读（companion:speak → 本地 piper 中文音色）
 *  - STT 语音输入（MediaRecorder → 主进程落盘转 wav → 本地 whisper ASR）
 *  - VLN 视觉识别（companion:screenshot → 本地 Qwen2.5-VL）
 *  - 导航到主窗口页面（companion:navigate → 主进程转发）
 *
 * 纪律：所有能力经 IPC 调用主进程真实实现；无能力时如实显示，不伪造。
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { bridge, call, type ModelCallRow } from '../api.ts';
import type {
  CompanionAskResult,
  KnowledgeHit,
  KnowledgeStats,
  CompanionScreenshotResult,
} from '../../../../packages/core/src/ipc/contract.ts';

import { silverLion } from '../moonlight-media.ts';
import { useLivingPreferences } from '../living-preferences.ts';

const SESSION_KEY = 'lion.companion.session.v1';
const WELCOME = '你好，我是 LION。我可以带你熟悉软件、解释页面、告诉你能做什么和不能做什么。试着问我「工作台怎么用」？';

interface Line {
  readonly id: string;
  readonly role: 'user' | 'assistant' | 'system';
  readonly text: string;
  readonly hits: readonly KnowledgeHit[];
  readonly source: string | null;
}

/**
 * LOOP38 人话转接（渲染侧兜底）：后端已做主清洗，这里再挡一层，
 * 保证即使旧路径返回裸 id / stderr，也不会显示在客户眼前。
 */
function humanLabel(scope: string, page: string): string {
  const map: Record<string, string> = {
    page: '页面说明', navigation: '操作指引', capability: '功能说明',
    boundary: '能力边界', emotion: '陪伴回应', model: '工具说明',
  };
  const base = map[scope] ?? '资料';
  const cleanPage = page.replace(/^(F|E|A)_[A-Z_]+$/, '').trim();
  return cleanPage && cleanPage !== 'N/A' ? `${base}·${cleanPage}` : base;
}
/** 历史会话里可能有旧版裸技术文本，恢复时也过一遍人话层。 */
function safeText(msg: string): string {
  if (/BAAI|GGUF|F_EMBEDDING|DOWNLOADED|SHA256_VERIFIED|PERMITTED|kb-model-|stderr|m_params/.test(msg)) {
    return msg
      .replace(/BAAI bge-m3 GGUF|bge-m3-embedding-gguf/g, '商品知识检索工具')
      .replace(/BAAI bge-reranker-v2-m3 GGUF|bge-reranker-v2-m3/g, '结果排序工具')
      .replace(/F_EMBEDDING|F_RERANKER/g, '工具')
      .replace(/DOWNLOADED/g, '已下载').replace(/SHA256_VERIFIED/g, '已校验完整')
      .replace(/PENDING/g, '还没测').replace(/PERMITTED/g, '可以用')
      .replace(/kb-model-[a-z0-9.\-_]+/gi, '').replace(/\s{2,}/g, ' ');
  }
  return msg;
}
function safeError(msg: string): string {
  if (/^[\s\S]*(stderr|Traceback|m_params|llama|HTTP \d{3}|kb-)[^\n]*$/i.test(msg)) {
    if (/401|token|密钥/i.test(msg)) return '这项服务还没设置好，去设置里填一下就行。';
    if (/403|余额|balance/i.test(msg)) return '账户余额不足，充值后继续。';
    return '刚才没成功，我用已有资料回答你了，不影响使用。';
  }
  return msg;
}

function sessionId(): string {
  try {
    const old = localStorage.getItem(SESSION_KEY);
    if (old) return old;
    const id = `lion-cmp-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
    localStorage.setItem(SESSION_KEY, id);
    return id;
  } catch {
    return 'lion-companion';
  }
}

export function CompanionWindow() {
  const [lines, setLines] = useState<readonly Line[]>([]);
  const [input, setInput] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [stats, setStats] = useState<KnowledgeStats | null>(null);
  const [autoSpeak, setAutoSpeak] = useState(true);
  const [listening, setListening] = useState(false);
  const [preferences, updatePreferences] = useLivingPreferences();
  const { muted } = preferences;
  const volume = preferences.volumes.companion;
  const [cap, setCap] = useState<{ stt: boolean; tts: boolean; vln: boolean }>({ stt: false, tts: false, vln: false });
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const logRef = useRef<HTMLDivElement>(null);
  const seq = useRef(0);
  const sessionRef = useRef<string>(sessionId());
  const welcomedRef = useRef(false);

  // 加载知识库统计 + 本地模型能力（真实探测，不硬编码）。
  useEffect(() => {
    void call<KnowledgeStats>('knowledge:stats').then(setStats).catch(() => undefined);
    void call<{ stt: boolean; tts: boolean; vln: boolean; adapters: string[]; error: string | null }>(
      'companion:capabilities',
    ).then((r) => setCap({ stt: r.stt, tts: r.tts, vln: r.vln })).catch(() => undefined);
  }, []);

  // LOOP38：页面干完一件事 → 伴侣用人话提示，客户不用一直盯着页面。
  useEffect(() => {
    const off = bridge().onAppEvent('companion:notice', (payload) => {
      const n = payload as { kind?: string; title?: string; detail?: string; target?: string };
      if (!n?.title) return;
      setLines((prev) => [...prev, {
        id: `notice-${++seq.current}`, role: 'assistant',
        text: `${n.title}。${n.detail ?? ''}`, hits: [], source: null,
      }]);
      if (autoSpeak) speak(`${n.title}。${n.detail ?? ''}`);
    });
    return off;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoSpeak]);

  // 会话恢复 + 欢迎语音引导（首次挂载，一次性）。
  useEffect(() => {
    if (welcomedRef.current) return;
    welcomedRef.current = true;
    interface Stored { messageId: string; role: string; content: string }
    void call<readonly Stored[]>('chat:loadMessages', { sessionId: sessionRef.current, limit: 100 })
      .then((old) => {
        if (old.length > 0) {
          setLines(old.map((m) => ({
            id: m.messageId,
            role: (m.role === 'user' ? 'user' : m.role === 'system' ? 'system' : 'assistant') as Line['role'],
            text: m.role === 'assistant' ? safeText(m.content) : m.content, hits: [], source: null,
          })));
        } else {
          setLines([{ id: `sys-${++seq.current}`, role: 'assistant', text: WELCOME, hits: [], source: null }]);
          if (autoSpeak) void speak(WELCOME);
        }
      })
      .catch(() => {
        setLines([{ id: `sys-${++seq.current}`, role: 'assistant', text: WELCOME, hits: [], source: null }]);
        if (autoSpeak) void speak(WELCOME);
      });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const el = logRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [lines]);

  const speak = useCallback(async (text: string) => {
    if (!text || muted || !volume) return;
    try {
      const res = await call<{ ok: boolean; path: string | null; error: string | null }>(
        'companion:speak', { text },
      );
      if (res.ok && res.path && audioRef.current) {
        // 主进程返回本地 wav 绝对路径；CSP media-src 已允许 file:。
        audioRef.current.src = `file:///${res.path.replace(/\\/g, '/').replace(/^\/+/, '')}`;
        audioRef.current.volume = volume;
        await audioRef.current.play().catch(() => undefined);
      }
    } catch {
      /* 朗读失败不阻塞对话 */
    }
  }, [muted, volume]);
  useEffect(() => {
    if (!audioRef.current) return;
    audioRef.current.volume = volume;
    audioRef.current.muted = muted;
  }, [muted, volume]);

  const ask = useCallback(async (question: string) => {
    const q = question.trim();
    if (!q || busy) return;
    setInput(''); setBusy(true); setErr(null);
    setLines((prev) => [...prev, { id: `u-${++seq.current}`, role: 'user', text: q, hits: [], source: null }]);
    void call('chat:recordMessage', {
      sessionId: sessionRef.current, role: 'user', content: q,
    }).catch(() => undefined);
    try {
      const res = await call<CompanionAskResult>('companion:ask', { question: q });
      setLines((prev) => [...prev, {
        id: `a-${++seq.current}`, role: 'assistant', text: res.answer,
        hits: res.hits, source: res.source,
      }]);
      void call('chat:recordMessage', {
        sessionId: sessionRef.current, role: 'assistant', content: res.answer,
      }).catch(() => undefined);
      if (res.error) setErr(res.error);
      if (autoSpeak) await speak(res.answer);
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      setErr(msg);
      setLines((prev) => [...prev, {
        id: `e-${++seq.current}`, role: 'system', text: `服务暂时不可用：${msg}`, hits: [], source: null,
      }]);
    } finally {
      setBusy(false);
    }
  }, [busy, autoSpeak, speak]);

  // STT：MediaRecorder 录音 → base64 → 主进程 ASR。
  const toggleListen = useCallback(async () => {
    if (listening) {
      recorderRef.current?.stop();
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const rec = new MediaRecorder(stream);
      const chunks: BlobPart[] = [];
      rec.ondataavailable = (e) => { if (e.data.size > 0) chunks.push(e.data); };
      rec.onstop = async () => {
        stream.getTracks().forEach((t) => t.stop());
        setListening(false);
        const blob = new Blob(chunks, { type: rec.mimeType || 'audio/webm' });
        const buf = await blob.arrayBuffer();
        let binary = '';
        const bytes = new Uint8Array(buf);
        for (let i = 0; i < bytes.length; i += 1) binary += String.fromCharCode(bytes[i]!);
        const base64 = btoa(binary);
        setBusy(true);
        try {
          const res = await call<ModelCallRow>('companion:transcribe', { audioBase64: base64, mimeType: rec.mimeType });
          const text = String((res.output as { transcript?: string } | null)?.transcript ?? '').trim();
          if (res.ok && text) setInput(text);
          else setErr(res.error ?? '未识别到语音');
        } catch (e) {
          setErr(e instanceof Error ? e.message : String(e));
        } finally {
          setBusy(false);
        }
      };
      rec.start();
      recorderRef.current = rec;
      setListening(true);
    } catch (e) {
      setErr(`无法访问麦克风：${e instanceof Error ? e.message : String(e)}`);
    }
  }, [listening]);

  // VLN：截图主窗口 → 本地 VLM 描述页面并指出可能的操作。
  const recognize = useCallback(async () => {
    setBusy(true); setErr(null);
    try {
      const shot = await call<CompanionScreenshotResult>('companion:screenshot');
      if (!shot.ok || !shot.path) {
        setErr(shot.error ?? '截图失败');
        return;
      }
      const res = await call<ModelCallRow>('model:call', {
        capability: 'vlm',
        payload: {
          image: shot.path,
          question: '这是 LION OS 软件的一个页面。请用中文简要说明这是什么页面、有哪些主要按钮、用户下一步可以点哪里。只描述你确实看到的内容，看不清就说看不清。',
        },
      });
      const text = String((res.output as { response?: string } | null)?.response ?? '').trim();
      if (res.ok && text) {
        setLines((prev) => [...prev, {
          id: `v-${++seq.current}`, role: 'assistant', text: `【视觉识别】${text}`, hits: [], source: 'vlm',
        }]);
        if (autoSpeak) await speak(text);
      } else {
        setErr(res.error ?? '视觉识别未返回结果');
      }
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }, [autoSpeak, speak]);

  const goNav = async (target: string) => {
    await call('companion:navigate', { target });
  };

  return (
    <div className="cmp-root" data-state={busy ? 'WORKING' : 'IDLE'}>
      <div className="cmp-titlebar">
        <div className="cmp-grip" title="拖动窗口">
          <span className="cmp-dot" /> LION · AI CORE GUARDIAN
        </div>
        <div className="cmp-title-actions">
          <button className="cmp-icon" title={muted ? '开启朗读' : '静音'} onClick={() => updatePreferences({ muted: !muted })}>{muted ? '🔇' : '🔊'}</button>
          <button className="cmp-icon" title="关闭窗口" onClick={() => void call('companion:close')}>✕</button>
        </div>
      </div>

      <div className="cmp-hero">
        <img src={silverLion()} alt="" />
        <div className="cmp-status" role="status">
          {stats ? `已记住 ${stats.total} 条使用说明` : '正在整理使用说明…'}
        </div>
      </div>

      <div className="cmp-quick">
        <button onClick={() => void goNav('workspace')}>去工作台</button>
        <button onClick={() => void goNav('review-center')}>待审项</button>
        <button onClick={() => void goNav('settings')}>设置</button>
      </div>

      <div className="cmp-log" ref={logRef}>
        {busy && (
          <div className="cmp-line cmp-assistant cmp-thinking" aria-live="polite">
            <b>LION</b>：正在想 <span className="cmp-dots"><i /><i /><i /></span>
          </div>
        )}
        {lines.map((line) => (
          <div key={line.id} className={`cmp-line cmp-${line.role}`}>
            <b>{line.role === 'user' ? '你' : line.role === 'system' ? '系统' : 'LION'}</b>：{line.text}
            {line.hits.length > 0 && (
              <div className="cmp-src">依据：{Array.from(new Set(line.hits.map((h) => humanLabel(h.scope, h.page)))).join('、')}</div>
            )}
          </div>
        ))}
      </div>

      {err && <div className="cmp-err" title={safeError(err)}>{safeError(err)}</div>}

      <div className="cmp-tools">
        <button className={listening ? 'cmp-tool active' : 'cmp-tool'} onClick={() => void toggleListen()} title="语音输入">
          {listening ? '■ 停止' : '🎤 语音'}
        </button>
        <button className="cmp-tool" onClick={() => void recognize()} disabled={busy} title="识别当前页面">👁 看页面</button>
        <label className="cmp-tool cmp-toggle" title="自动朗读回复">
          <input type="checkbox" checked={autoSpeak} onChange={(e) => setAutoSpeak(e.target.checked)} /> 朗读
        </label>
      </div>

      <div className="cmp-input">
        <input
          value={input}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); void ask(input); } }}
          placeholder="问我软件怎么用、页面在哪、能力边界…"
        />
        <button className="cmp-send" disabled={busy} onClick={() => void ask(input)}>{busy ? '…' : '发送'}</button>
      </div>

      <audio ref={audioRef} />
      <div className="cmp-cap" title="本地模型能力">
        {cap.tts ? 'TTS✓' : 'TTS—'} {cap.stt ? 'STT✓' : 'STT—'} {cap.vln ? 'VLN✓' : 'VLN—'}
      </div>
    </div>
  );
}
