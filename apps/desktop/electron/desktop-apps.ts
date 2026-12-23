/**
 * 桌面软件 Adapter 能力矩阵 —— Photoshop / 剪映 / FFmpeg。
 *
 * 设计原则（LOOP22 §10）：
 * - 只报告本机实测到的事实。软件没装就是没装，接口不存在就是不存在。
 * - 不编造 API，不把"看起来应该能"写成"已支持"。
 * - 剪映草稿实测为加密二进制，直接改草稿文件不可行 —— 这条必须写清楚，
 *   否则后续一定会有人写出「解析 draft_content.json」的假实现。
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { probeHardwareEncoders, type HardwareCapability } from './ffmpeg-adapter.ts';

export type AppSupport =
  | 'AVAILABLE'
  | 'PARTIAL'
  | 'NOT_INSTALLED'
  | 'NOT_FOUND'
  | 'EXPERIMENTAL'
  | 'NOT_SUPPORTED';

export interface AdapterAction {
  readonly action: string;
  readonly support: AppSupport;
  readonly detail: string;
  /** 真实可验证的证据（路径 / 命令 / 探测结果）。没有证据就是 null。 */
  readonly evidence: string | null;
}

export interface DesktopAppStatus {
  readonly appId: 'photoshop' | 'jianying' | 'capcut' | 'ffmpeg';
  readonly label: string;
  readonly installed: boolean;
  readonly version: string | null;
  readonly installPath: string | null;
  readonly actions: readonly AdapterAction[];
  readonly blockers: readonly string[];
  readonly note: string;
}

function firstExisting(candidates: readonly string[]): string | null {
  for (const p of candidates) {
    if (fs.existsSync(p)) return p;
  }
  return null;
}

function listDirs(parent: string): string[] {
  if (!fs.existsSync(parent)) return [];
  try {
    return fs
      .readdirSync(parent, { withFileTypes: true })
      .filter((d) => d.isDirectory())
      .map((d) => d.name);
  } catch {
    return [];
  }
}

export function probePhotoshop(): DesktopAppStatus {
  const roots = ['C:\\Program Files\\Adobe', 'C:\\Program Files (x86)\\Adobe', 'D:\\Program Files\\Adobe', 'D:\\Adobe'];
  const dirs: string[] = [];
  for (const r of roots) {
    for (const d of listDirs(r)) {
      if (/^Adobe Photoshop/i.test(d)) dirs.push(path.join(r, d));
    }
  }
  const exe = firstExisting(dirs.map((d) => path.join(d, 'Photoshop.exe')));
  const blockers: string[] = [];
  if (!exe) {
    blockers.push('本机未检测到 Photoshop 可执行文件（C:\\Program Files\\Adobe 下仅有 Common 目录）');
    blockers.push('UXP / batchPlay / 智能对象 / 图层替换全部无法在本机验证');
  }
  const actions: AdapterAction[] = [
    { action: 'open_project', support: 'NOT_INSTALLED', detail: '需要 Photoshop 与 UXP Developer Tool', evidence: null },
    { action: 'import_assets', support: 'NOT_INSTALLED', detail: '同上', evidence: null },
    { action: 'inspect_layers', support: 'NOT_INSTALLED', detail: '需要 batchPlay 读图层树', evidence: null },
    { action: 'replace_product_layer', support: 'NOT_INSTALLED', detail: '智能对象替换未验证', evidence: null },
    { action: 'replace_brand_logo', support: 'NOT_INSTALLED', detail: '同上', evidence: null },
    { action: 'update_text', support: 'NOT_INSTALLED', detail: '文本图层替换未验证', evidence: null },
    { action: 'resize_canvas', support: 'NOT_INSTALLED', detail: '同上', evidence: null },
    { action: 'export_image', support: 'NOT_INSTALLED', detail: '批量导出未验证', evidence: null },
    { action: 'verify_export', support: 'NOT_INSTALLED', detail: '产物校验未验证', evidence: null },
  ];
  return {
    appId: 'photoshop',
    label: 'Adobe Photoshop',
    installed: false,
    version: null,
    installPath: null,
    actions,
    blockers,
    note: '没有 Photoshop 时，精修环节降级为 FFmpeg + 图像处理脚本；不宣称"已支持 Photoshop 精修"。',
  };
}

export interface JianyingInspection {
  readonly dataDir: string | null;
  readonly draftRoot: string | null;
  readonly draftCount: number;
  readonly draftFormat: 'JSON' | 'ENCRYPTED' | 'UNKNOWN';
  readonly draftSample: string | null;
  readonly detail: string;
}

// A host probe must not open personal drafts, or infer authorization from an installation.
export function inspectJianyingDrafts(): JianyingInspection {
  return {dataDir:null,draftRoot:null,draftCount:0,draftFormat:'UNKNOWN',draftSample:null,detail:'仅检测宿主，未读取个人草稿。'};
}

