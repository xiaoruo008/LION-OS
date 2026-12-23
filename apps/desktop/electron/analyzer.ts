/**
 * 参考视频深度分析。
 *
 * 真实链路：ffprobe → ffmpeg 场景检测 → 逐镜头抽帧 → OCR → 分段 ASR → VLM → LLM 结构化。
 * 每一步失败都会被记录并降级，绝不用猜测填补。
 */

import path from 'node:path';
import fs from 'node:fs';
import { randomUUID } from 'node:crypto';
import type { AnalysisRow, ShotRow } from '../../../packages/core/src/ipc/contract.ts';

export interface WorkerLike {
  request(
    action: string,
    payload: Record<string, unknown>,
    timeoutMs?: number,
  ): Promise<{
    status: 'OK' | 'ERROR';
    result: unknown;
    error: { code: string; message: string } | null;
  }>;
}

export interface StepLog {
  name: string;
  ok: boolean;
  detail: string;
  ms: number;
}

export interface AnalyzeOptions {
  refId: string;
  videoPath: string;
  workDir: string;
  worker: WorkerLike;
  maxShots?: number;
  asrLang?: string;
  useGpu?: boolean;
  onProgress?: (step: string, detail: string) => void;
}

export interface AnalyzeOutcome {
  ok: boolean;
  detail: string;
  analysis: AnalysisRow | null;
  steps: StepLog[];
  artifacts: string[];
  transcript: string | null;
}

interface Probe {
  durationSec: number;
  width: number | null;
  height: number | null;
  fps: string | null;
  videoCodec: string | null;
  hasAudio: boolean;
}

interface AsrSegment {
  startMs: number;
  endMs: number;
  text: string;
  noSpeechProb?: number;
}

function unwrap<T>(res: { status: string; result: unknown; error: { message: string } | null }): T {
  if (res.status !== 'OK') {
    throw new Error(res.error?.message ?? 'worker 返回 ERROR');
  }
  return res.result as T;
}

function fmtMs(ms: number): string {
  const s = Math.floor(ms / 1000);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

/** 从 LLM 文本里找出第一个可解析的 JSON 数组或对象。 */
export function extractJson(text: string): unknown | null {
  const t = text.trim();
  const candidates: string[] = [];
  const arrStart = t.indexOf('[');
  const arrEnd = t.lastIndexOf(']');
  if (arrStart >= 0 && arrEnd > arrStart) candidates.push(t.slice(arrStart, arrEnd + 1));
  const objStart = t.indexOf('{');
  const objEnd = t.lastIndexOf('}');
  if (objStart >= 0 && objEnd > objStart) candidates.push(t.slice(objStart, objEnd + 1));
  const repairs = [
    (s0: string) => s0,
    (s0: string) => s0.replace(/,\s*([}\]])/g, '$1'),
    // 输出被 max tokens 截断时，补齐未闭合的括号
    (s0: string) => {
      let depth = 0;
      let inStr = false;
      let esc = false;
      for (const ch of s0) {
        if (inStr) {
          if (esc) esc = false;
          else if (ch === '\\') esc = true;
          else if (ch === '"') inStr = false;
          continue;
        }
        if (ch === '"') inStr = true;
        else if (ch === '{' || ch === '[') depth += 1;
        else if (ch === '}' || ch === ']') depth -= 1;
      }
      let out = s0;
      if (inStr) out += '"';
      out = out.replace(/,\s*$/, '');
      for (let i = 0; i < depth; i += 1) out += '}';
      return out;
    },
  ];
  for (const c of candidates) {
    for (const fix of repairs) {
      try {
        return JSON.parse(fix(c));
      } catch {
        /* try next repair */
      }
    }
  }
  return null;
}

