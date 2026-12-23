/**
 * LOOP32 v7：主进程侧上传路径白名单。
 *
 * 安全边界：Renderer 不能通过 founder:media 传入任意 absPath 让主进程复制文件。
 * 只有 (a) 经 system:pickFile 原生对话框确认并登记的路径，或
 *      (b) LION 自有数据目录内的文件，才允许进入工作区。
 * 授权路径一次性消费；扩展名、大小、realpath 逃逸均在主进程校验。
 */

import fs from 'node:fs';
import path from 'node:path';

const ALLOWED_EXTENSIONS: ReadonlySet<string> = new Set([
  '.png', '.jpg', '.jpeg', '.webp', '.bmp', '.tif', '.tiff',
  '.mp4', '.mov', '.mkv', '.webm', '.avi', '.m4v',
  '.wav', '.mp3', '.m4a', '.aac', '.flac', '.ogg',
]);

export const assetImportExtensions = {
  image: new Set(['.png', '.jpg', '.jpeg', '.webp', '.bmp', '.tif', '.tiff']),
  video: new Set(['.mp4', '.mov', '.mkv', '.webm', '.avi', '.m4v']),
  audio: new Set(['.wav', '.mp3', '.m4a', '.aac', '.flac', '.ogg']),
  text: new Set(['.txt', '.md', '.csv']),
  document: new Set(['.pdf', '.docx', '.xlsx', '.pptx']),
} as const;

export const MAX_UPLOAD_BYTES = 512 * 1024 * 1024;

export interface UploadPathVerdict {
  readonly ok: boolean;
  readonly reason: string;
  readonly normalized: string;
}

export class UploadPathGuard {
  readonly #grants = new Map<number, Set<string>>();

  grant(webContentsId: number, absPath: string): void {
    if (webContentsId < 0 || !absPath) return;
    const key = this.#key(absPath);
    let set = this.#grants.get(webContentsId);
    if (!set) {
      set = new Set<string>();
      this.#grants.set(webContentsId, set);
    }
    set.add(key);
    if (set.size > 64) {
      const first = set.values().next().value;
      if (typeof first === 'string') set.delete(first);
    }
  }

  /** 校验并一次性消费授权。 */
  consume(webContentsId: number, absPath: string): boolean {
    const key = this.#key(absPath);
    const set = this.#grants.get(webContentsId);
    if (!set || !set.has(key)) return false;
    set.delete(key);
    return true;
  }

  has(webContentsId: number, absPath: string): boolean {
    return this.#grants.get(webContentsId)?.has(this.#key(absPath)) ?? false;
  }

  clear(webContentsId: number): void {
    this.#grants.delete(webContentsId);
  }

  grantedCount(webContentsId: number): number {
    return this.#grants.get(webContentsId)?.size ?? 0;
  }

  #key(absPath: string): string {
    return path.resolve(absPath).replace(/[\\/]+$/, '').toLowerCase();
  }
}

function within(root: string, candidate: string): boolean {
  const rel = path.relative(root, candidate);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

/** 纯判定：不依赖 Electron，可在 Node 测试中直接运行。 */
export function verifyUploadPath(input: {
  readonly absPath: string;
  readonly granted: boolean;
  readonly allowedRoots: readonly string[];
  readonly maxBytes?: number;
  readonly allowedExtensions?: ReadonlySet<string>;
  /** 仅主进程内部 callHandler 可置 true；Renderer 请求由 authorizeIpc 注入 __webContentsId。 */
  readonly trustedInternal?: boolean;
}): UploadPathVerdict {
  const normalized = path.resolve(input.absPath);
  const fail = (reason: string): UploadPathVerdict => ({ ok: false, reason, normalized });
  if (!path.isAbsolute(normalized)) return fail('路径不是绝对路径');
  if (normalized.includes('\0')) return fail('路径包含非法空字符');
  if (normalized.startsWith('\\\\')) return fail('不允许 UNC / 设备命名空间路径');

  const ext = path.extname(normalized).toLowerCase();
  if (!(input.allowedExtensions ?? ALLOWED_EXTENSIONS).has(ext)) return fail(`不允许的媒体类型：${ext || '(无扩展名)'}`);

  let stat: fs.Stats;
  try {
    stat = fs.statSync(normalized);
  } catch {
    return fail('源文件不存在或不可访问');
  }
  if (!stat.isFile()) return fail('源路径不是普通文件');
  if (stat.size === 0) return fail('空文件');
  const max = input.maxBytes ?? MAX_UPLOAD_BYTES;
  if (stat.size > max) return fail(`文件超过 ${max} 字节上限`);

  const roots = input.allowedRoots.map((r) => path.resolve(r).toLowerCase());
  const lower = normalized.toLowerCase();
  const inRoots = roots.some((root) => within(root, lower));
  if (!input.granted && !inRoots && !input.trustedInternal) {
    return fail('路径既未经过文件选择器授权，也不在允许目录内');
  }

  // 防止符号链接 / 联接点把路径指向系统敏感文件。
  let real = normalized;
  try {
    real = fs.realpathSync(normalized);
  } catch {
    // Windows 上 realpath 偶发失败，降级用规范化路径。
  }
  const realLower = real.toLowerCase();
  // 独立 QA B2：granted=true 时也不能短路 realpath 校验。
  if (input.granted && realLower !== lower) {
    return fail('授权路径存在符号链接或重定向，拒绝复制');
  }
  if (!input.granted && !input.trustedInternal && !roots.some((root) => within(root, realLower))) {
    return fail('真实路径逃逸出允许目录');
  }
  return { ok: true, reason: 'ALLOWED', normalized };
}
