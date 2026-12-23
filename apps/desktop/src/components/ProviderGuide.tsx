import { Fragment, useEffect, useRef, useState } from 'react';
import { call } from '../api.ts';
import moyu from '../provider-guides/MOYU_AI.md?raw';
import longxiabot from '../provider-guides/LONGXIABOT_ZEROFA.md?raw';
import minimax from '../provider-guides/MINIMAX.md?raw';
import neodomain from '../provider-guides/NEODOMAIN_NEOWOW.md?raw';

const guides = [
  { label: 'LongXiaBot / ZeroFA', name: 'longxiabot', source: longxiabot },
  { label: '魔芋 AI', name: 'moyu', source: moyu },
  { label: 'MiniMax', name: 'minimax', source: minimax },
  { label: 'NeoDomain', name: 'neodomain', source: neodomain },
];

function stepText(step: string) {
  const links = /\[([^\]]*)\]\((https:\/\/[^)]+)\)|\[[^\]]*\]\(\/D:\/[^)]+\)/g;
  let cursor = 0;
  const parts = [];
  for (const match of step.matchAll(links)) {
    const position = match.index ?? cursor;
    parts.push(step.slice(cursor, position).replaceAll('`', ''));
    if (match[1] && match[2]) parts.push(<a key={position} href={match[2]} target="_blank" rel="noreferrer">{match[1]}</a>);
    cursor = position + match[0].length;
  }
  parts.push(step.slice(cursor).replaceAll('`', ''));
  return parts.map((part, index) => <Fragment key={index}>{part}</Fragment>);
}

export function ProviderGuide() {
  const [name, setName] = useState('longxiabot');
  const [speech, setSpeech] = useState('');
  const [speaking, setSpeaking] = useState(false);
  const audio = useRef<HTMLAudioElement>(null);
  const request = useRef(0);
  const guide = guides.find(item => item.name === name) ?? guides[0]!;
  const steps = [...guide.source.matchAll(/^\d+\. (.+)$/gm)].map(match => match[1] ?? '');
  const narration = guide.source.match(/^\*\*狮王语音稿\*\*\s*(.+)$/m)?.[1]?.trim() ?? '';
  const stop = () => {
    request.current++;
    audio.current?.pause();
    setSpeaking(false);
  };
  useEffect(() => {
    const player = audio.current;
    const hide = () => { if (document.hidden) stop(); };
    document.addEventListener('visibilitychange', hide);
    return () => {
      request.current++;
      player?.pause();
      document.removeEventListener('visibilitychange', hide);
    };
  }, []);
  async function read() {
    const current = ++request.current;
    setSpeaking(true);
    setSpeech('正在准备朗读…');
    try {
      const result = await call<{ ok: boolean; path: string | null }>('companion:speak', { text: narration, lang: 'zh' });
      if (current !== request.current) return;
      if (!result.ok || !result.path || !audio.current) throw new Error();
      audio.current.src = `file:///${encodeURI(result.path.replaceAll('\\', '/'))}`;
      await audio.current.play();
      if (current === request.current) setSpeech('');
    } catch {
      if (current === request.current) {
        setSpeaking(false);
        setSpeech('本地语音当前不可用，可继续查看图文。');
      }
    }
  }
  return <details className="col" onToggle={event => { if (!event.currentTarget.open && speaking) stop(); }}>
    <summary>狮王引导</summary>
    <label>平台 <select value={name} onChange={event => { stop(); setSpeech(''); setName(event.target.value); }}>
      {guides.map(item => <option value={item.name} key={item.name}>{item.label}</option>)}
    </select></label>
    <img src={`./provider-guides/${guide.name}.png`} width="1200" height="320"
      style={{ width: '100%', height: 'auto' }} alt={`${guide.label} 导航示意`} loading="lazy" />
    <ol>{steps.map((step, index) => <li key={index}>{stepText(step)}</li>)}</ol>
    <div className="row">
      <button type="button" className="btn sm" onClick={() => speaking ? stop() : void read()}>{speaking ? '停止朗读' : '狮王朗读'}</button>
      {speech && <span role="status">{speech}</span>}
    </div>
    <audio ref={audio} onEnded={() => setSpeaking(false)} />
  </details>;
}
