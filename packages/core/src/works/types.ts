/**
 * Works 业务资产模型。
 *
 * ADR-002 D10：Works 只负责业务资产。
 * 本文件**故意不包含**任何任务状态 / 队列 / 执行者字段。
 * 若有人想在这里加 `status`、`queuePosition`、`assignedAgent`、`retryCount`，
 * 请先读 ADR-002 —— 那是把 Works 变成第二个 Authority 的第一步。
 */

/** 溯源外键。只是"这条资产由哪个任务产出"，不是状态。 */
export interface AuthorityTrace {
  readonly authorityTaskId: string;
  readonly producedAt: string;
}

export type AssetKind = 'image' | 'video' | 'audio' | 'text' | 'document';

export interface AssetRecord {
  readonly assetId: string;
  readonly workId: string;
  readonly kind: AssetKind;
  /** 内容寻址：sha256-<hex>。以内容而非路径作为身份。 */
  readonly digest: string;
  /** 相对 Works 根目录的路径，禁止绝对路径 */
  readonly relPath: string;
  readonly bytes: number;
  readonly createdAt: string;
  readonly tags: readonly string[];
  /** 可缺失：手工创建的资产没有来源任务 */
  readonly trace?: AuthorityTrace;
}

export interface SkuRecord {
  readonly workId: string;
  readonly skuCode: string;
  readonly name: string;
  readonly market: string;
  readonly language: string;
  readonly attributes: Readonly<Record<string, string>>;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export type TimelineTrackKind = 'video' | 'audio' | 'text' | 'image';

export interface TimelineClip {
  readonly clipId: string;
  readonly assetId: string;
  readonly trackKind: TimelineTrackKind;
  readonly startMs: number;
  readonly durationMs: number;
  readonly inMs: number;
  /**
   * 图片片段的运动方式（LOOP24 新增，可选）。
   * 只有 trackKind='image' 生效；不填等价 STATIC，即旧行为。
   * 静态图 + zoompan 仍然只是静态素材，不等于 AI 视频生成 —— 数据里必须
   * 通过 shot 的 generation_method 区分，不能靠这一项冒充动态镜头。
   */
  readonly motion?: 'ZOOM_IN' | 'ZOOM_OUT' | 'PAN_LEFT' | 'PAN_RIGHT' | 'STATIC';
}

export interface TimelineProject {
  readonly projectId: string;
  readonly workId: string;
  readonly width: number;
  readonly height: number;
  readonly fps: number;
  readonly durationMs: number;
  readonly clips: readonly TimelineClip[];
  readonly updatedAt: string;
}

/**
 * 意图草稿 —— 用户表达"我想做什么"，但**不是任务**。
 * 只有 Authority 可用时，草稿才能被提交并取得 authorityTaskId。
 * 草稿不得自行生成 task_id，也不得进入任何队列。
 */
export interface IntentDraft {
  readonly intentId: string;
  readonly workId: string;
  readonly text: string;
  readonly createdAt: string;
  /** 提交后回填。为空表示从未提交。这是整份模型里唯一与任务相关的字段。 */
  readonly submittedAuthorityTaskId?: string;
}

export interface ReportRecord {
  readonly reportId: string;
  readonly workId: string;
  readonly kind: 'qa' | 'research' | 'publish' | 'other';
  readonly relPath: string;
  readonly digest: string;
  readonly createdAt: string;
}

/** Works 中允许出现的顶层实体。用于守卫测试的完整性检查。 */
export type WorksEntity = SkuRecord | AssetRecord | TimelineProject | IntentDraft | ReportRecord;
