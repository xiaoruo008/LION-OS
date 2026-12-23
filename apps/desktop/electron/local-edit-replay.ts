import { createHash, randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import { createReadStream } from 'node:fs';
import { copyFile, lstat, mkdir, readFile, unlink } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { safeAssetPath } from './review-service.ts';
import { probeMedia, verifyOutput } from './ffmpeg-adapter.ts';
import { ffmpegBin } from './paths.ts';
import type { WorkerSupervisor } from './worker-supervisor.ts';
import type { WorksDb } from './works-db.ts';
import { WorksRepo } from './works-repo.ts';
import { checkSelections, restrictions } from './creation-review.ts';
import { framesForReview, overlappingSequence } from './review-similarity.ts';
import type { IpcMap, SubtitleCue, SubtitleStyle } from '../../../packages/core/src/ipc/contract.ts';

const decode = promisify(execFile);
const style: SubtitleStyle & { bold: boolean } = {
  fontName: 'Arial', fontSize: 82, primaryColour: '#FFFFFF', outlineColour: '#000000',
  backColour: '#80000000', outline: 4, shadow: 0, marginV: 300, alignment: 2, bold: true,
};

interface LocalSource { file: string; sha256: string }
interface ReplayManifest {
  schema: string;
  fps?: 24 | 30;
  clips: (LocalSource & { inMs: number; durationMs: number; originalAssetId?: string; trackKind?: 'image';
    motion?: 'ZOOM_IN' | 'ZOOM_OUT'; providerTaskId?: string })[];
  voiceover: LocalSource | null;
  burnSubtitles?: boolean;
  soundtrack: LocalSource | null;
  skuId?: string;
  parentAssetId?: string;
  productReferenceAssetIds?: string[];
  compactCaptions?: true;
  useOriginalCapture?:boolean;
  illustration?:boolean;
  chapters?:string[];
  overhead?:boolean;
  liveIndices?:number[];
  cues: SubtitleCue[];
}

type LocalEditResult = IpcMap['timeline:renderLocalEdit']['res'];

async function digest(file: string): Promise<string> {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest('hex');
}

function validSource(source: LocalSource | undefined | null, extension: RegExp): source is LocalSource {
  return !!source && typeof source.file === 'string' && /^[a-z0-9][a-z0-9_.-]{0,120}$/i.test(source.file)
    && extension.test(source.file) && /^[a-f0-9]{64}$/.test(source.sha256);
}

async function readManifest(file: string, selection = false) {
  if ((await lstat(file)).size > 64 * 1024) throw new Error('制作清单超过大小限制。');
  const manifest = JSON.parse(await readFile(file, 'utf8')) as ReplayManifest | null;
  if (manifest?.schema !== 'lion.local-edit.v1' || !Array.isArray(manifest.clips) ||
      manifest.clips.length < (selection ? 1 : 2) || manifest.clips.length > 12 ||
      (!(selection && manifest.voiceover === null) && !validSource(manifest.voiceover, /\.(wav|mp3)$/i)) ||
      (manifest.soundtrack !== null && !validSource(manifest.soundtrack, /\.(wav|mp3)$/i))) {
    throw new Error('制作清单需要 2–12 个视频片段及旁白。无配乐时请在清单中明确注明。');
  }
  if (manifest.fps !== undefined && manifest.fps !== 24 && manifest.fps !== 30) {
    throw new Error('本地剪辑仅支持 24 或 30 帧每秒。');
  }
  if ((manifest.skuId !== undefined && typeof manifest.skuId !== 'string') ||
      (manifest.parentAssetId !== undefined && typeof manifest.parentAssetId !== 'string') ||
      (manifest.productReferenceAssetIds !== undefined && (!Array.isArray(manifest.productReferenceAssetIds) ||
        manifest.productReferenceAssetIds.length > 12 || manifest.productReferenceAssetIds.some(id => typeof id !== 'string')))) {
    throw new Error('制作清单的商品、原作或商品证据编号无效。');
  }
  let durationMs = 0;
  for (const clip of manifest.clips) {
    const image = clip?.trackKind === 'image';
    if (!clip || !Number.isSafeInteger(clip.inMs) || clip.inMs < 0 || clip.inMs > 1_800_000 ||
        !Number.isSafeInteger(clip.durationMs) || clip.durationMs < 250 ||
        !validSource(clip, image ? /\.(png|jpe?g)$/i : /\.mp4$/i) ||
        (clip.trackKind !== undefined && !image) || (image && clip.inMs !== 0) ||
        (clip.motion !== undefined && (!image || !['ZOOM_IN','ZOOM_OUT'].includes(clip.motion))) ||
        (clip.providerTaskId !== undefined && (image || typeof clip.providerTaskId !== 'string')) ||
        (clip.originalAssetId !== undefined && typeof clip.originalAssetId !== 'string')) {
      throw new Error('清单中的画面素材、指纹或剪辑范围无效。');
    }
    durationMs += clip.durationMs;
  }
  if (durationMs < 5_000 || durationMs > 60_000 || !Array.isArray(manifest.cues) || manifest.cues.length > 100 ||
      manifest.cues.some((cue, index, cues) => !cue || !Number.isSafeInteger(cue.startMs) || !Number.isSafeInteger(cue.endMs) ||
        cue.startMs < (cues[index - 1]?.endMs ?? 0) || cue.startMs >= cue.endMs || cue.endMs > durationMs ||
        typeof cue.text !== 'string' || cue.text.length > 90 || /[{}\\\u0000-\u0009\u000b-\u001f]/.test(cue.text))) {
    throw new Error('制作清单中的总时长或字幕范围无效。');
  }
  return { manifest, durationMs };
}

/** Reassemble locally selected media and register a review draft, using the current Worker and Works authority. */
export async function replayLocalEdit(input: {
  projectId: string; manifestPath: string; selectedMedia: readonly string[]; selection?: true;
}, deps: { db: WorksDb; worker: Pick<WorkerSupervisor, 'request'>; assetDirectory: string }): Promise<LocalEditResult> {
  const { projectId, manifestPath, selectedMedia } = input;
  const { manifest, durationMs } = await readManifest(manifestPath, input.selection);
  const fps = manifest.fps ?? 24;
  const selected = new Map(selectedMedia.map(file => [path.basename(file).toLowerCase(), file]));
  const sources = [...manifest.clips, ...(manifest.voiceover ? [manifest.voiceover] : []), ...(manifest.soundtrack ? [manifest.soundtrack] : [])];
  const present = new Map<string, string>();
  for (const source of sources) {
    if (present.has(source.sha256)) continue;
    const file = selected.get(source.file.toLowerCase());
    if (!file || await digest(file) !== source.sha256) throw new Error(`缺少已选择的制作素材或指纹不匹配：${source.file}`);
    present.set(source.sha256, file);
  }

  const { db, worker, assetDirectory } = deps;
  const repo = new WorksRepo(db);
  const skuId = manifest.skuId ?? null;
  const product = skuId ? repo.getProductTruthBySku(projectId, skuId) : null;
  if (skuId !== null && !product) throw new Error('商品档案不属于当前项目。');
  checkSelections(db,repo,projectId,skuId,manifest.clips);
  const restricted=restrictions(repo,projectId,skuId);
  if(restricted.length){
    const stored=repo.listAssets(projectId);
    const prior=new Map<string,Buffer[]>();
    for(const clip of manifest.clips){
      if(clip.trackKind==='image')continue;
      let sampled:Buffer[]|undefined;
      for(const hold of restricted){
        if(hold.digest===clip.sha256)continue; // exact overlap already checked
        const a=stored.find(m=>m.kind==='video'&&m.digest.replace(/^sha256-/,'')===hold.digest);
        if(!a)continue;
        const length=Math.min(hold.toMs,a.durationMs??60000)-hold.fromMs;
        if(length<250)continue;
        const key=[a.assetId,hold.fromMs,length].join('/');
        if(!prior.has(key)){
          const file=safeAssetPath(path.dirname(assetDirectory),projectId,a.relPath);
          prior.set(key,await framesForReview(ffmpegBin(),file,hold.fromMs,length));
        }
        sampled??=await framesForReview(ffmpegBin(),present.get(clip.sha256)!,clip.inMs,clip.durationMs);
        if(overlappingSequence(sampled,prior.get(key)!))throw Error('镜头与限制素材连续画面相似，请先复核来源。');
      }
    }
  }
  const registeredPhotoIds = new Set<string>();
  const sourceImages = product?.attributes.visual_reference_asset_ids;
  if (typeof sourceImages === 'string') {
    const decoded: unknown = JSON.parse(sourceImages);
    if (Array.isArray(decoded)) for (const id of decoded) if (typeof id === 'string') registeredPhotoIds.add(id);
  }
  const originalAssets = new Set<string>();
  for (const clip of manifest.clips) {
    if (!clip.originalAssetId) continue;
    const original = repo.getAsset(clip.originalAssetId);
    const image = clip.trackKind === 'image';
    if (!original || original.projectId !== projectId || !skuId || original.skuId !== skuId ||
        original.kind.toLowerCase() !== (image ? 'image' : 'video') || original.digest.replace(/^sha256-/, '') !== clip.sha256 ||
        (!image && (original.durationMs === null || clip.inMs + clip.durationMs > original.durationMs))) {
      throw new Error('原始镜头与当前商品、素材指纹或时长不一致。');
    }
    originalAssets.add(original.assetId);
  }
  const parent = manifest.parentAssetId ? repo.getAsset(manifest.parentAssetId) : null;
  if (manifest.parentAssetId && (!parent || !skuId || parent.projectId !== projectId || parent.skuId !== skuId ||
      parent.kind.toLowerCase() !== 'video' || !repo.listAssetVersions(parent.assetId).length)) {
    throw new Error('原作没有登记为当前商品的 Works 版本。');
  }
  const productReferences = new Set(manifest.productReferenceAssetIds ?? []);
  for (const id of productReferences) {
    const reference = repo.getAsset(id);
    if (!reference || !skuId || reference.projectId !== projectId || reference.kind.toLowerCase() !== 'image' ||
        !((reference.skuId === skuId && reference.role?.toUpperCase() === 'PRODUCT_REFERENCE') ||
          (reference.skuId === null && reference.role === 'workbench_attachment' && registeredPhotoIds.has(id)))) {
      throw new Error('商品原图不属于当前商品。');
    }
  }
  const requestedProviderTasks = new Set(manifest.clips.flatMap(clip => clip.providerTaskId ? [clip.providerTaskId] : []));
  const providerReceipts = requestedProviderTasks.size ? repo.listGenerationRequests(projectId).flatMap(row =>
    row.providerTaskId && requestedProviderTasks.has(row.providerTaskId) && ['SUCCEEDED','SUCCESS'].includes(row.state) ? [{
      taskId:row.providerTaskId, requestId:row.requestId, provider:row.providerId, model:row.modelId, actualCost:row.actualCost,
    }] : []) : [];
  if (providerReceipts.length !== requestedProviderTasks.size) throw new Error('存在未在当前项目登记为成功的上游任务。');
  const tag = createHash('sha256').update(JSON.stringify({ projectId, manifest })).digest('hex');
  const requestId = `local_edit_${tag}`;
  const prior = repo.getGenerationRequest(requestId);
  if (prior?.state === 'NEEDS_HUMAN_REVIEW') {
    const result = JSON.parse(prior.paramsJson).result as LocalEditResult;
    const current = repo.getAsset(result.assetId);
    if (!current || current.projectId !== projectId || await digest(safeAssetPath(path.dirname(assetDirectory),projectId,current.relPath)) !== result.sha256) {
      throw new Error('此制作任务的已登记文件无法验证，请检查原作品。');
    }
    return result;
  }
  const now = db.now();
  const job = { requestId, projectId, providerId: 'worker', modelId: 'existing-media', kind: 'LOCAL_EDIT_REPLAY',
    prompt: '', paramsJson: '{}', estimatedCost: 0, actualCost: 0, providerTaskId: null, state: 'RUNNING',
    error: null as string | null, createdAt: prior?.createdAt ?? now, updatedAt: now };
  if (prior) {
    const claim = db.raw.prepare("UPDATE generation_request SET state='RUNNING',error=NULL,updated_at=? WHERE request_id=? AND state='FAILED'")
      .run(now, requestId);
    if (Number(claim.changes) !== 1) throw new Error('同一制作任务正在执行，请查看当前任务。');
  } else if (!repo.insertGenerationRequest(job)) throw new Error('同一制作任务正在执行。');

  const staged: string[] = [];
  const outputId = `as_${randomUUID().replaceAll('-', '')}`;
  const fileName = `${outputId}.mp4`;
  const outPath = path.join(assetDirectory, fileName);
  const local = new Map<string, { assetId: string; file: string; bytes: number; durationMs: number | null; kind: 'video' | 'audio' | 'image' }>();
  try {
    await mkdir(assetDirectory, { recursive: true });
    for (const [sha, selectedPath] of present) {
      const assetId = `as_${randomUUID().replaceAll('-', '')}`;
      const file = path.join(assetDirectory, `${assetId}${path.extname(selectedPath).toLowerCase()}`);
      await copyFile(selectedPath, file);
      staged.push(file);
      if (await digest(file) !== sha) throw new Error('制作素材在读取时发生变化，请重新选择。');
      const kind = /\.mp4$/i.test(file) ? 'video' : /\.(png|jpe?g)$/i.test(file) ? 'image' : 'audio';
      const length = kind === 'video' ? (await probeMedia(file)).durationMs : null;
      if (kind === 'video' && (!length || manifest.clips.some(c => c.sha256 === sha && c.inMs+c.durationMs > length)))
        throw Error('镜头范围超过源视频时长。');
      local.set(sha, { assetId, file, bytes: (await lstat(file)).size, kind, durationMs:length });
    }
    const clips = manifest.clips.map(clip => ({ path: local.get(clip.sha256)!.file, trackKind:clip.trackKind ?? 'video',
      inMs:clip.inMs, durationMs:clip.durationMs, ...(clip.motion ? { motion:clip.motion } : {}) }));
    const cues = manifest.cues.map((cue, index) => ({ index: index + 1, startMs: cue.startMs, endMs: cue.endMs, text: cue.text }));
    staged.push(outPath);
    const rendered = await worker.request('render_timeline', { outPath, width: 1080, height: 1920, fps,
      clips, cues, style:manifest.compactCaptions ? { ...style, fontSize:58 } : style,
      ...(input.selection && manifest.illustration ? {illustration:true,stripLocationAudio:true,liveIndices:manifest.liveIndices??[]}:{}),
      ...(input.selection && manifest.useOriginalCapture ? {captureLayout:true,chapters:manifest.chapters,stripLocationAudio:true,overhead:manifest.overhead===true,liveIndices:manifest.liveIndices??[]}:{}),
      burnSubtitles: input.selection ? manifest.burnSubtitles === true : true,
      voiceoverPath: manifest.voiceover ? local.get(manifest.voiceover.sha256)!.file : null,
      ...(manifest.soundtrack ? { bgmPath: local.get(manifest.soundtrack.sha256)!.file, bgmGain: 1 } : {}),
      loudnorm: true, audioChannelLayout: 'stereo' }, 180_000);
    if (rendered.status !== 'OK' || !(rendered.result as { ok?: boolean } | null)?.ok) {
      throw new Error(rendered.error?.message ?? 'Worker 未能完成本地制作。');
    }
    const verified = await verifyOutput(outPath, { expectVideo: true, expectAudio: true, width: 1080, height: 1920,
      fps, minDurationMs: durationMs - 100, maxDurationMs: durationMs + 100 });
    if (!verified.ok || !verified.digest || !verified.bytes) throw new Error(`作品技术检查失败：${verified.problems.join('；')}`);
    await decode(process.env.LION_FFMPEG || ffmpegBin(), ['-v', 'error', '-xerror', '-i', outPath, '-f', 'null', '-'],
      { timeout: 120_000, windowsHide: true });

    const qaId = `qa_${randomUUID().replaceAll('-', '')}`;
    const sha256 = verified.digest.replace(/^sha256-/, '');
    db.raw.exec('BEGIN IMMEDIATE');
    try {
      for (const [sourceDigest, media] of local) repo.insertAsset({ assetId: media.assetId, projectId, skuId,
        kind: media.kind, role: 'LOCAL_EDIT_SOURCE', digest: sourceDigest, relPath: path.basename(media.file),
        bytes: media.bytes, width: null, height: null, durationMs: media.durationMs, createdAt: now });
      let startMs = 0;
      const timeline = repo.saveTimeline({ projectId, width: 1080, height: 1920, fps, durationMs,
        clips: manifest.clips.map((clip, index) => {
          const entry = { clipId: `replay-${index + 1}`, assetId: local.get(clip.sha256)!.assetId, trackKind:clip.trackKind ?? 'video' as const,
            inMs: clip.inMs, durationMs: clip.durationMs, startMs, ...(clip.motion ? { motion:clip.motion } : {}) };
          startMs += clip.durationMs;
          return entry;
        }) });
      repo.saveQa({ qaId, projectId, targetAssetId:outputId, targetAbsPath: outPath, preset: 'LOCAL_EDIT_REPLAY', passed: true,
        technical: { timelineId:timeline.timelineId, tracksDigest:createHash('sha256').update(JSON.stringify(timeline.clips)).digest('hex'),
          fullDecode: true, replay: true, fps, skuId, approvedDigest: sha256,
          technicalQuality: { gate: 'TECHNICAL_QUALITY', status: 'PASS' },
          creativeFidelity: { gate: 'CREATIVE_FIDELITY', status: 'NEEDS_HUMAN_REVIEW' },
          productFidelity: { gate: 'PRODUCT_FIDELITY', status: 'NOT_EVALUATED' },
          sourceDigests: [...local.keys()] }, findings: [], createdAt: now });
      repo.insertAsset({ assetId: outputId, projectId, skuId, kind: 'video', role: 'review_draft',
        digest: sha256, relPath: fileName, bytes: verified.bytes, width: 1080, height: 1920, durationMs, createdAt: now });
      const exportId = repo.recordExport({ projectId, timelineId: timeline.timelineId, assetId: outputId,
        channel: 'review_draft', width: 1080, height: 1920, durationMs, codec: 'h264', digest: sha256, relPath: fileName, qaId, cleanExport: false });
      for (const media of local.values()) repo.insertAssetLineage({ lineageId: randomUUID(), childAssetId: outputId,
        parentAssetId: media.assetId, relation: media.kind === 'audio' ? 'AUDIO_SOURCE' : 'SOURCE' });
      for (const id of originalAssets) repo.insertAssetLineage({ lineageId: randomUUID(), childAssetId: outputId,
        parentAssetId: id, relation: 'SOURCE' });
      for (const id of productReferences) repo.insertAssetLineage({ lineageId: randomUUID(), childAssetId: outputId,
        parentAssetId: id, relation: 'PRODUCT_REFERENCE' });
      if (parent) repo.insertAssetLineage({ lineageId: randomUUID(), childAssetId: outputId,
        parentAssetId: parent.assetId, relation: 'REVISION_OF' });
      const result: LocalEditResult = { assetId: outputId, exportId, timelineId: timeline.timelineId, workerRequestId: rendered.request_id,
        requestId, sha256, durationMs, reviewRequired: true };
      repo.saveGenerationRequest({ ...job, state: 'NEEDS_HUMAN_REVIEW', paramsJson: JSON.stringify({ result, manifest, cues, providerReceipts }), updatedAt: db.now() });
      db.raw.exec('COMMIT');
      return result;
    } catch (error) {
      db.raw.exec('ROLLBACK');
      throw error;
    }
  } catch (error) {
    await Promise.allSettled(staged.map(file => unlink(file)));
    repo.saveGenerationRequest({ ...job, state: 'FAILED', error: error instanceof Error ? error.message : '本地制作失败', updatedAt: db.now() });
    throw error;
  }
}
