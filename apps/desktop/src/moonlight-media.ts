import { useEffect, useRef } from 'react';
import type { LivingPreferences, SoundBus } from './living-preferences.ts';
import type { BusinessTaskEvent } from '../../../packages/core/src/ipc/task-event.ts';

export function moonlightAsset(file: string): string {
  return new URL(`moonlight/${file}`, document.baseURI).href;
}

export const silverLion = () => moonlightAsset('assets/lion.png');

const soundBuses = { awaken: 'system', accept: 'system', complete: 'work', remind: 'system', sleep: 'companion', greeting: 'companion' } as const;
type Cue = keyof typeof soundBuses;
let playing: { audio: HTMLAudioElement; bus: SoundBus } | undefined;

export function updateCueVolumes(preferences: LivingPreferences) {
  if (!playing) return;
  const { audio, bus } = playing;
  audio.volume = preferences.volumes[bus];
  if (!audio.volume || (bus === 'companion' && (preferences.muted || preferences.hidden))) audio.pause();
}

export function playCue(cue: Cue, preferences: LivingPreferences) {
  const bus = soundBuses[cue];
  const volume = preferences.volumes[bus];
  if (!volume || document.hidden || (bus === 'companion' && (preferences.muted || preferences.hidden))) return;
  playing?.audio.pause();
  const audio = new Audio(moonlightAsset(`sounds/${cue}.wav`));
  audio.volume = volume;
  playing = { audio, bus };
  void audio.play().catch(() => { if (playing?.audio === audio) playing = undefined; });
}

export function useWorkspaceSound(event: BusinessTaskEvent | null, preferences: LivingPreferences, intro: boolean) {
  const heard = useRef<BusinessTaskEvent | null>(null);
  useEffect(() => {
    if (!event || heard.current === event) return;
    heard.current = event;
    if (intro) return;
    if (event.phase === 'COMPLETED') playCue('complete', preferences);
    else if (event.phase === 'FAILED' || event.phase === 'WAITING_CONFIRMATION') playCue('remind', preferences);
    else if (event.operation === 'hermes:submit') playCue('accept', preferences);
  }, [event, preferences, intro]);
  useEffect(() => { updateCueVolumes(preferences); }, [preferences]);
  useEffect(() => {
    const visibility = () => {
      document.documentElement.classList.toggle('moonlight-paused', document.hidden);
      if (document.hidden) playing?.audio.pause();
    };
    document.addEventListener('visibilitychange', visibility);
    visibility();
    return () => document.removeEventListener('visibilitychange', visibility);
  }, []);
}