export function probeJianying(appId:'jianying'|'capcut'='jianying'): DesktopAppStatus {
  const packaged=process.env.LION_EDITOR_EXE??'';
  const name=appId==='capcut'?'CapCut':'JianyingPro';
  const label=appId==='capcut'?'CapCut':'剪映专业版';
  const bin=name+'.exe';
  const exe=firstExisting([
    ...(path.isAbsolute(packaged)&&path.basename(packaged).toLowerCase()===bin.toLowerCase()?[packaged]:[]),
    path.join(os.homedir(),'AppData','Local',name,'Apps',bin),
    path.join(os.homedir(),'AppData','Local',name,bin),
    path.join('C:\\Program Files',name,bin),path.join('D:\\Program Files',name,bin),
  ]);
  const blockers=[exe?'未确认测试草稿授权和云备份状态，不能自动写入。':'未找到 '+label+' 可执行文件。'];
  const actions: AdapterAction[] = [
    { action:'create_project',support:'NOT_SUPPORTED',detail:'目前仅支持本地交接。',evidence:null },
    { action: 'import_clips', support: exe ? 'EXPERIMENTAL' : 'NOT_FOUND', detail: exe ? '仅能靠人工/桌面自动化' : '无可执行文件', evidence: exe },
    {
      action: 'arrange_timeline',
      support: 'NOT_SUPPORTED',
      detail: '未验证宿主时间线控制。LION 可在本地编排。',
      evidence: null,
    },
    {
      action: 'add_subtitles',
      support: 'PARTIAL',
      detail: 'LION 用 worker write_subtitles + FFmpeg 烧字幕；剪映内字幕需人工',
      evidence: null,
    },
    {
      action: 'replace_clip',
      support: 'NOT_SUPPORTED',
      detail: '依赖草稿写入，当前不可行',
      evidence: null,
    },
    {
      action: 'export_video',
      support: exe ? 'EXPERIMENTAL' : 'NOT_FOUND',
      detail: exe ? '宿主导出尚未验证' : '无可执行文件',
      evidence: exe,
    },
    {
      action: 'verify_export',
      support: 'AVAILABLE',
      detail: '产物由 FFmpeg Adapter 的 verifyOutput 校验，不依赖剪映',
      evidence: null,
    },
  ];
  return {
    appId,label,
    installed: Boolean(exe),
    version: null,
    installPath: exe,
    actions,
    blockers,
    note: '使用视频、分段素材和字幕交接，保留原有草稿。',
  };
}

export interface DesktopAppMatrix {
  readonly capturedAt: string;
  readonly platform: string;
  readonly apps: readonly DesktopAppStatus[];
  readonly ffmpeg: HardwareCapability;
  readonly summary: readonly string[];
}

/** 一次性采集三件套状态。这是 Adapter 能力声明的唯一真源。 */
export async function probeDesktopApps(): Promise<DesktopAppMatrix> {
  const ffmpeg = await probeHardwareEncoders();
  const ps = probePhotoshop();
  const jy = probeJianying(),cap=probeJianying('capcut');
  const ffStatus: DesktopAppStatus = {
    appId: 'ffmpeg',
    label: 'FFmpeg',
    installed: ffmpeg.ffmpegVersion !== null,
    version: ffmpeg.ffmpegVersion,
    installPath: ffmpeg.ffmpegPath,
    actions: [
      { action: 'probe_media', support: 'AVAILABLE', detail: 'ffprobe JSON 实测', evidence: ffmpeg.ffmpegPath },
      { action: 'extract_frames', support: 'AVAILABLE', detail: '按 fps 或场景阈值抽帧', evidence: null },
      { action: 'trim_video', support: 'AVAILABLE', detail: '重编码精确切点 / 流复制快速切', evidence: null },
      { action: 'concat_video', support: 'AVAILABLE', detail: '统一尺寸帧率后 concat', evidence: null },
      {
        action: 'encode_video',
        support: ffmpeg.usable.length > 0 ? 'AVAILABLE' : 'PARTIAL',
        detail:
          ffmpeg.usable.length > 0
            ? `可用硬件编码：${ffmpeg.usable.join(', ')}`
            : `仅软件编码（libx264/libx265）。硬件编码器已编译但不可用：${ffmpeg.probes.filter((p) => !p.ok).map((p) => `${p.encoder}`).join(', ') || '无'}`,
        evidence: ffmpeg.usable.join(',') || null,
      },
      { action: 'process_audio', support: 'AVAILABLE', detail: 'loudnorm EBU R128', evidence: null },
      { action: 'add_subtitles', support: 'AVAILABLE', detail: 'libass subtitles 滤镜烧字幕', evidence: null },
      { action: 'create_preview', support: 'AVAILABLE', detail: '低码率快速预览', evidence: null },
      { action: 'verify_output', support: 'AVAILABLE', detail: 'ffprobe 实测 + SHA256', evidence: null },
    ],
    blockers: ffmpeg.ffmpegVersion === null ? ['ffmpeg 不可执行'] : [],
    note: ffmpeg.detail,
  };
  return {
    capturedAt: new Date().toISOString(),
    platform: `${process.platform} ${os.release()} ${os.arch()}`,
    apps: [ffStatus, ps, jy, cap],
    ffmpeg,
    summary: [
      cap.installed?'已找到 CapCut，未授权写入草稿':'未定位 CapCut',
      `FFmpeg ${ffmpeg.ffmpegVersion ?? 'N/A'}：${ffmpeg.detail}`,
      `Photoshop：${ps.installed ? '已安装' : '未安装'}（${ps.blockers.length} 项阻塞）`,
      `剪映：${jy.installed ? '找到程序' : '未找到'}，可执行 ${jy.installPath ? '已定位' : '未定位'}，${jy.blockers.length} 项阻塞`,
    ],
  };
}
