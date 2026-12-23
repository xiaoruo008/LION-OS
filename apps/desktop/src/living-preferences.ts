import { useCallback, useEffect, useState } from 'react';

export type SoundBus = 'system' | 'companion' | 'work';

export interface LivingPreferences {
  mode: 'simple' | 'studio';
  greeted: boolean;
  name: string;
  muted: boolean;
  skipAwakening: boolean;
  introMode: 'full' | 'short' | 'off';
  volumes: Record<SoundBus, number>;
  hidden: boolean;
  edge: 'left' | 'right';
  offset: number;
}

const key = 'lion.workspace.preferences';
const defaults: LivingPreferences = {
  mode: 'simple', greeted: false, name: '', muted: false, skipAwakening: false, hidden: false, edge: 'right', offset: 0.7,
  introMode: 'full', volumes: { system: .7, companion: .8, work: .6 },
};

function readPreferences(): LivingPreferences {
  try {
    const stored: Partial<LivingPreferences> = JSON.parse(localStorage.getItem(key) ?? '{}');
    const volumes = { ...defaults.volumes, ...stored.volumes };
    for (const bus of Object.keys(volumes) as SoundBus[]) {
      if (!Number.isFinite(volumes[bus])) volumes[bus] = defaults.volumes[bus];
      volumes[bus] = Math.min(1, Math.max(0, volumes[bus]));
    }
    return { ...defaults, ...stored, introMode: stored.introMode ?? (stored.skipAwakening ? 'off' : 'full'), volumes };
  } catch { return defaults; }
}

export function useLivingPreferences() {
  const [preferences, setPreferences] = useState(readPreferences);
  useEffect(() => {
    const sync = (event: StorageEvent) => { if (event.key === key) setPreferences(readPreferences()); };
    window.addEventListener('storage', sync);
    return () => window.removeEventListener('storage', sync);
  }, []);
  const update = useCallback((patch: Partial<LivingPreferences>) => {
    const next = { ...readPreferences(), ...patch };
    localStorage.setItem(key, JSON.stringify(next));
    setPreferences(next);
  }, []);
  return [preferences, update] as const;
}
