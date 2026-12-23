import { useEffect, useRef, useState, type PointerEvent } from 'react';
import { call } from '../api.ts';
import { useApp } from '../ctx.tsx';
import type { LivingPreferences } from '../living-preferences.ts';
import { useLocalDictation } from '../use-local-dictation.ts';
import { playCue, silverLion } from '../moonlight-media.ts';
import { companionActivityEvent, type BusinessTaskEvent, type CompanionActivity, type SpeechPhase } from '../../../../packages/core/src/ipc/task-event.ts';
import type { CompanionAskResult } from '../../../../packages/core/src/ipc/contract.ts';

export type LivingPhase = 'idle' | 'researching' | 'planning' | 'rendering' | 'review' | 'failed';
const activities = {
  idle: ['随时可以问我', 'Ask me anytime'], researching: ['正在分析参考', 'Analyzing reference'],
  planning: ['正在整理方案', 'Planning the work'], rendering: ['正在制作草稿', 'Making the draft'],
  review: ['等待你审核', 'Waiting for your review'], failed: ['需要处理后继续', 'Needs attention'],
};
export const taskLabels: Record<BusinessTaskEvent['phase'], readonly [string, string]> = {
  ANALYZING: ['正在分析资料', 'Analyzing materials'], RESEARCHING: ['正在研究参考', 'Researching references'],
  PLANNING: ['正在整理和核对方案', 'Planning and checking the proposal'],
  GENERATING: ['正在生成素材', 'Generating media'], EDITING: ['正在剪辑', 'Editing'],
  REVIEWING: ['正在核对作品', 'Checking work'], WAITING_CONFIRMATION: ['等待你确认', 'Waiting for your confirmation'],
  COMPLETED: ['这一步已完成', 'This step is complete'], FAILED: ['这一步需要处理后再继续', 'This step needs attention'],
};

