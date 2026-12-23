/**
 * LOOP30 公共契约 — Reality Learning Loop（主控 A 定义，唯一写入）。
 * 正式 Authority：human_correction / qa_result / generation_request / asset / product_truth。
 * 零运行时依赖、零 I/O。禁止独立 JSON 冒充数据库。
 */

export type KnowledgeType =
  | 'REAL_TRACE'
  | 'PRODUCT_VARIATION'
  | 'PHYSICAL_DEFECT'
  | 'CAPTURE_ARTIFACT'
  | 'AI_REALITY_DEVIATION'
  | 'HUMAN_CORRECTION';

export type KnowledgeScope =
  | 'FOUNDER'
  | 'COMPANY'
  | 'AGENCY'
  | 'CUSTOMER'
  | 'BRAND'
  | 'PRODUCT'
  | 'SPECIMEN'
  | 'ASSET'
  | 'ROLE';

export type KnowledgeStatus =
  | 'INFERRED'
  | 'PENDING_VERIFICATION'
  | 'VERIFIED'
  | 'SUPERSEDED'
  | 'ARCHIVED';

/** 存 human_correction.after_json 的知识对象 */
export interface RealityKnowledge {
  readonly knowledgeType: KnowledgeType;
  readonly content: string;
  readonly scope: KnowledgeScope;
  readonly status: KnowledgeStatus;
  readonly confidence: number;
  readonly version: number;
  readonly sourceRef: string | null;
  readonly evidenceRefs: readonly string[];
  readonly productRef: string | null;
  readonly supersedes: string | null;
  readonly author: string;
  readonly createdAt: string;
}

/** 原始表达的不可变记录（存 before_json） */
export interface FounderExpressionRaw {
  readonly text: string;
  readonly sha256: string;
  readonly source: string;
  readonly attachments: readonly { readonly path: string; readonly sha256: string }[];
  readonly capturedAt: string;
  readonly immutable: true;
}

export interface CaptureExpressionRequest {
  readonly projectId: string;
  readonly text: string;
  readonly source: string;
  readonly productId?: string | null;
  readonly attachments?: readonly { readonly path: string; readonly sha256: string }[];
  readonly actorId?: string;
}

export interface CaptureExpressionResult {
  readonly ok: boolean;
  readonly correctionId: string;
  readonly rawSha256: string;
  readonly understanding: RealityKnowledge | null;
  readonly error: string | null;
}

export interface ConfirmKnowledgeRequest {
  readonly correctionId: string;
  readonly projectId: string;
  readonly decision: 'VERIFY' | 'REJECT' | 'NOT_THIS' | 'REVISE';
  readonly revisionText?: string;
  readonly scope?: KnowledgeScope;
  readonly actorId: string;
}

export interface ConfirmKnowledgeResult {
  readonly ok: boolean;
  readonly correctionId: string;
  readonly status: KnowledgeStatus | null;
  readonly newCorrectionId?: string;
  readonly error: string | null;
}

export interface RealityDeltaFinding {
  readonly deltaId: string;
  readonly kind: 'AI_REALITY_DEVIATION' | 'REAL_TRACE' | 'NOT_DETERMINED';
  readonly region: string | null;
  readonly realRef: string | null;
  readonly generatedRef: string | null;
  readonly meanAbsDiff: number | null;
  readonly note: string;
  readonly status: KnowledgeStatus;
  readonly createdAt: string;
}

export interface KnowledgeQuery {
  readonly projectId: string;
  readonly productId?: string;
  readonly scope?: KnowledgeScope;
  readonly status?: KnowledgeStatus;
  readonly knowledgeType?: KnowledgeType;
}

/** 供生成链路使用的已确认规则 */
export interface VerifiedRule {
  readonly knowledgeId: string;
  readonly content: string;
  readonly scope: KnowledgeScope;
  readonly version: number;
  readonly status: 'VERIFIED';
  readonly productRef: string | null;
}

export const LOOP30_CHANNELS = {
  realityCapture: 'reality:capture',
  realityConfirm: 'reality:confirm',
  realityKnowledge: 'reality:knowledge',
  realityDelta: 'reality:delta',
  realityProductProfile: 'reality:product-profile',
} as const;

export type Loop30Channel = (typeof LOOP30_CHANNELS)[keyof typeof LOOP30_CHANNELS];
