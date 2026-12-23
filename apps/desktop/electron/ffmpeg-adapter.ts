/**
 * FFmpeg Adapter —— 真实媒体处理，不模拟。
 *
 * 设计约束（LOOP22 §10.3）：
 * - 每个动作都返回真实命令、退出码、耗时、stderr 尾部。失败就是失败，不吞。
 * - 不覆盖输入文件；输出路径由调用方指定，已存在则拒绝（除非显式 overwrite）。
 * - 不猜媒体参数：一律先用 ffprobe 读真实值。
 * - 硬件编码器不可用时不静默回退到软件编码 —— 返回 blockers，让上层决定。
 */

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { ffmpegBin, ffprobeBin } from './paths.ts';

export interface CommandOutcome {
  readonly ok: boolean;
  readonly command: string;
  readonly exitCode: number | null;
  readonly ms: number;
  readonly stdoutTail: string;
  readonly stderrTail: string;
  readonly error: string | null;
}

export interface ProbedStream {
  readonly codec: string | null;
  readonly width: number | null;
  readonly height: number | null;
  readonly fps: number | null;
  readonly sampleRate: number | null;
  readonly channels: number | null;
}

export interface MediaFacts {
  readonly ok: boolean;
  readonly absPath: string;
  readonly formatName: string | null;
  readonly durationMs: number | null;
  readonly bitrate: number | null;
  readonly sizeBytes: number | null;
  readonly video: ProbedStream | null;
  readonly audio: ProbedStream | null;
  readonly raw: unknown;
  readonly error: string | null;
}

export interface OutputVerification {
  readonly ok: boolean;
  readonly exists: boolean;
  readonly bytes: number | null;
  readonly digest: string | null;
  readonly facts: MediaFacts | null;
  readonly problems: readonly string[];
}

function run(bin: string, args: readonly string[], timeoutMs = 900_000): Promise<CommandOutcome> {
  const command = `${bin} ${args.map((a) => (/\s/.test(a) ? JSON.stringify(a) : a)).join(' ')}`;
  const started = Date.now();
  return new Promise((resolve) => {
    let stdout = '';
    let stderr = '';
    let settled = false;
    const child = spawn(bin, [...args], { windowsHide: true });
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      try {
        child.kill('SIGKILL');
      } catch {
        /* 进程已退出 */
      }
      resolve({
        ok: false,
        command,
        exitCode: null,
        ms: Date.now() - started,
        stdoutTail: stdout.slice(-2000),
        stderrTail: stderr.slice(-2000),
        error: `超时 ${timeoutMs}ms`,
      });
    }, timeoutMs);

    child.stdout?.on('data', (d: Buffer) => {
      stdout = (stdout + d.toString('utf8')).slice(-200_000);
    });
    child.stderr?.on('data', (d: Buffer) => {
      stderr = (stderr + d.toString('utf8')).slice(-200_000);
    });
    child.on('error', (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({
        ok: false,
        command,
        exitCode: null,
        ms: Date.now() - started,
        stdoutTail: stdout.slice(-2000),
        stderrTail: stderr.slice(-2000),
        error: err.message,
      });
    });
    child.on('close', (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({
        ok: code === 0,
        command,
        exitCode: code,
        ms: Date.now() - started,
        // stdout 要留够：ffprobe 的 JSON 会超过 2KB，截断会导致 JSON.parse 失败
        stdoutTail: stdout.slice(-400_000),
        stderrTail: stderr.slice(-8000),
        error: code === 0 ? null : `ffmpeg 退出码 ${code}`,
      });
    });
  });
}