export function LivingCompanion({ screen, ready, phase, taskEvent, preferences, onPreference, onPrepareTask }: {
  screen: string; ready: boolean; phase: LivingPhase; preferences: LivingPreferences;
  taskEvent: BusinessTaskEvent | null;
  onPreference: (patch: Partial<LivingPreferences>) => void;
  onPrepareTask: (goal: string) => void;
}) {
  const app = useApp();
  const zh = app.lang === 'zh';
  const [expanded, setExpanded] = useState(false);
  const [sleeping, setSleeping] = useState(false);
  const [input, setInput] = useState('');
  const [name, setName] = useState('');
  const [answer, setAnswer] = useState('');
  const [answerHint, setAnswerHint] = useState('');
  const [businessGoal, setBusinessGoal] = useState('');
  const [asking, setAsking] = useState(false);
  const [speaking, setSpeaking] = useState(false);
  const [speechPhase, setSpeechPhase] = useState<SpeechPhase>('IDLE');
  const [position, setPosition] = useState<{ x: number; y: number } | null>(null);
  const audio = useRef<HTMLAudioElement>(null);
  const greetingSpoken = useRef(false);
  const speech = useRef(0);
  const request = useRef(0);
  const drag = useRef<{ start: number; moved: boolean } | null>(null);
  const launchMessage = zh ? 'LION OS 已经苏醒。主人，请问我该怎么称呼你？'
    : 'LION OS is awake. I’m your AI work companion. What should I call you?';
  const voice = useLocalDictation(app.lang, text => preferences.greeted ? setInput(text) : setName(text),
    () => setAnswer(zh ? '这次没有听清，你可以直接输入。' : 'I couldn’t transcribe that. You can type instead.'));

  function stopVoice() {
    speech.current++;
    if (audio.current && !audio.current.paused && !audio.current.ended) setSpeechPhase('INTERRUPTED');
    audio.current?.pause();
    setSpeaking(false);
  }
  async function say(text: string) {
    if (preferences.muted || preferences.hidden || !preferences.volumes.companion || document.hidden || !text) return;
    if (audio.current && !audio.current.paused && !audio.current.ended) setSpeechPhase('INTERRUPTED');
    const current = ++speech.current;
    audio.current?.pause();
    try {
      const sound = await call<{ ok: boolean; path: string | null }>('companion:speak', { text, lang: app.lang });
      if (speech.current !== current || document.hidden || !sound.ok || !sound.path || !audio.current) return;
      audio.current.src = `file:///${encodeURI(sound.path.replace(/\\/g, '/'))}`;
      await audio.current.play();
    } catch { if (speech.current === current) setSpeaking(false); }
  }

  useEffect(() => {
    if (!ready || preferences.hidden || greetingSpoken.current) return;
    greetingSpoken.current = true;
    if (!preferences.greeted) setExpanded(true);
    if (!preferences.greeted || preferences.name) {
      playCue('greeting', preferences);
      void say(preferences.greeted ? (zh ? `${preferences.name}，欢迎回来。` : `Welcome back, ${preferences.name}.`) : launchMessage);
    }
  }, [ready, preferences.greeted, preferences.hidden]);
  useEffect(() => {
    request.current++;
    speech.current++;
    setAsking(false);
    setAnswer('');
    setAnswerHint('');
    setBusinessGoal('');
    audio.current?.pause();
    setSpeaking(false);
  }, [app.projectId]);
  useEffect(() => {
    if (audio.current) audio.current.volume = preferences.volumes.companion;
    if (preferences.muted || preferences.hidden || !preferences.volumes.companion) stopVoice();
  }, [preferences.muted, preferences.hidden, preferences.volumes.companion]);
  useEffect(() => {
    const visibility = () => { if (document.hidden) stopVoice(); };
    document.addEventListener('visibilitychange', visibility);
    return () => document.removeEventListener('visibilitychange', visibility);
  }, []);

  async function ask() {
    const question = input.trim();
    if (!question || asking) return;
    setAsking(true);
    setInput('');
    setAnswerHint('');
    setBusinessGoal('');
    const id = ++request.current;
    const context = screen === 'workspace' ? (zh ? '工作台' : 'Workspace') : ({ products: '商品资料', works: '我的作品',
      timeline: '时间线', 'review-center': '交付审核', settings: '设置', projects: '我的工作', learning: '我的记忆' }[screen] ?? '专业工作区');
    const known = /(?:上传|导入|attach|upload).*(?:产品|商品|图|product)|(?:产品|商品).*(?:上传|导入)/i.test(question);
    const wantsWork = /^(?:请\s*)?(?:帮我\s*)?(?:做|制作|剪|生成|创建)|^(?:please\s+)?(?:make|create|render|edit)\b/i;
    if (!known && wantsWork.test(question) && /广告|图片|视频|短片|素材|ad\b|photo|image|video/i.test(question)) {
      setBusinessGoal(question);
      setAnswer(zh ? '把这个目标带到工作台，核对素材后就能提交。' : 'Bring this goal to the workspace, then confirm the materials before submitting.');
      setAsking(false);
      return;
    }
    try {
      const result = known ? { answer: screen === 'products'
        ? (zh ? '在当前商品页确认商品信息。导入文件时，可以返回「开始新工作」，点输入框旁的「+」，加入商品图片后检查附件标签。' : 'Confirm the product details here. To attach a file, open Start work, select +, then check the attachment label.')
        : (zh ? '打开「开始新工作」，点输入框旁的「+」选择本地文件。导入后，在文件旁核对「商品主图」或「商品详情」标签。' : 'Open Start work, select +, pick the file, then check its Product photo or Product details label.'), source: 'guide' }
        : await call<CompanionAskResult>('companion:ask', {
          question: `${question}\n当前页面：${context}。${taskEvent ? `当前进度：${taskLabels[taskEvent.phase][zh ? 0 : 1]}。` : `工作状态：${activities[phase][zh ? 0 : 1]}。`}${app.projects.find(project=>project.projectId===app.projectId)?.name ? `工作名称：${app.projects.find(project=>project.projectId===app.projectId)?.name}。` : ''}`, projectId: app.projectId, lang: app.lang,
        });
      if (id !== request.current) return;
      setAnswer(result.answer);
      if (result.source === 'knowledge') setAnswerHint(zh ? '暂时无法整理新答复，以下来自软件使用说明。' : 'I couldn’t compose a fresh reply. This answer comes from the software guide.');
      void say(result.answer);
    } catch {
      if (id === request.current) setAnswer(zh ? '说明暂不可用。你仍可以在工作台继续操作。' : 'Help is temporarily unavailable. You can continue working.');
    } finally { if (id === request.current) setAsking(false); }
  }

  function startDrag(event: PointerEvent<HTMLButtonElement>) {
    if (event.button !== 0) return;
    drag.current = { start: event.clientX, moved: false };
    event.currentTarget.setPointerCapture(event.pointerId);
  }
  function moveDrag(event: PointerEvent<HTMLButtonElement>) {
    if (!drag.current) return;
    if (Math.abs(event.clientX - drag.current.start) > 6 || Math.abs(event.movementY) > 5) drag.current.moved = true;
    if (drag.current.moved) setPosition({ x: event.clientX, y: event.clientY });
  }
  function finishDrag(event: PointerEvent<HTMLButtonElement>) {
    if (drag.current?.moved) {
      onPreference({ edge: event.clientX < innerWidth / 2 ? 'left' : 'right', offset: Math.min(.86, Math.max(.22, event.clientY / innerHeight)) });
    }
    setPosition(null);
  }
  const state = !ready ? 'waking' : speaking ? 'speaking' : sleeping ? 'sleeping' : voice.state === 'recording' ? 'listening' : asking ? 'planning' : phase;
  const taskPhase = taskEvent?.phase ?? (phase === 'review' ? 'WAITING_CONFIRMATION' : phase === 'failed' ? 'FAILED' : 'IDLE');
  const companionPhase: CompanionActivity['phase'] = !ready ? 'STARTING' : voice.state === 'recording' ? 'LISTENING' : sleeping ? 'SLEEPING' : taskPhase;
  useEffect(() => {
    const detail: CompanionActivity = { version: 1, phase: companionPhase, speech: { phase: speechPhase, muted: preferences.muted } };
    window.dispatchEvent(new CustomEvent(companionActivityEvent, { detail }));
  }, [companionPhase, speechPhase, preferences.muted]);
  const i = zh ? 0 : 1;

  return <>
    <audio ref={audio} onPlay={() => { setSpeaking(true); setSpeechPhase('PLAYING'); }}
      onEnded={() => { setSpeaking(false); setSpeechPhase('ENDED'); }} onPause={() => setSpeaking(false)} />
    {!preferences.hidden && <aside className={`living-companion dock-${preferences.edge}`} data-phase={state} data-activity={companionPhase}
      data-speech={speechPhase} data-muted={preferences.muted}
      style={position ? { left: position.x - 56, top: position.y } : { top: `${preferences.offset * 100}vh` }}>
      <button type="button" className="lion-drag" aria-label={zh ? '打开或移动 LION 伴侣' : 'Open or move LION'}
        aria-expanded={expanded} onPointerDown={startDrag} onPointerMove={moveDrag} onPointerUp={finishDrag}
        onPointerCancel={() => { drag.current = null; setPosition(null); }}
        onClick={() => { if (!drag.current?.moved) { setSleeping(false); setExpanded(open => !open); } drag.current = null; }}>
        <span className="lion-halo" /><img className="living-lion-art moonlight-lion" src={silverLion()} alt="" />
      </button>
      <span className="living-companion-caption">{!ready ? (zh ? '正在准备' : 'Starting up') : sleeping ? (zh ? '休息中' : 'Resting') : taskEvent ? taskLabels[taskEvent.phase][i] : activities[phase][i]}</span>
      {expanded && <section className="lion-dialog" aria-label="LION">
        <header><strong>LION</strong><button type="button" onClick={() => { stopVoice(); setExpanded(false); }} aria-label={zh ? '收起伴侣' : 'Collapse companion'}>×</button></header>
        {!preferences.greeted && ready ? <>
          <p>{launchMessage}</p>
          <form onSubmit={event => { event.preventDefault(); onPreference({ greeted: true, name: name.trim().slice(0, 36) }); }}>
            <input aria-label={zh ? '称呼' : 'Name'} value={name} onChange={event => setName(event.target.value)} maxLength={36} placeholder={zh ? '输入你喜欢的称呼' : 'Your preferred name'} />
            <button type="submit">{zh ? '确认' : 'Save'}</button>
            <button type="button" onClick={() => { stopVoice(); onPreference({ greeted: true }); }}>{zh ? '跳过' : 'Skip'}</button>
          </form>
        </> : <>
          <p aria-live="polite">{answer || (ready ? (preferences.name ? (zh ? `${preferences.name}，有什么我可以帮你？` : `How can I help, ${preferences.name}?`) : activities[phase][i]) : (zh ? '本地服务正在准备。' : 'Local services are starting.'))}</p>
          {answerHint && <p role="status">{answerHint}</p>}
          {businessGoal && <button type="button" onClick={() => { onPrepareTask(businessGoal); setBusinessGoal(''); setExpanded(false); }}>{zh ? '带到工作台' : 'Open in workspace'}</button>}
          <form onSubmit={event => { event.preventDefault(); void ask(); }}>
            <input aria-label={zh ? '问 LION' : 'Ask LION'} value={input} onChange={event => setInput(event.target.value)} />
            <button disabled={!ready || asking || !input.trim()}>{asking ? '…' : (zh ? '问问' : 'Ask')}</button>
          </form>
        </>}
        <div className="lion-tools">
          <button type="button" disabled={!ready || voice.state === 'opening' || voice.state === 'transcribing'} onClick={() => void voice.record()}>{voice.state === 'recording' ? (zh ? '结束录音' : 'Finish recording') : voice.state === 'transcribing' ? (zh ? '正在转写…' : 'Transcribing…') : (zh ? '语音输入' : 'Dictate')}</button>
          {voice.state !== 'idle' && <button type="button" onClick={() => voice.cancel()}>{zh ? '取消录音' : 'Cancel'}</button>}
          {speaking && <button type="button" onClick={stopVoice}>{zh ? '停止播报' : 'Stop speaking'}</button>}
          <details className="lion-compact-menu"><summary aria-label={zh ? '伴侣选项' : 'Companion options'}>···</summary><div>
            <button type="button" aria-pressed={preferences.muted} onClick={() => onPreference({ muted: !preferences.muted })}>{preferences.muted ? (zh ? '打开语音' : 'Unmute') : (zh ? '静音' : 'Mute')}</button>
            <button type="button" onClick={() => { stopVoice(); playCue('sleep', preferences); setSleeping(true); setExpanded(false); }}>{zh ? '休息' : 'Rest'}</button>
            <button type="button" onClick={() => { stopVoice(); voice.cancel(); setExpanded(false); onPreference({ hidden: true }); }}>{zh ? '隐藏' : 'Hide'}</button>
            <button type="button" onClick={() => { setName(preferences.name); onPreference({ greeted: false }); }}>{zh ? '修改称呼' : 'Change name'}</button>
            {app.advanced && <button type="button" onClick={() => { stopVoice(); void call('companion:open'); }}>{zh ? '独立伴侣窗' : 'Companion window'}</button>}
          </div></details>
        </div>
      </section>}
    </aside>}
  </>;
}
