/** Projects a planning receipt into user-facing fields without displaying raw protocol data. */
export function planParagraphs(payload: string | null): string[] {
  const text = payload?.trim() ?? '';
  if (!text) return [];
  const body = text.replace(/^```(?:json)?\s*|\s*```$/g, '');
  if (!body.startsWith('{') && !body.startsWith('[')) return [body];
  try {
    const plan = JSON.parse(body) as Record<string, unknown>;
    if (!plan || typeof plan !== 'object') return [];
    const details = ['audience', 'hook', 'story', 'cta', 'audioPlan', 'answer', 'productFacts', 'unconfirmed',
      'referenceFinding', 'creative', 'salesLogic', 'script', 'shots', 'assetPlan', 'qualityChecks', 'budget', 'nextDecision']
      .flatMap(key => {
        const value=plan[key];
        return (Array.isArray(value)?value:[value]).filter((line):line is string=>typeof line==='string' && !!line.trim());
      });
    const clips = Array.isArray(plan.clips) ? plan.clips.flatMap((clip: unknown, index: number) => {
      if (!clip || typeof clip !== 'object' || !('purpose' in clip) || typeof clip.purpose !== 'string') return [];
      return [`${index + 1}. ${clip.purpose}${'seconds' in clip && typeof clip.seconds === 'number' ? ` · ${clip.seconds}s` : ''}`];
    }) : [];
    return [...details, ...clips];
  } catch { return []; }
}