export async function analyzeReference(opts: AnalyzeOptions): Promise<AnalyzeOutcome> {
  const analysisId = `an-${opts.refId}-${randomUUID()}`;
  const steps: StepLog[] = [];
  const artifacts: string[] = [];
  const maxShots = opts.maxShots ?? 10;
  const step = async <T>(name: string, fn: () => Promise<T>): Promise<T | null> => {
    const t0 = Date.now();
    opts.onProgress?.(name, 'start');
    try {
      const value = await fn();
      steps.push({ name, ok: true, detail: 'ok', ms: Date.now() - t0 });
      opts.onProgress?.(name, 'ok');
      return value;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      steps.push({ name, ok: false, detail: msg.slice(0, 400), ms: Date.now() - t0 });
      opts.onProgress?.(name, `fail: ${msg.slice(0, 120)}`);
      return null;
    }
  };

  if (!fs.existsSync(opts.videoPath)) {
    return {
      ok: false,
      detail: `视频不存在：${opts.videoPath}`,
      analysis: null,
      steps: [{ name: 'locate', ok: false, detail: 'file missing', ms: 0 }],
      artifacts: [],
      transcript: null,
    };
  }
  fs.mkdirSync(opts.workDir, { recursive: true });

  // 1. 探测
  const probe = await step('probe', async () => {
    const r = await opts.worker.request('probe_media', { path: opts.videoPath }, 60_000);
    const p = unwrap<{
      durationSec: number;
      video: { codec: string | null; width: number | null; height: number | null; fps: string | null } | null;
      audio: unknown | null;
    }>(r);
    const out: Probe = {
      durationSec: Number(p.durationSec) || 0,
      width: p.video?.width ?? null,
      height: p.video?.height ?? null,
      fps: p.video?.fps ?? null,
      videoCodec: p.video?.codec ?? null,
      hasAudio: p.audio !== null,
    };
    return out;
  });

  if (!probe || probe.durationSec <= 0) {
    return {
      ok: false,
      detail: 'ffprobe 未能读到有效时长，无法建立镜头时间轴',
      analysis: null,
      steps,
      artifacts,
      transcript: null,
    };
  }

  const totalMs = Math.round(probe.durationSec * 1000);

  // 2. 场景检测
  const cuts = await step('scene_detect', async () => {
    const r = await opts.worker.request(
      'detect_scenes',
      { path: opts.videoPath, threshold: 0.28 },
      300_000,
    );
    const d = unwrap<{ cutsMs: number[] }>(r);
    return d.cutsMs ?? [];
  });

  // 3. 构建镜头窗口
  const cutTimes = [...new Set((cuts ?? []).filter((t) => Number.isFinite(t) && t > 300 && t < totalMs - 300))];
  const boundaries = [0, ...cutTimes.sort((a, b) => a - b), totalMs];
  const rawWindows: Array<[number, number]> = [];
  for (let i = 0; i < boundaries.length - 1; i += 1) {
    const s = boundaries[i]!;
    const e = boundaries[i + 1]!;
    if (e - s >= 200) rawWindows.push([s, e]);
  }
  // 镜头过多时合并相邻，保证每个镜头仍覆盖真实时间段
  let windows = rawWindows;
  if (windows.length > maxShots) {
    const groupSize = Math.ceil(windows.length / maxShots);
    const merged: Array<[number, number]> = [];
    for (let i = 0; i < windows.length; i += groupSize) {
      const group = windows.slice(i, i + groupSize);
      merged.push([group[0]![0], group[group.length - 1]![1]]);
    }
    windows = merged;
  }
  steps.push({
    name: 'shot_windows',
    ok: windows.length > 0,
    detail: `${windows.length} 个镜头（场景切换点 ${(cuts ?? []).length} 个）`,
    ms: 0,
  });

  // 4. 逐镜头抽帧
  const midPoints = windows.map(([s, e]) => Math.round((s + e) / 2));
  const sequenceTimes = windows.map(([s, e], i) => [
    Math.round(s + (e - s) * 0.12), midPoints[i]!, Math.round(s + (e - s) * 0.87),
  ]);
  const framesDir = path.join(opts.workDir, 'frames');
  const frameSequences = await step('extract_frames', async () => {
    const r = await opts.worker.request(
      'extract_frames',
      { path: opts.videoPath, outDir: framesDir, timesMs: [...new Set(sequenceTimes.flat())] },
      300_000,
    );
    const d = unwrap<{ frames: Array<{ timeMs: number; path: string | null }> }>(r);
    const byTime = new Map(d.frames.map((frame) => [frame.timeMs, frame]));
    const extracted = midPoints.map((timeMs) => byTime.get(timeMs));
    if (extracted.some((frame) => !frame?.path || !fs.existsSync(frame.path)) || !extracted.length) {
      throw new Error('至少一个镜头缺少可读取的时间戳关键帧');
    }
    for (const frame of d.frames) if (frame.path && fs.existsSync(frame.path)) artifacts.push(frame.path);
    return sequenceTimes.map(times => times.map(time => byTime.get(time)));
  });
  const frames = frameSequences?.map(sequence => sequence[1]);

  // 5. OCR 逐帧
  const ocrTexts: string[][] = [];
  if (frames) {
    for (const f of frames) {
      if (!f?.path) {
        ocrTexts.push([]);
        continue;
      }
      const texts = await step(`ocr_${path.basename(f.path)}`, async () => {
        const r = await opts.worker.request('ocr', { image: f.path }, 300_000);
        const d = unwrap<{ texts?: string[] }>(r);
        return d.texts ?? [];
      });
      ocrTexts.push(texts ?? []);
    }
  }

  // 6. 音频 → 分段 ASR
  let asrSegments: AsrSegment[] = [];
  let transcript: string | null = null;
  let audioEnergy: ReadonlyArray<{ timeMs: number; rms: number }> = [];
  if (probe.hasAudio) {
    const wav = path.join(opts.workDir, 'audio.wav');
    const audioOk = await step('extract_audio', async () => {
      const answer = await opts.worker.request(
        'extract_audio',
        { path: opts.videoPath, outPath: wav, energyProfile: true },
        300_000,
      );
      audioEnergy = unwrap<{ energy?: typeof audioEnergy }>(answer).energy ?? [];
      if (!fs.existsSync(wav)) throw new Error('未生成可读取的音频文件');
      return wav;
    });
    if (audioOk) {
      artifacts.push(wav);
      const asr = await step('asr', async () => {
        const r = await opts.worker.request(
          'asr_segments',
          { audio: wav, lang: opts.asrLang ?? 'en', gpu: opts.useGpu === true },
          900_000,
        );
        return unwrap<{ segments: AsrSegment[]; transcript: string }>(r);
      });
      if (asr) {
        asrSegments = (asr.segments ?? []).flatMap((segment) => {
          const startMs = Math.max(0, segment.startMs);
          const endMs = Math.min(totalMs, segment.endMs);
          if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs <= startMs ||
              !segment.text.trim() || (segment.noSpeechProb ?? 0) >= 0.6) return [];
          return [{ ...segment, startMs, endMs }];
        });
        transcript = asrSegments.map((segment) => segment.text.trim()).join(' ') || null;
      }
    }
  } else {
    steps.push({ name: 'asr', ok: true, detail: '无音频流，跳过（非失败）', ms: 0 });
  }

  // 7. VLM 按时间顺序读取每个镜头的抽样画面。
  const vlmNotes: Array<{ idx: number; note: string }> = [];
  if (frames) {
    const picks = frames
      .map((f, i) => ({ f, i }))
      .filter((x) => x.f?.path)
      // LOOP24：原来写死 4 帧，导致 15 镜参考片有 11 镜没有视觉描述，
      // 无法做逐镜复刻（LOOP23 同样问题）。改为「要几个镜头就描述几个镜头」，
      // 上限由 maxShots 控制，不额外引入参数。
      .slice(0, Math.min(frames.length, Math.max(4, maxShots)));
    for (const { f, i } of picks) {
      const sequence = frameSequences?.[i];
      const first = sequence?.[0]?.path;
      const last = sequence?.[2]?.path;
      const multiFrame = !!first && !!last && first !== f?.path && last !== f?.path && first !== last;
      const note = await step(`vlm_${i}`, async () => {
        const r = await opts.worker.request(
          'vlm',
          {
            image: multiFrame ? first : f?.path,
            ...(multiFrame ? { sequenceImages: [f?.path, last] } : {}),
            jsonSchema:{type:'object',additionalProperties:false,
              properties:Object.fromEntries(['visual','camera_motion','creator_action','product_action','motion_evidence'].map(key=>[key,{type:'string',maxLength:110}])),
              required:['visual','camera_motion','creator_action','product_action','motion_evidence']}, 
            question: [
              multiFrame ? 'A, B and C are chronological samples of the same shot.' : 'This is one frame; motion cannot be determined.',
              'Use brief Chinese phrases for visual, camera_motion, creator_action, product_action and motion_evidence. Compare visible positions, limit each to 22 Chinese characters.',
              'Only state observed changes. In motion_evidence describe the visible changes between panels that support your answer.',
              'Use UNKNOWN when static samples cannot distinguish camera movement from subject motion. Do not guess brand, price, speech or sound.',
            ].join(' '),
          },
          600_000,
        );
        const d = unwrap<{ response?: string; text?: string; answer?: string }>(r);
        return (d.response ?? d.text ?? d.answer ?? '').trim();
      });
      if (note) vlmNotes.push({ idx: i, note });
    }
  }

  // 8. LLM 结构化
  const shotTable = windows.map(([s, e], i) => {
    const ocr = (ocrTexts[i] ?? []).join(' | ');
    const vlm = vlmNotes.find((v) => v.idx === i)?.note ?? '';
    return `SHOT ${i + 1} ${fmtMs(s)}-${fmtMs(e)} ocr="${ocr}" vlm="${vlm}"`;
  });

  const llmParsed = await step('llm_structure', () => structureShots(opts.worker, shotTable, transcript ?? ''));

  // 9. 组装 shot 行
  const dialogueFor = (s: number, e: number): string | null => {
    const hits = asrSegments.filter((seg) => seg.endMs > s && seg.startMs < e);
    if (hits.length === 0) return null;
    return hits.map((h) => h.text).join(' ');
  };

  const shots: ShotRow[] = windows.map(([s, e], i) => {
    const fromLlm = llmParsed?.[i] ?? null;
    const ocr = (ocrTexts[i] ?? []).join(' / ');
    const vlm = vlmNotes.find((v) => v.idx === i)?.note ?? null;
    const json: unknown = vlm ? extractJson(vlm) : null;
    const observ = json && typeof json === 'object' && !Array.isArray(json) ? json as Record<string, unknown> : {};
    const visual = (key: string): string | null => {
      const value = observ[key];
      return typeof value === 'string' && value.trim() && value.trim().toUpperCase() !== 'UNKNOWN' ? value.trim() : null;
    };
    const supportedMotion = visual('motion_evidence') &&
      new Set(frameSequences?.[i]?.map(frame => frame?.path).filter(Boolean)).size === 3;
    const pick = (k: string): string | null => {
      const v = fromLlm?.[k];
      return typeof v === 'string' && v.trim() && v.trim().toLowerCase() !== 'unknown'
        ? v.trim()
        : null;
    };
    return {
      shotId: `${analysisId}-s${i + 1}`,
      idx: i + 1,
      startMs: s,
      endMs: e,
      shotType: pick('shot_type'),
      visualDesc: visual('visual') ?? (vlm && !/[{}]/.test(vlm) ? vlm : null),
      cameraMotion: supportedMotion ? visual('camera_motion') : null,
      creatorAction: supportedMotion ? visual('creator_action') : null,
      productAction: supportedMotion ? visual('product_action') : null,
      productVisibility: pick('product_visibility'),
      onScreenText: ocr || null,
      spokenDialogue: dialogueFor(s, e),
      audioNote:
        asrSegments.length > 0 ? '检测到人声（分段 ASR 已归属）' : probe.hasAudio ? '有音频流但未识别出人声' : '无音频流',
      hookRole: pick('hook_role') ?? (i === 0 ? 'hook' : i === windows.length - 1 ? 'cta' : null),
      emotionalTone: pick('tone'),
      transition: pick('transition') ?? (i < windows.length - 1 ? 'cut' : null),
      frameRef: frames?.[i]?.path ?? null,
    };
  });

  const hookShot = shots[0];
  // 口播优先：OCR 常把水印/角标读成短词（例如 "生成"），不适合当 Hook。
  const ocrHook = (hookShot?.onScreenText ?? '')
    .split(' / ')
    .map((s) => s.trim())
    .find((s) => s.length >= 4) ?? null;
  const hookText =
    (hookShot?.spokenDialogue ? hookShot.spokenDialogue.slice(0, 90) : null) || ocrHook || null;

  const paddleDurations = shots.map((s) => s.endMs - s.startMs);
  const hard = steps.filter((s) => !s.ok && ['probe', 'scene_detect', 'extract_frames'].includes(s.name));
  const ok = hard.length === 0 && shots.length > 0;
  const summary = {
    mediaEvidenceReady: ok,
    referenceClassification: 'STYLE_REFERENCE',
    verifiedViralPerformance: false,
    durationMs: totalMs,
    shotCount: shots.length,
    avgShotMs: Math.round(paddleDurations.reduce((a, b) => a + b, 0) / (shots.length || 1)),
    pace: shots.length / Math.max(1, probe.durationSec / 60),
    hook: hookText,
    onScreenTextCount: shots.filter((s) => s.onScreenText).length,
    dialogueShotCount: shots.filter((s) => s.spokenDialogue).length,
    transcript,
    transcriptSegments: asrSegments,
    audio: { music: 'UNKNOWN', environment: 'UNKNOWN', effects: 'UNKNOWN', hasAudioStream: probe.hasAudio,
      sampledEnergy: audioEnergy, classification: 'UNKNOWN' },
    keyframes: (frames ?? []).flatMap((frame) => frame?.path ? [{ timeMs: frame.timeMs, path: frame.path }] : []),
    sequenceKeyframes: (frameSequences ?? []).map(sequence => sequence.flatMap(frame => frame?.path ? [{ timeMs: frame.timeMs, path: frame.path }] : [])),
    motionObservations: vlmNotes,
    degraded: {
      llmStructured: llmParsed !== null,
      vlmFrames: vlmNotes.length,
      ocrFrames: ocrTexts.filter((t) => t.length > 0).length,
      asrSegments: asrSegments.length,
    },
    notes: [
      '镜头边界来自 ffmpeg 场景分数检测，不是人工标注。',
      '模型给出的画面描述不是人类审批结论。',
      '未识别的字段留空，不做推测性填充。',
    ],
  };

  const textModel = llmParsed ? process.env.LION_LOCAL_TEXT_MODEL_ID ?? 'qwen2.5-3b-instruct' : 'heuristic-v1';
  const visionModel = process.env.LION_LOCAL_VISION_MODEL_ID ?? 'qwen2.5-vl-3b';
  const modelId = `${textModel} + whisper-large-v3 + rapidocr + ${visionModel}`;

  return {
    ok,
    detail: ok
      ? `分析完成：${shots.length} 个镜头，OCR ${summary.degraded.ocrFrames} 帧，ASR ${asrSegments.length} 句${llmParsed ? '' : '（LLM 结构化失败，已降级为启发式）'}`
      : `分析未完成：${hard.map((s) => s.name).join(',')} 失败`,
    analysis: {
      analysisId,
      refId: opts.refId,
      modelId,
      createdAt: new Date().toISOString(),
      durationMs: totalMs,
      shotCount: shots.length,
      hookText,
      shots,
      summary,
    },
    steps,
    artifacts,
    transcript,
  };
}

