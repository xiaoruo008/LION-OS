import type { LivingPreferences, SoundBus } from '../living-preferences.ts';

export function WorkspaceAppearance({ preferences, update, zh }: {
  preferences: LivingPreferences; update: (patch: Partial<LivingPreferences>) => void; zh: boolean;
}) {
  const buses: { name: SoundBus; label: string }[] = [
    { name: 'system', label: zh ? '系统提示音' : 'System sounds' },
    { name: 'companion', label: zh ? '伴侣语音' : 'Companion voice' },
    { name: 'work', label: zh ? '作品声音' : 'Work audio' },
  ];
  return <section className="ds-card workspace-appearance">
    <h2>{zh ? '开场与声音' : 'Startup and sound'}</h2>
    <label>{zh ? '苏醒动画' : 'Awakening'} <select value={preferences.introMode}
      onChange={event => { const introMode = event.target.value as LivingPreferences['introMode']; update({ introMode, skipAwakening: introMode === 'off' }); }}>
      <option value="full">{zh ? '完整' : 'Full'}</option><option value="short">{zh ? '简短' : 'Short'}</option><option value="off">{zh ? '关闭' : 'Off'}</option>
    </select></label>
    {buses.map(({ name, label }) => <label key={name}>{label} <input type="range" min={0} max={100}
      value={Math.round(preferences.volumes[name] * 100)}
      onChange={event => update({ volumes: { ...preferences.volumes, [name]: Number(event.target.value) / 100 } })} /></label>)}
  </section>;
}
