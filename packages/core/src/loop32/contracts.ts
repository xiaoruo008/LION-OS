/** LOOP32 产品化契约。所有字段使用业务中文语境下的英文稳定键名。 */

export type Loop32Role = 'OWNER' | 'ADMIN' | 'EDITOR' | 'VIEWER';

export interface AuthSessionView {
  readonly token: string;
  readonly userId: string;
  readonly displayName: string;
  readonly workspaceId: string;
  readonly role: Loop32Role;
}

export interface LoginRequest {
  readonly userId: string;
  readonly password: string;
}

export interface MemberView32 {
  readonly userId: string;
  readonly displayName: string;
  readonly role: Loop32Role;
  readonly workspaceId: string;
}

export interface CreateMemberRequest {
  readonly displayName: string;
  readonly password: string;
  readonly role: Loop32Role;
  readonly workspaceId: string;
}

export interface CustomerView32 {
  readonly customerId: string;
  readonly workspaceId: string;
  readonly name: string;
  readonly market: string | null;
  readonly createdAt: string;
}

export interface BrandView32 {
  readonly brandId: string;
  readonly workspaceId: string;
  readonly customerId: string | null;
  readonly brandName: string;
  readonly notes: string | null;
  readonly createdAt: string;
}

export interface SpecimenView32 {
  readonly specimenId: string;
  readonly workspaceId: string;
  readonly skuId: string;
  readonly label: string;
  readonly notes: string | null;
  readonly status: string;
  readonly createdAt: string;
}

export interface FounderMediaInput32 {
  readonly projectId: string;
  /** 仅接受 system:pickFile 授权过的绝对路径；主进程校验后一次性消费。 */
  readonly absPath?: string | undefined;
  readonly skuId: string | null;
  readonly mediaKind: 'IMAGE' | 'VIDEO' | 'AUDIO' | 'FRAME';
  readonly sourceCategory: string;
  readonly relPath: string;
  readonly sha256: string;
  readonly bytes: number;
  readonly width: number | null;
  readonly height: number | null;
  readonly durationMs: number | null;
  readonly transcript: string | null;
  readonly note: string | null;
}

export interface FounderMediaView32 extends FounderMediaInput32 {
  readonly mediaId: string;
  readonly createdAt: string;
}

export interface FounderRegionInput32 {
  readonly mediaId: string;
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
  readonly sourceW: number;
  readonly sourceH: number;
  readonly note: string | null;
}

export interface OutcomeInput32 {
  readonly projectId: string;
  readonly exportId: string | null;
  readonly metric: string;
  readonly value: number | null;
  readonly measuredAt: string;
  readonly note: string | null;
  readonly source: string;
  /** Only automated imports supply a stable event key. Source must identify the store/account. */
  readonly importEventId?: string;
}

export interface OutcomeView32 extends OutcomeInput32 {
  readonly outcomeId: string;
  readonly workspaceId: string;
  readonly createdAt: string;
}

export interface OutcomeWork32 {
  readonly exportId: string;
  readonly channel: string;
  readonly createdAt: string;
  readonly durationMs: number;
  readonly cleanExport: boolean;
}

export interface VerifiedRuleView32 {
  readonly knowledgeId: string;
  readonly content: string;
  readonly scope: string;
  readonly version: number;
  readonly status: string;
  readonly productRef: string | null;
}

export interface LearningBundleView32 {
  readonly schema: 'lion.learning-bundle.v1';
  readonly workspaceId: string;
  readonly projectId: string;
  readonly skuId: string;
  readonly productFacts: Readonly<Record<string, unknown>>;
  readonly specimens: readonly SpecimenView32[];
  readonly rules: readonly VerifiedRuleView32[];
  readonly applied: Readonly<{
    productSource: string;
    preserveProductPixels: true;
    qaGate: 'REALITY_DELTA_MANDATORY';
    ruleSignature: string;
  }>;
  readonly excluded: readonly string[];
}

export interface DeltaRunRequest32 {
  readonly projectId: string;
  readonly realAssetId: string;
  readonly generatedAssetId: string;
  readonly note?: string;
  readonly region?: string | null;
}

export interface DeltaRunResult32 {
  readonly ok: boolean;
  readonly qaId: string | null;
  readonly kind: string;
  readonly meanAbsDiff: number | null;
  readonly note: string;
  readonly pipeline: string;
}

/** LOOP32 v7 客户级授权视图。 */
export interface CustomerGrantView32 {
  readonly aclId: string;
  readonly customerId: string;
  readonly userId: string;
  readonly displayName: string;
  readonly permission: 'READ' | 'WRITE';
  readonly createdAt: string;
}

/** LOOP32 规则 QA 门结论，随保真生成结果返回。 */
export interface FidelityQaGateView32 {
  readonly verdict: 'PASS' | 'REJECT' | 'NEEDS_HUMAN' | 'NOT_DETERMINED' | 'BLOCKED';
  readonly reason: string;
  readonly ruleSignature: string;
  readonly meanAbsDiff: number | null;
  readonly qaId: string | null;
  readonly enforced: true;
}