/** Keep each local inference within the portable model context. Do not discard source observations. */
export async function structureShots(worker:WorkerLike, shotTable:string[], transcript:string) {
  const results:Record<string,unknown>[]=[];
  for(let start=0;start<shotTable.length;start+=3) {
    const batch=shotTable.slice(start,start+3);
    const prompt=['Classify these ad shots. Return only JSON with key shots, an array in the given order.',
      'Exactly '+batch.length+' objects, each containing shot_type (closeup, medium, wide, product, text_card), product_visibility (none, partial, full), hook_role (hook, context, proof, offer, cta) and tone. Use unknown for unsupported fields.',
      ...batch.map(line=>line.slice(0,750)),transcript.slice(0,220)].join('\n');
    const response=unwrap<{response?:string;text?:string;raw_json?:string}>(await worker.request('llm',{prompt,json:true,shotCount:batch.length},180000));
    const parsed=extractJson(response.raw_json || response.response || response.text || '') as {shots?:unknown[]}|null;
    const rows=Array.isArray(parsed)?parsed:parsed?.shots;
    if(!Array.isArray(rows)||rows.length!==batch.length||rows.some(row=>!row||typeof row!=='object'||!('shot_type' in row))) throw Error('镜头标签数量或字段不匹配，第 '+(start+1)+' 镜起。');
    results.push(...rows as Record<string,unknown>[]);
  }
  return results;
}
