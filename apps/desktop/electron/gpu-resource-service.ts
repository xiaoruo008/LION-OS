/** LOOP04 PHASE 4 — 真实 GPU 资源探测（不伪造显存/内存读数）。 */
export interface SystemSnapshot {
  readonly gpuName: string;
  readonly vramTotalGb: number;
  readonly freeVramGb: number;
  readonly freeRamGb: number;
  readonly minimumVramGbForHeavyTask: number;
  readonly observedAt: string;
  readonly source: 'nvidia-smi' | 'UNKNOWN';
}

export interface SnapshotDeps {
  readonly run: (cmd: string, args: readonly string[]) => Promise<string>;
  readonly now: () => string;
}

/** 用 nvidia-smi 读取真实显存；失败时返回 UNKNOWN，不猜测数字。 */
export async function snapshotGpu(deps: SnapshotDeps): Promise<SystemSnapshot> {
  const unknown: SystemSnapshot = {
    gpuName: 'UNKNOWN', vramTotalGb: 0, freeVramGb: 0, freeRamGb: 0,
    minimumVramGbForHeavyTask: 8, observedAt: deps.now(), source: 'UNKNOWN',
  };
  try {
    const out = await deps.run('nvidia-smi', [
      '--query-gpu=name,memory.total,memory.free', '--format=csv,noheader,nounits',
    ]);
    const first = out.split('\n').find((l) => l.trim())?.trim();
    const parts = first?.split(',').map((s) => s.trim()) ?? [];
    if (parts.length < 3) return unknown;
    const total = Number(parts[1]) / 1024;
    const free = Number(parts[2]) / 1024;
    if (!Number.isFinite(total) || !Number.isFinite(free)) return unknown;
    return {
      gpuName: parts[0] ?? 'UNKNOWN',
      vramTotalGb: Math.round(total * 10) / 10,
      freeVramGb: Math.round(free * 10) / 10,
      freeRamGb: 0,
      minimumVramGbForHeavyTask: 8,
      observedAt: deps.now(),
      source: 'nvidia-smi',
    };
  } catch {
    return unknown;
  }
}
