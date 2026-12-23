import { useCallback, useEffect, useRef, useState } from 'react';
import { call } from '../api.ts';
import type { LivingPreferences } from '../living-preferences.ts';
import { moonlightAsset, playCue } from '../moonlight-media.ts';

export function Awakening({ mode, preferences, zh, onFinish }: {
  mode: 'full' | 'short'; preferences: LivingPreferences; zh: boolean; onFinish: () => void;
}) {
  const video = useRef<HTMLVideoElement>(null);
  const closing = useRef(false);
  const fadeTimer = useRef<number | undefined>(undefined);
  const [muted, setMuted] = useState(false);
  const [status, setStatus] = useState<'preparing' | 'playing' | 'leaving'>('preparing');
  const [brand, setBrand] = useState(false);
  const finish = useCallback((immediate = false) => {
    if (closing.current) return;
    closing.current = true;
    video.current?.pause();
    setStatus('leaving');
    const complete = () => { void call('startup:fullscreen', { enabled: false }).catch(() => undefined); onFinish(); };
    if (immediate) complete();
    else fadeTimer.current = window.setTimeout(complete, 350);
  }, [onFinish]);
  useEffect(() => {
    const media = video.current;
    const start = async () => {
      const nativeFullscreen = await call<boolean>('startup:fullscreen', { enabled: true }).catch(() => false);
      if (!nativeFullscreen || closing.current) { finish(true); return; }
      if (media) {
        media.volume = preferences.volumes.system;
        await media.play().catch(() => {
          if (!closing.current) playCue('awaken', preferences);
          finish();
        });
      }
    };
    const key = (event: KeyboardEvent) => { if (event.key === 'Escape') { event.preventDefault(); finish(true); } };
    const visibility = () => { if (document.hidden && !media?.paused) finish(true); };
    void start();
    window.addEventListener('keydown', key);
    document.addEventListener('visibilitychange', visibility);
    const timeout = window.setTimeout(() => finish(), 8_500);
    return () => {
      window.removeEventListener('keydown', key);
      document.removeEventListener('visibilitychange', visibility);
      clearTimeout(timeout);
      clearTimeout(fadeTimer.current);
    };
  }, [finish, preferences]);
  return <div className="moonlight-awakening" data-status={status} aria-label={zh ? 'LION OS 苏醒' : 'LION OS awakening'}>
    <div className="awakening-backdrop" />
    <video ref={video} src={moonlightAsset('awakening_electron_h264_aac.mp4')} muted={muted} playsInline preload="auto"
      onPlaying={() => setStatus('playing')} onEnded={() => finish()}
      onError={() => { if (!closing.current && !muted) playCue('awaken', preferences); finish(); }}
      onTimeUpdate={event => {
        const time = event.currentTarget.currentTime;
        if (time >= (mode === 'short' ? .55 : 1.9)) setBrand(true);
        if (mode === 'short' && time >= 2) finish();
      }} />
    {brand && <strong className="awakening-brand" aria-hidden="true">LION OS</strong>}
    <div className="awakening-controls">
      <button type="button" aria-pressed={muted} onClick={() => setMuted(value => !value)}>{muted ? (zh ? '开声音' : 'Unmute') : (zh ? '静音' : 'Mute')}</button>
      <button type="button" onClick={() => finish(true)}>{zh ? '跳过 (Esc)' : 'Skip (Esc)'}</button>
    </div>
  </div>;
}
