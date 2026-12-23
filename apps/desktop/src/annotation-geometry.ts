/**
 * 圈画几何纯函数（PHASE6 UI 反馈）。无 DOM/React 依赖，确定性可单测。
 * 画布坐标 ⇄ 归一化 0..1 坐标；视频缩放后标注仍对齐。
 */

export interface Pt { readonly x: number; readonly y: number }
export interface Rect { readonly x: number; readonly y: number; readonly w: number; readonly h: number }

/** 画布像素点 → 归一化坐标（0..1，越界钳制）。 */
export function toNormalized(pt: Pt, width: number, height: number): Pt {
  if (!(width > 0) || !(height > 0)) return { x: 0, y: 0 };
  const x = Math.min(1, Math.max(0, pt.x / width));
  const y = Math.min(1, Math.max(0, pt.y / height));
  return { x, y };
}

/** 归一化坐标 → 画布像素点。 */
export function toPixels(pt: Pt, width: number, height: number): Pt {
  return { x: pt.x * width, y: pt.y * height };
}

/** 由拖拽起止点构造归一化矩形（处理反向拖拽，保证 w/h > 0）。 */
export function normalizedRect(start: Pt, end: Pt): Rect {
  return {
    x: Math.min(start.x, end.x),
    y: Math.min(start.y, end.y),
    w: Math.abs(end.x - start.x),
    h: Math.abs(end.y - start.y),
  };
}

/** 归一化矩形是否退化（太小不保存，避免误点产生无意义标注）。 */
export function isDegenerate(r: Rect, min = 0.005): boolean {
  return r.w < min || r.h < min;
}

/** 时间(秒) → 帧号；fps 非法时返回 0，不产生 NaN 入库。 */
export function secondsToFrame(sec: number, fps: number): number {
  if (!Number.isFinite(sec) || sec < 0 || !Number.isFinite(fps) || fps <= 0) return 0;
  return Math.floor(sec * fps);
}

/** 帧号 → 时间(秒)。 */
export function frameToSeconds(frame: number, fps: number): number {
  if (!Number.isFinite(frame) || frame < 0 || !Number.isFinite(fps) || fps <= 0) return 0;
  return frame / fps;
}

/** 帧号是否落在 [start,end] 闭区间。 */
export function frameInRange(frame: number, start: number, end: number): boolean {
  return frame >= start && frame <= end;
}
