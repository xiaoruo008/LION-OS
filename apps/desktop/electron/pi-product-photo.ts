import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import type { WorkerSupervisor } from './worker-supervisor.ts';
import type { WorksRepo } from './works-repo.ts';

interface PhotoSpecialistDeps {
  repo: Pick<WorksRepo, 'getAsset'>;
  worker: Pick<WorkerSupervisor, 'request'>;
  assetPath: (projectId: string, relPath: string) => string;
}

/** PI receives a project asset ID and returns evidence. It cannot submit work or approve product facts. */
export async function observePiProductPhoto(projectId: string, assetId: string, deps: PhotoSpecialistDeps) {
  const photo = deps.repo.getAsset(assetId);
  if (!photo || photo.projectId !== projectId || photo.kind !== 'image' || photo.role !== 'workbench_attachment') {
    throw new Error('请选择当前订单的本品原图。');
  }
  const filename = deps.assetPath(projectId, photo.relPath);
  const bytes = await readFile(filename).catch(() => null);
  if (!bytes || createHash('sha256').update(bytes).digest('hex') !== photo.digest.replace(/^sha256-/, '')) {
    throw new Error('本品原图缺失或校验不一致。');
  }
  const results = await Promise.allSettled([
    deps.worker.request('vlm', { image: filename, question: [
      'Describe only what is visible in this original e-commerce photo.',
      'Describe subject, colors, proportions, edges, material appearance, attachments, logo or other markings, people and background, and clarity.',
      'Pay particular attention to seams, tread, sides and contact ends where visible.',
      'Report the location and visual appearance of markings. Leave any lettering transcription to OCR.',
      'Mark uncertain details UNKNOWN. Do not infer precise counts, measurements, material composition, load ratings, or brand identity.',
    ].join(' ') }, 240_000),
    deps.worker.request('ocr', { image: filename }, 120_000),
  ]);
  const data = results.map(result => result.status === 'fulfilled' && result.value.status === 'OK'
    ? result.value.result as Record<string, unknown> | null : null);
  const [vision, ocr] = data;
  const observation = typeof vision?.response === 'string' ? vision.response.trim().slice(0, 1800) || null : null;
  return { ok: !!observation, specialist: 'PRODUCT_INTELLIGENCE', assetId, sha256: photo.digest,
    model: typeof vision?.model === 'string' ? vision.model : null, device: typeof vision?.device === 'string' ? vision.device : null,
    observation, ocr: Array.isArray(ocr?.texts) ? ocr.texts.slice(0, 20) : null, verified: false,
    brandIdentity: 'UNCONFIRMED',
    error: observation ? null : 'PI 未获得可复核的本地图像观察。' };
}
