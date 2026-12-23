/**
 * LOOP33 IMPERFECTION BUSINESS OS 契约（type-only）。
 * 主进程与渲染进程共用；不放运行时代码，避免 core 依赖 desktop。
 */

export type QaVerdict33 = 'PASS' | 'REJECT' | 'NEEDS_HUMAN' | 'NOT_DETERMINED' | 'BLOCKED';
export type QaRoute33 =
  | 'FIDELITY_COMPOSITE' | 'AI_IMAGE' | 'AI_VIDEO' | 'TIMELINE_RENDER'
  | 'REAL_FOOTAGE' | 'AI_ASSISTED' | 'VOICE' | 'EXPORT';
export type DeltaCandidate33 =
  | 'REAL_TRACE' | 'PRODUCT_VARIATION' | 'PHYSICAL_DEFECT'
  | 'CAPTURE_ARTIFACT' | 'AI_REALITY_DEVIATION' | 'HUMAN_CORRECTION';

export interface QaCheck33 {
  readonly name: string;
  readonly ok: boolean;
  readonly evidence: string | null;
  readonly severity: 'BLOCKING' | 'REVIEW' | 'INFO';
}

export interface QaGateRequest33 {
  readonly route: QaRoute33;
  readonly runtimeAvailable: boolean;
  readonly qaExecuted: boolean;
  readonly checks: readonly QaCheck33[];
  readonly meanAbsDiff: number | null;
  readonly candidate: DeltaCandidate33 | null;
  readonly ruleCount: number;
  readonly lineageVerified: boolean;
  readonly humanApproved: boolean;
  readonly projectId?: string | null | undefined;
  readonly assetId?: string | null | undefined;
}

export interface QaGateView33 {
  readonly gateId: string;
  readonly verdict: QaVerdict33;
  readonly reason: string;
  readonly route: QaRoute33;
  readonly failedChecks: readonly string[];
  readonly missingChecks: readonly string[];
  readonly ruleSignature: string;
  readonly enforced: true;
}

export interface BusinessOverview33 {
  readonly generatedAt: string;
  readonly principalRole: string;
  readonly customerCount: number;
  readonly projectCount: number;
  readonly productCount: number;
  readonly assetCount: number;
  readonly runningTasks: number;
  readonly pendingHumanReview: number;
  readonly qaRejected: number;
  readonly recentDeliveries: number;
  readonly outcomeRows: number;
  readonly correctionRows: number;
  readonly knowledgeAuditRows: number;
  readonly unboundProjects: number;
  readonly note: string;
}

export interface RoleStepView33 {
  readonly roleId: string;
  readonly taskId: string;
  readonly state: string;
  readonly output: Readonly<Record<string, unknown>>;
}

export interface WorkflowResult33 {
  readonly workflowId: string;
  readonly objective: string;
  readonly projectId: string | null;
  readonly steps: readonly RoleStepView33[];
  readonly verdict: string;
  readonly note: string;
  readonly createdAt: string;
}

export interface ConversationMessage33 {
  readonly messageId: string;
  readonly sessionId: string;
  readonly role: string;
  readonly content: string;
  readonly metaJson: string | null;
  readonly createdAt: string;
}

export interface OutcomeInsight33 {
  readonly insightId: string;
  readonly sampleSize: number;
  readonly confidence: 'LOW_SAMPLE' | 'MODERATE' | 'HIGH';
  readonly metrics: Readonly<Record<string, unknown>>;
  readonly rule: string;
  readonly provenance: string;
}

export interface FounderAnalysis33 {
  readonly mediaId: string;
  readonly ok: boolean;
  readonly analysis: Readonly<Record<string, unknown>>;
}