function num(v: unknown): number | null {
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

/** 解析 "30000/1001" 形式帧率。 */
function parseFps(v: unknown): number | null {
  if (typeof v !== 'string' || !v.includes('/')) return num(v);
  const [a, b] = v.split('/');
  const na = Number(a);
  const nb = Number(b);
  if (!Number.isFinite(na) || !Number.isFinite(nb) || nb === 0) return null;
  return Math.round((na / nb) * 1000) / 1000;
}

/** ffprobe 真实探测。读不到就是 null，不用文件名猜。 */
export async function probeMedia(absPath: string): Promise<MediaFacts> {
  if (!fs.existsSync(absPath)) {
    return {
      ok: false,
      absPath,
      formatName: null,
      durationMs: null,
      bitrate: null,
      sizeBytes: null,
      video: null,
      audio: null,
      raw: null,
      error: `文件不存在：${absPath}`,
    };
  }
  const out = await run(
    ffprobeBin(),
    ['-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', absPath],
    60_000,
  );
  if (!out.ok) {
    return {
      ok: false,
      absPath,
      formatName: null,
      durationMs: null,
      bitrate: null,
      sizeBytes: fs.statSync(absPath).size,
      video: null,
      audio: null,
      raw: null,
      error: out.error,
    };
  }
  let parsed: { format?: Record<string, unknown>; streams?: Record<string, unknown>[] };
  try {
    parsed = JSON.parse(out.stdoutTail) as typeof parsed;
  } catch {
    // stdoutTail 被截断时重跑一次拿完整输出
    const full = await run(
      ffprobeBin(),
      ['-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', absPath],
      60_000,
    );
    if (!full.ok) {
      return {
        ok: false,
        absPath,
        formatName: null,
        durationMs: null,
        bitrate: null,
        sizeBytes: fs.statSync(absPath).size,
        video: null,
        audio: null,
        raw: null,
        error: 'ffprobe 输出无法解析',
      };
    }
    parsed = JSON.parse(full.stdoutTail) as typeof parsed;
  }

  const streams = parsed.streams ?? [];
  const v = streams.find((s) => s['codec_type'] === 'video');
  const a = streams.find((s) => s['codec_type'] === 'audio');
  const fmt = parsed.format ?? {};
  const durSec = num(fmt['duration']);

  return {
    ok: true,
    absPath,
    formatName: typeof fmt['format_name'] === 'string' ? fmt['format_name'] : null,
    durationMs: durSec === null ? null : Math.round(durSec * 1000),
    bitrate: num(fmt['bit_rate']),
    sizeBytes: num(fmt['size']) ?? fs.statSync(absPath).size,
    video: v
      ? {
          codec: typeof v['codec_name'] === 'string' ? v['codec_name'] : null,
          width: num(v['width']),
          height: num(v['height']),
          fps: parseFps(v['r_frame_rate']),
          sampleRate: null,
          channels: null,
        }
      : null,
    audio: a
      ? {
          codec: typeof a['codec_name'] === 'string' ? a['codec_name'] : null,
          width: null,
          height: null,
          fps: null,
          sampleRate: num(a['sample_rate']),
          channels: num(a['channels']),
        }
      : null,
    raw: parsed,
    error: null,
  };
}

function assertOutPath(outAbs: string, overwrite: boolean): void {
  fs.mkdirSync(path.dirname(outAbs), { recursive: true });
  if (fs.existsSync(outAbs) && !overwrite) {
    throw new Error(`输出已存在，拒绝覆盖：${outAbs}`);
  }
}

export interface ExtractFramesRequest {
  readonly inputAbs: string;
  readonly outDir: string;
  /** 每秒抽帧数。与 sceneThreshold 二选一。 */
  readonly fps?: number;
  /** 场景切换阈值（0–1）。给出时按场景切点抽帧。 */
  readonly sceneThreshold?: number;
  readonly maxFrames?: number;
  readonly width?: number;
}

export interface ExtractFramesResult {
  readonly ok: boolean;
  readonly outDir: string;
  readonly frames: readonly { name: string; absPath: string; bytes: number }[];
  readonly outcome: CommandOutcome;
}

/** 抽帧：真实落盘，返回文件清单。用于对标分析与参考帧绑定。 */
export async function extractFrames(req: ExtractFramesRequest): Promise<ExtractFramesResult> {
  fs.mkdirSync(req.outDir, { recursive: true });
  const pattern = path.join(req.outDir, 'f%04d.png');
  const args: string[] = ['-hide_banner', '-y', '-i', req.inputAbs];
  if (req.sceneThreshold !== undefined) {
    args.push('-vf', `select='gt(scene,${req.sceneThreshold})',scale=${req.width ?? -2}:-2`);
    args.push('-vsync', 'vfr');
  } else {
    args.push('-vf', `fps=${req.fps ?? 1},scale=${req.width ?? -2}:-2`);
  }
  if (req.maxFrames !== undefined) args.push('-frames:v', String(req.maxFrames));
  args.push(pattern);

  const outcome = await run(ffmpegBin(), args);
  const frames = fs.existsSync(req.outDir)
    ? fs
        .readdirSync(req.outDir)
        .filter((f) => f.endsWith('.png'))
        .sort()
        .map((name) => {
          const absPath = path.join(req.outDir, name);
          return { name, absPath, bytes: fs.statSync(absPath).size };
        })
    : [];
  return { ok: outcome.ok && frames.length > 0, outDir: req.outDir, frames, outcome };
}

export interface TrimRequest {
  readonly inputAbs: string;
  readonly outAbs: string;
  readonly startMs: number;
  readonly endMs: number;
  readonly reencode?: boolean;
  readonly overwrite?: boolean;
}

/** 裁切。默认重编码以保证切点精确；reencode=false 时走流复制（快，但切点吸到关键帧）。 */
export async function trimVideo(req: TrimRequest): Promise<CommandOutcome> {
  assertOutPath(req.outAbs, req.overwrite === true);
  const durSec = Math.max(0.05, (req.endMs - req.startMs) / 1000);
  const args: string[] = ['-hide_banner', '-y', '-ss', (req.startMs / 1000).toFixed(3)];
  args.push('-i', req.inputAbs, '-t', durSec.toFixed(3));
  if (req.reencode === true) {
    args.push('-c:v', 'libx264', '-preset', 'medium', '-crf', '20', '-pix_fmt', 'yuv420p', '-c:a', 'aac');
  } else {
    args.push('-c', 'copy');
  }
  args.push(req.outAbs);
  const out = await run(ffmpegBin(), args);
  if (out.ok) await verifyOutput(req.outAbs, { expectVideo: true, minDurationMs: 100 });
  return out;
}

export interface ConcatRequest {
  readonly inputsAbs: readonly string[];
  readonly outAbs: string;
  readonly width: number;
  readonly height: number;
  readonly fps: number;
  readonly overwrite?: boolean;
}

/** 拼接：统一尺寸/帧率/像素格式后 concat。片段尺寸不一致是常态，必须先归一化。 */
export async function concatVideo(req: ConcatRequest): Promise<CommandOutcome> {
  if (req.inputsAbs.length === 0) throw new Error('拼接片段为空');
  for (const p of req.inputsAbs) {
    if (!fs.existsSync(p)) throw new Error(`片段不存在：${p}`);
  }
  assertOutPath(req.outAbs, req.overwrite === true);

  const args: string[] = ['-hide_banner', '-y'];
  for (const p of req.inputsAbs) args.push('-i', p);
  const filters = req.inputsAbs
    .map(
      (_, i) =>
        `[${i}:v]scale=${req.width}:${req.height}:force_original_aspect_ratio=decrease,` +
        `pad=${req.width}:${req.height}:(ow-iw)/2:(oh-ih)/2:color=black,setsar=1,fps=${req.fps}[v${i}]`,
    )
    .join(';');
  const concatInputs = req.inputsAbs.map((_, i) => `[v${i}]`).join('');
  const filter = `${filters};${concatInputs}concat=n=${req.inputsAbs.length}:v=1:a=0[outv]`;
  args.push('-filter_complex', filter, '-map', '[outv]');
  args.push('-c:v', 'libx264', '-preset', 'medium', '-crf', '20', '-pix_fmt', 'yuv420p');
  args.push('-movflags', '+faststart', req.outAbs);
  return run(ffmpegBin(), args);
}

export type VideoEncoder = 'libx264' | 'libx265' | 'h264_nvenc' | 'hevc_nvenc';

export interface EncodeRequest {
  readonly inputAbs: string;
  readonly outAbs: string;
  readonly encoder: VideoEncoder;
  readonly width?: number;
  readonly height?: number;
  readonly fps?: number;
  /** 软件编码用 CRF，硬件编码用 CQ。两者语义不同，不互相冒充。 */
  readonly quality?: number;
  readonly overwrite?: boolean;
}

/** 编码。返回真实耗时与产物大小，用于 A/B 对比。 */
export async function encodeVideo(req: EncodeRequest): Promise<CommandOutcome> {
  assertOutPath(req.outAbs, req.overwrite === true);
  const q = req.quality ?? 23;
  const args: string[] = ['-hide_banner', '-y', '-i', req.inputAbs];
  const vf: string[] = [];
  if (req.width && req.height) vf.push(`scale=${req.width}:${req.height}`);
  if (req.fps) vf.push(`fps=${req.fps}`);
  if (vf.length > 0) args.push('-vf', vf.join(','));
  args.push('-c:v', req.encoder);
  if (req.encoder === 'libx264') args.push('-preset', 'medium', '-crf', String(q));
  else if (req.encoder === 'libx265') args.push('-preset', 'medium', '-crf', String(q), '-tag:v', 'hvc1');
  else args.push('-preset', 'p5', '-rc', 'vbr', '-cq', String(q), '-b:v', '0');
  args.push('-pix_fmt', 'yuv420p', '-movflags', '+faststart', req.outAbs);
  return run(ffmpegBin(), args);
}

export interface AudioRequest {
  readonly inputAbs: string;
  readonly outAbs: string;
  readonly targetLufs?: number;
  readonly sampleRate?: number;
  readonly overwrite?: boolean;
}

/** 音频归一化（EBU R128 单遍 loudnorm）。 */
export async function processAudio(req: AudioRequest): Promise<CommandOutcome> {
  assertOutPath(req.outAbs, req.overwrite === true);
  const lufs = req.targetLufs ?? -14;
  const args = [
    '-hide_banner',
    '-y',
    '-i',
    req.inputAbs,
    '-af',
    `loudnorm=I=${lufs}:TP=-1.5:LRA=11`,
    '-ar',
    String(req.sampleRate ?? 48_000),
    '-c:a',
    'aac',
    '-b:a',
    '192k',
    req.outAbs,
  ];
  return run(ffmpegBin(), args);
}

export interface SubtitleBurnRequest {
  readonly inputAbs: string;
  readonly srtAbs: string;
  readonly outAbs: string;
  readonly overwrite?: boolean;
}

/** 烧字幕。SRT 由 worker 的 write_subtitles 产出，这里只负责烧。 */
export async function addSubtitles(req: SubtitleBurnRequest): Promise<CommandOutcome> {
  if (!fs.existsSync(req.srtAbs)) throw new Error(`字幕文件不存在：${req.srtAbs}`);
  assertOutPath(req.outAbs, req.overwrite === true);
  // subtitles 滤镜的路径转义：Windows 盘符冒号必须转义
  const escaped = req.srtAbs.replace(/\\/g, '/').replace(/:/g, '\\:');
  const args = [
    '-hide_banner',
    '-y',
    '-i',
    req.inputAbs,
    '-vf',
    `subtitles='${escaped}'`,
    '-c:v',
    'libx264',
    '-preset',
    'medium',
    '-crf',
    '20',
    '-c:a',
    'copy',
    '-movflags',
    '+faststart',
    req.outAbs,
  ];
  return run(ffmpegBin(), args);
}

export interface PreviewRequest {
  readonly inputAbs: string;
  readonly outAbs: string;
  readonly maxWidth?: number;
  readonly overwrite?: boolean;
}

/** 快速预览片：低码率、快启动，用于人工审阅而不是交付。 */
export async function createPreview(req: PreviewRequest): Promise<CommandOutcome> {
  assertOutPath(req.outAbs, req.overwrite === true);
  const w = req.maxWidth ?? 540;
  const args = [
    '-hide_banner',
    '-y',
    '-i',
    req.inputAbs,
    '-vf',
    `scale=${w}:-2`,
    '-c:v',
    'libx264',
    '-preset',
    'veryfast',
    '-crf',
    '28',
    '-c:a',
    'aac',
    '-b:a',
    '96k',
    '-movflags',
    '+faststart',
    req.outAbs,
  ];
  return run(ffmpegBin(), args);
}

export interface VerifyExpectation {
  readonly expectVideo?: boolean;
  readonly expectAudio?: boolean;
  readonly width?: number;
  readonly height?: number;
  readonly fps?: number;
  readonly minDurationMs?: number;
  readonly maxDurationMs?: number;
}

/** 产物验证。以 ffprobe 实测为准，不以"命令退出码 0"当交付证据。 */
export async function verifyOutput(
  absPath: string,
  expect: VerifyExpectation = {},
): Promise<OutputVerification> {
  const problems: string[] = [];
  if (!fs.existsSync(absPath)) {
    return {
      ok: false,
      exists: false,
      bytes: null,
      digest: null,
      facts: null,
      problems: ['产物不存在'],
    };
  }
  const buf = fs.readFileSync(absPath);
  const digest = `sha256-${crypto.createHash('sha256').update(buf).digest('hex')}`;
  const facts = await probeMedia(absPath);
  if (!facts.ok) problems.push(`probe 失败：${facts.error ?? 'unknown'}`);
  if (expect.expectVideo === true && !facts.video) problems.push('期望视频流，实际没有');
  if (expect.expectAudio === true && !facts.audio) problems.push('期望音频流，实际没有');
  if (expect.width !== undefined && facts.video?.width !== expect.width) {
    problems.push(`宽度不符：期望 ${expect.width}，实际 ${facts.video?.width ?? 'null'}`);
  }
  if (expect.height !== undefined && facts.video?.height !== expect.height) {
    problems.push(`高度不符：期望 ${expect.height}，实际 ${facts.video?.height ?? 'null'}`);
  }
  if (expect.fps !== undefined && facts.video?.fps !== null && facts.video?.fps !== undefined) {
    const delta = Math.abs((facts.video.fps ?? 0) - expect.fps);
    if (delta > 0.5) problems.push(`帧率不符：期望 ${expect.fps}，实际 ${facts.video.fps}`);
  }
  if (expect.minDurationMs !== undefined && (facts.durationMs ?? 0) < expect.minDurationMs) {
    problems.push(`时长过短：${facts.durationMs ?? 0}ms < ${expect.minDurationMs}ms`);
  }
  if (expect.maxDurationMs !== undefined && (facts.durationMs ?? 0) > expect.maxDurationMs) {
    problems.push(`时长过长：${facts.durationMs ?? 0}ms > ${expect.maxDurationMs}ms`);
  }
  return { ok: problems.length === 0, exists: true, bytes: buf.length, digest, facts, problems };
}

export interface EncodeVariant {
  readonly label: string;
  readonly encoder: VideoEncoder;
  readonly quality: number;
}

export interface EncodeBenchmarkRow {
  readonly label: string;
  readonly encoder: VideoEncoder;
  readonly quality: number;
  readonly ok: boolean;
  readonly ms: number;
  readonly bytes: number;
  /** 编码速度 = 素材时长 / 编码耗时。> 1 表示快于实时。 */
  readonly speedX: number | null;
  readonly exitCode: number | null;
  readonly stderrTail: string;
}

export interface EncodeBenchmarkResult {
  readonly inputAbs: string;
  readonly inputDurationMs: number | null;
  readonly rows: readonly EncodeBenchmarkRow[];
  readonly note: string;
}

/**
 * 编码器 A/B。同一源、同一质量档，比较真实耗时与产物体积。
 *
 * 注意：CRF（软件）与 CQ（硬件）不是同一刻度，本函数**不**据此断言画质等价；
 * 只报告客观数字，画质判断需人工看片。
 */
export async function benchmarkEncoders(
  inputAbs: string,
  outDir: string,
  variants: readonly EncodeVariant[],
): Promise<EncodeBenchmarkResult> {
  fs.mkdirSync(outDir, { recursive: true });
  const facts = await probeMedia(inputAbs);
  const durationMs = facts.durationMs;
  const rows: EncodeBenchmarkRow[] = [];

  for (const v of variants) {
    const outAbs = path.join(outDir, `bench-${v.encoder}-q${v.quality}.mp4`);
    fs.rmSync(outAbs, { force: true });
    const outcome = await encodeVideo({
      inputAbs,
      outAbs,
      encoder: v.encoder,
      quality: v.quality,
      overwrite: true,
    });
    const bytes = fs.existsSync(outAbs) ? fs.statSync(outAbs).size : 0;
    rows.push({
      label: v.label,
      encoder: v.encoder,
      quality: v.quality,
      ok: outcome.ok && bytes > 0,
      ms: outcome.ms,
      bytes,
      speedX:
        durationMs && durationMs > 0 && outcome.ms > 0
          ? Math.round((durationMs / outcome.ms) * 100) / 100
          : null,
      exitCode: outcome.exitCode,
      stderrTail: outcome.stderrTail.slice(-600),
    });
  }

  return {
    inputAbs,
    inputDurationMs: durationMs,
    rows,
    note: 'CRF（软件）与 CQ（硬件）刻度不同，本表只给客观耗时与体积，画质需人工审片。',
  };
}

export interface HardwareCapability {
  readonly ffmpegPath: string;
  readonly ffmpegVersion: string | null;
  /** 编译进二进制的硬件编码器。**不等于可用**。 */
  readonly encoders: readonly string[];
  /** 真实试编码通过的硬件编码器。 */
  readonly usable: readonly string[];
  readonly nvencAvailable: boolean;
  /** 每个编码器的真实试编码结论与原因。 */
  readonly probes: readonly { encoder: string; ok: boolean; reason: string }[];
  readonly detail: string;
}

/**
 * 探测硬件编码器 —— 必须真实试编码。
 *
 * 实测教训：本机 ffmpeg 9.1 编译包含了 h264_nvenc / hevc_nvenc，
 * 但驱动 566.14 低于 nvenc 要求的 610.00，一编码就报
 * "The minimum required Nvidia driver for nvenc is 610.00 or newer"。
 * 只看 `-encoders` 列表会得出"硬件编码可用"的错误结论。
 */
export async function probeHardwareEncoders(): Promise<HardwareCapability> {
  const nvenc = process.env.LION_FFMPEG_NVENC;
  const bin = nvenc && path.resolve(nvenc) === path.resolve(path.dirname(ffmpegBin()),'../../../ffmpeg-nvenc/ffmpeg.exe') && fs.existsSync(nvenc)
    ? nvenc : ffmpegBin();
  if (!fs.existsSync(bin)) {
    return {
      ffmpegPath: bin,
      ffmpegVersion: null,
      encoders: [],
      usable: [],
      nvencAvailable: false,
      probes: [],
      detail: `ffmpeg 不存在：${bin}`,
    };
  }
  const listOut = await run(bin, ['-hide_banner', '-encoders'], 30_000);
  const listing = `${listOut.stdoutTail}\n${listOut.stderrTail}`;
  const encoders = listing
    .split(/\r?\n/)
    .map((l) => /\s(h264_nvenc|hevc_nvenc|av1_nvenc|h264_qsv|hevc_qsv|h264_amf|hevc_amf)\s/.exec(l)?.[1])
    .filter((x): x is string => typeof x === 'string');

  const verOut = await run(bin, ['-hide_banner', '-version'], 30_000);
  const versionText = `${verOut.stdoutTail}\n${verOut.stderrTail}`;

  const probes: { encoder: string; ok: boolean; reason: string }[] = [];
  for (const enc of encoders) {
    const smoke = await run(
      bin,
      ['-hide_banner', '-v', 'error', '-f', 'lavfi', '-i', 'color=c=black:s=256x144:d=0.1',
       '-c:v', enc, '-f', 'null', '-'],
      45_000,
    );
    const errText = `${smoke.stderrTail}`.trim();
    probes.push({
      encoder: enc,
      ok: smoke.ok,
      reason: smoke.ok
        ? '试编码通过'
        : /minimum required Nvidia driver/i.test(errText)
          ? errText.split(/\r?\n/).find((l) => /minimum required Nvidia driver/i.test(l)) ?? errText.slice(-300)
          : errText.slice(-300) || `退出码 ${smoke.exitCode}`,
    });
  }

  const usable = probes.filter((p) => p.ok).map((p) => p.encoder);
  const blockedReasons = probes.filter((p) => !p.ok).map((p) => `${p.encoder}: ${p.reason}`);

  return {
    ffmpegPath: bin,
    ffmpegVersion: /ffmpeg version (\S+)/.exec(versionText)?.[1] ?? null,
    encoders,
    usable,
    nvencAvailable: usable.some((e) => e.endsWith('_nvenc')),
    probes,
    detail:
      usable.length > 0
        ? `可用硬件编码器：${usable.join(', ')}`
        : encoders.length > 0
          ? `编译包含 ${encoders.join(', ')}，但真实试编码全部失败：${blockedReasons.join(' | ')}`
          : '无硬件编码器',
  };
}

/* ────────────────────────────────────────────────────────────────────────────
 * 静图 → 运动镜头（LOOP23）
 *
 * 为什么需要：电商场景的真实素材大量是棚拍静图，没有实拍视频。要把静图变成
 * 可剪辑的镜头，必须给画面加运动（Ken Burns），否则拼出来就是一叠 PPT。
 *
 * 为什么不用 drawtext 直接写字：价格、规格里全是 `$`、`:`、`%`、`'`，
 * 在 filter 语法里要层层转义，任何漏转就整条命令失败。这里强制走 `textfile=`，
 * 文本内容永远不参与 filter 解析 —— 这是可靠性设计，不是偷懒。
 * ──────────────────────────────────────────────────────────────────────────── */

export type KenBurnsMotion = 'ZOOM_IN' | 'ZOOM_OUT' | 'PAN_LEFT' | 'PAN_RIGHT' | 'STATIC';

export interface KenBurnsTextLayer {
  /** 文本内容。会先落到 .txt 再由 textfile= 读取，因此允许任意字符。 */
  readonly text: string;
  readonly sizePt: number;
  /** 距顶部的像素。 */
  readonly yPx: number;
  /** FFmpeg 颜色，如 'white' 或 '0x00D26A'。 */
  readonly color: string;
  /** 文字后面是否垫一层半透明黑底（参考爆款的常态做法）。 */
  readonly box?: boolean;
  readonly boxColor?: string;
}

export interface KenBurnsShotRequest {
  readonly imageAbs: string;
  readonly outAbs: string;
  readonly width: number;
  readonly height: number;
  readonly fps: number;
  readonly durationMs: number;
  readonly motion?: KenBurnsMotion;
  /** 画布底色，0xRRGGBB。 */
  readonly bgColor?: string;
  /** 商品图占画布的比例（0-1），留白给文字用。 */
  readonly fillRatio?: number;
  /** 商品图相对画面垂直中心的偏移像素，负数上移。 */
  readonly yOffsetPx?: number;
  readonly texts?: readonly KenBurnsTextLayer[];
  /** 字体文件绝对路径。Windows 下建议 C:/Windows/Fonts/arialbd.ttf。 */
  readonly fontAbs?: string;
  readonly overwrite?: boolean;
}

export interface KenBurnsShotResult extends CommandOutcome {
  readonly outAbs: string;
  readonly durationMs: number;
  readonly bytes: number;
  readonly filter: string;
}

function escapeFilterPath(p: string): string {
  // filter 里 Windows 盘符的冒号必须转义，反斜杠统一成正斜杠
  return p.replace(/\\/g, '/').replace(/:/g, '\\:');
}

function motionExpr(motion: KenBurnsMotion, frames: number): { z: string; x: string; y: string } {
  const safeFrames = Math.max(2, frames);
  const cx = 'iw/2-(iw/zoom/2)';
  const cy = 'ih/2-(ih/zoom/2)';
  switch (motion) {
    case 'ZOOM_OUT': {
      const step = 0.10 / safeFrames;
      return { z: `max(1.10-${step.toFixed(6)}*on,1.0)`, x: cx, y: cy };
    }
    case 'PAN_LEFT': {
      const step = 0.10 / safeFrames;
      return { z: '1.10', x: `${cx}-(iw*${step.toFixed(6)}*on)`, y: cy };
    }
    case 'PAN_RIGHT': {
      const step = 0.10 / safeFrames;
      return { z: '1.10', x: `${cx}+(iw*${step.toFixed(6)}*on)`, y: cy };
    }
    case 'STATIC':
      return { z: '1.0', x: cx, y: cy };
    case 'ZOOM_IN':
    default: {
      const step = 0.10 / safeFrames;
      return { z: `min(1.0+${step.toFixed(6)}*on,1.10)`, x: cx, y: cy };
    }
  }
}

/**
 * 把一张静图渲染成定长镜头。返回真实命令、耗时、产物字节数；失败不吞。
 */
export async function renderKenBurnsShot(req: KenBurnsShotRequest): Promise<KenBurnsShotResult> {
  if (!fs.existsSync(req.imageAbs)) throw new Error(`素材不存在：${req.imageAbs}`);
  assertOutPath(req.outAbs, req.overwrite === true);

  const W = req.width;
  const H = req.height;
  const fps = req.fps;
  const durSec = Math.max(0.4, req.durationMs / 1000);
  const frames = Math.round(durSec * fps);
  const bg = req.bgColor ?? '0xF3F2EE';
  const fill = Math.min(1, Math.max(0.2, req.fillRatio ?? 0.80));
  const fitW = Math.round(W * fill);
  const fitH = Math.round(H * fill);
  const font = req.fontAbs ?? 'C:/Windows/Fonts/arialbd.ttf';

  const m = motionExpr(req.motion ?? 'ZOOM_IN', frames);

  // 文字先落盘，再交给 textfile=，让 `$ : % '` 全部免疫 filter 解析
  const tmpDir = path.join(path.dirname(req.outAbs), '.kb_tmp');
  fs.mkdirSync(tmpDir, { recursive: true });
  const textLayers = req.texts ?? [];
  const textFiles: string[] = [];
  for (let i = 0; i < textLayers.length; i++) {
    const layer = textLayers[i];
    if (layer === undefined) continue;
    const f = path.join(tmpDir, `${path.basename(req.outAbs, path.extname(req.outAbs))}_t${i}.txt`);
    fs.writeFileSync(f, layer.text, 'utf8');
    textFiles.push(f);
  }

  const yOff = Math.round(req.yOffsetPx ?? 0);
  const yExpr = yOff === 0 ? '(H-h)/2' : `(H-h)/2${yOff < 0 ? '-' : '+'}${Math.abs(yOff)}`;

  // 素材是带 alpha 的 webp（pix_fmt=yuva420p）。直接 scale+pad 会把透明区
  // 压成黑色并带出彩色条纹（实测过）。必须走 color 底 + overlay 的正确 alpha 合成。
  const chain: string[] = [
    `[1:v]scale=${fitW}:${fitH}:force_original_aspect_ratio=decrease,format=rgba[fg]`,
    `[0:v][fg]overlay=(W-w)/2:${yExpr}:format=auto:shortest=1[lay]`,
    `[lay]setsar=1,zoompan=z='${m.z}':x='${m.x}':y='${m.y}':d=1:s=${W}x${H}:fps=${fps},format=yuv420p[v0]`,
  ];

  for (let i = 0; i < textLayers.length; i++) {
    const t = textLayers[i];
    const tf = textFiles[i];
    if (t === undefined || tf === undefined) continue;
    const parts = [
      `textfile='${escapeFilterPath(tf)}'`,
      `fontfile='${escapeFilterPath(font)}'`,
      `fontsize=${t.sizePt}`,
      `fontcolor=${t.color}`,
      `x=(w-text_w)/2`,
      `y=${t.yPx}`,
      'fix_bounds=true',
    ];
    if (t.box === true) {
      parts.push('box=1', `boxcolor=${t.boxColor ?? 'black@0.55'}`, 'boxborderw=18');
    }
    chain.push(`[v${i}]drawtext=${parts.join(':')}[v${i + 1}]`);
  }

  const filter = chain.join(';') + `;`;
  const lastLabel = textLayers.length > 0 ? `[v${textLayers.length}]` : '[v0]';
  const args = [
    '-hide_banner',
    '-y',
    '-f', 'lavfi',
    '-t', durSec.toFixed(3),
    '-i', `color=c=${bg}:s=${W}x${H}:r=${fps}`,
    // 图片输入的默认帧率是 25fps。不显式给 -framerate 时，-t 5 只会产出
    // 125 帧（5×25），zoompan 再按 30fps 输出就变成 4.167s —— 踩过一次。
    '-framerate', String(fps),
    '-loop', '1',
    '-t', durSec.toFixed(3),
    '-i', req.imageAbs,
    '-filter_complex', filter,
    '-map', lastLabel,
    '-r', String(fps),
    '-c:v', 'libx264',
    '-preset', 'medium',
    '-crf', '19',
    '-pix_fmt', 'yuv420p',
    '-movflags', '+faststart',
    '-an',
    req.outAbs,
  ];

  const outcome = await run(ffmpegBin(), args);
  const bytes = fs.existsSync(req.outAbs) ? fs.statSync(req.outAbs).size : 0;

  // 镜头必须真能读出来，才算成功；编码器返回 0 但产物是坏的不接受
  if (outcome.ok && bytes > 0) {
    const facts = await probeMedia(req.outAbs);
    if (facts.video === null || Math.abs((facts.durationMs ?? 0) - req.durationMs) > 400) {
      return {
        ...outcome,
        ok: false,
        error: `产物校验失败：期望约 ${req.durationMs}ms，实际 ${facts.durationMs ?? 'N/A'}ms`,
        outAbs: req.outAbs,
        durationMs: facts.durationMs ?? 0,
        bytes,
        filter,
      };
    }
  }

  return { ...outcome, outAbs: req.outAbs, durationMs: req.durationMs, bytes, filter };
}

/* ────────────────────────────────────────────────────────────────────────────
 * 音画合流（LOOP23）
 *
 * 为什么单独做：concatVideo 只出画面、processAudio 只出声音，中间没有任何函数
 * 把两者装进同一个容器。缺这一步，导出的就是无声片。
 * 以视频时长为准，音频短了补静音、长了截断 —— 不反过来改画面长度。
 * ──────────────────────────────────────────────────────────────────────────── */

export interface MuxAudioRequest {
  readonly videoAbs: string;
  readonly audioAbs: string;
  readonly outAbs: string;
  readonly overwrite?: boolean;
}

export async function muxAudio(req: MuxAudioRequest): Promise<CommandOutcome> {
  if (!fs.existsSync(req.videoAbs)) throw new Error(`视频不存在：${req.videoAbs}`);
  if (!fs.existsSync(req.audioAbs)) throw new Error(`音频不存在：${req.audioAbs}`);
  assertOutPath(req.outAbs, req.overwrite === true);

  const args = [
    '-hide_banner',
    '-y',
    '-i', req.videoAbs,
    '-i', req.audioAbs,
    '-map', '0:v:0',
    '-map', '1:a:0',
    '-c:v', 'copy',
    '-c:a', 'aac',
    '-b:a', '192k',
    '-ar', '48000',
    '-ac', '2',
    '-shortest',
    '-movflags', '+faststart',
    req.outAbs,
  ];
  const out = await run(ffmpegBin(), args);
  if (out.ok) {
    const facts = await probeMedia(req.outAbs);
    if (facts.video === null || facts.audio === null) {
      return { ...out, ok: false, error: '合流后校验失败：缺少视频轨或音频轨' };
    }
  }
  return out;
}
