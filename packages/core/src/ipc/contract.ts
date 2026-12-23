/**
 * IPC 契约（主进程 ↔ 渲染进程）。
 *
 * 规则（Electron 安全）：
 *  - 渲染进程无 Node 访问；只能通过 preload 暴露的白名单通道。
 *  - 每个通道显式声明请求/响应类型。
 *  - 所有输入在主进程再次校验（不能信任渲染进程）。
 */

export type Availability = 'UNKNOWN' | 'REACHABLE' | 'UNAVAILABLE';

// TimelineClip 只在 works/types.ts 定义一次，避免 index.ts 出现同名歧义导出。
import type { TimelineClip } from '../works/types.ts';
export type { TimelineClip };

// LOOP28 统一契约（Assistant / 审核 / 岗位能力）。类型定义在 loop28/contracts.ts，
// 这里只做 type-only 引用，避免循环依赖与运行时耦合。
import type {
  AssistantChatRequest,
  AssistantChatResponse,
  AssistantMessage,
  AssistantToolDescriptor,
  ReviewQueue,
  ReviewItem,
  ReviewDecision,
  EmployeeCapability,
} from '../loop28/contracts.ts';

// LOOP30 Reality Learning Loop 契约（type-only 引用）
import type {
  CaptureExpressionRequest,
  CaptureExpressionResult,
  ConfirmKnowledgeRequest,
  ConfirmKnowledgeResult,
  RealityKnowledge,
  RealityDeltaFinding,
  KnowledgeQuery,
  VerifiedRule,
} from '../loop30/contracts.ts';

// LOOP32 产品化契约（type-only 引用）
import type {
  AuthSessionView, LoginRequest, MemberView32, CreateMemberRequest,
  CustomerView32, BrandView32, SpecimenView32,
  FounderMediaInput32, FounderMediaView32, FounderRegionInput32,
  OutcomeInput32, OutcomeView32, OutcomeWork32, LearningBundleView32,
  DeltaRunRequest32, DeltaRunResult32, CustomerGrantView32, FidelityQaGateView32,
} from '../loop32/contracts.ts';

// LOOP33 商业操作系统契约（type-only 引用）
import type {
  QaGateRequest33, QaGateView33, BusinessOverview33, WorkflowResult33,
  ConversationMessage33, OutcomeInsight33, FounderAnalysis33,
} from '../loop33/contracts.ts';

export interface AppInfo {
  readonly offline?: boolean;
  readonly appVersion: string;
  readonly electron: string;
  readonly node: string;
  readonly chrome: string;
  readonly platform: string;
  readonly dbPath: string;
  readonly dataDir: string;
  readonly workspaceRoot: string;
  readonly electronVersion: string;
  readonly chromeVersion: string;
  readonly nodeVersion: string;
  readonly dataRoot: string;
  readonly repoRoot: string;
  readonly uptimeMs: number;
  readonly devServer: string | null;
}

export interface AuthorityStatus {
  readonly availability: Availability;
  readonly detail: string;
  readonly adapter: string;
  readonly capabilities: Readonly<Record<string, boolean>>;
  readonly selectedAuthority: string | null;
  readonly secondAuthorityCreated: boolean;
  readonly agentExecution: string;
}

export interface WorkspaceRow {
  readonly workspaceId: string;
  readonly name: string;
  readonly createdAt: string;
}

export interface ProjectRow {
  readonly projectId: string;
  readonly workspaceId: string;
  readonly customerId: string | null;
  readonly name: string;
  readonly objective: string | null;
  readonly status: string;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface ProductSourceVariant {
  readonly id: string;
  readonly title: string;
  readonly sku: string | null;
  readonly price: string | null;
  readonly currency: string | null;
  readonly available: boolean | null;
  readonly options: Readonly<Record<string, string>>;
}

export interface ProductSourceImage {
  readonly url: string;
  readonly alt: string | null;
  readonly role: string;
}

/** 官方商品页的一次真实抓取结果。抓不到的字段保持 null，不用推断补齐。 */
export interface ProductSourceExtract {
  readonly url: string;
  readonly finalUrl: string | null;
  readonly fetchedAt: string;
  readonly httpStatus: number | null;
  readonly title: string | null;
  readonly vendor: string | null;
  readonly handle: string | null;
  readonly currency: string | null;
  readonly priceMin: string | null;
  readonly priceMax: string | null;
  readonly optionNames: readonly string[];
  readonly variants: readonly ProductSourceVariant[];
  readonly images: readonly ProductSourceImage[];
  readonly description: string | null;
  readonly specs: Readonly<Record<string, string>>;
  readonly rating: { value: number; count: number; source: string } | null;
  readonly jsonLd: unknown;
  readonly pageTextSample: string;
  readonly warnings: readonly string[];
}

export interface CreatorProfileRow {
  readonly creatorId: string;
  readonly projectId: string;
  readonly mode: 'AI_CREATOR' | 'REAL_CREATOR';
  readonly displayName: string;
  readonly referenceAssetId: string | null;
  readonly consentNote: string | null;
  readonly disclosureRequired: boolean;
  readonly createdAt: string;
}

export interface ProductTruthRow {
  readonly skuId: string;
  readonly projectId: string;
  readonly skuCode: string;
  readonly name: string;
  readonly category: string | null;
  readonly market: string | null;
  readonly language: string | null;
  readonly attributes: Readonly<Record<string, string>>;
  readonly coreSellingPoints: readonly string[];
  readonly forbiddenClaims: readonly string[];
  readonly dimensionNote: string | null;
  readonly materialNote: string | null;
  readonly provenance: string;
  readonly verified: boolean;
  readonly createdAt: string;
  readonly updatedAt: string;
}

/** PI-GATE-03：SKU 选择器只读视图，字段全部来自 Works 真实产品 Authority。 */
export interface ProductSkuView {
  readonly referenceIds?: readonly string[];
  readonly skuId: string;
  readonly skuCode: string;
  readonly name: string;
  readonly category: string | null;
  readonly verified: boolean;
  readonly imageAssetId: string | null;
}

export interface AssetRow {
  readonly assetId: string;
  readonly projectId: string;
  readonly skuId: string | null;
  readonly kind: string;
  readonly role: string | null;
  readonly digest: string;
  readonly relPath: string;
  readonly bytes: number;
  readonly width: number | null;
  readonly height: number | null;
  readonly durationMs: number | null;
  readonly createdAt: string;
}

export interface CorrectionRow {
  readonly correctionId: string;
  readonly projectId: string;
  readonly targetKind: string;
  readonly targetId: string;
  readonly before: unknown;
  readonly after: unknown;
  readonly reason: string | null;
  readonly createdAt: string;
}

export interface ImportAssetRequest {
  readonly projectId: string;
  /**
   * 源文件绝对路径。
   * LOOP24 修正：契约此前写作 `absPath`，但 main.ts 实现、Analyzer 渲染层、
   * selftest 全部使用 `sourcePath` —— 类型与实现漂移，按实现（唯一真源）对齐。
   */
  readonly sourcePath: string;
  readonly kind: 'image' | 'video' | 'audio' | 'text' | 'document';
  readonly role?: string | undefined;
  readonly skuId?: string | undefined;
}

export interface ImportedAsset extends AssetRow {
  readonly probe: MediaProbe | null;
}

export interface MediaProbe {
  readonly durationSec: number;
  readonly formatName: string | null;
  readonly bitrate: number;
  readonly video: { codec: string | null; width: number | null; height: number | null; fps: string | null } | null;
  readonly audio: { codec: string | null; sampleRate: string | null; channels: number | null } | null;
}

export type SourceKind = 'YOUTUBE' | 'TIKTOK' | 'INSTAGRAM' | 'META_AD_LIBRARY' | 'USER_IMPORT';

export type AuthState = 'AUTH_REQUIRED' | 'AUTHORIZED' | 'NOT_SUPPORTED' | 'DEGRADED';

export interface SourceStatus {
  readonly source: SourceKind;
  readonly authState: AuthState;
  readonly detail: string;
  readonly supports: readonly string[];
  readonly doesNotSupport: readonly string[];
}

export interface ReferenceRow {
  readonly refId: string;
  readonly projectId: string;
  readonly platform: string;
  readonly sourceUrl: string;
  readonly title: string | null;
  readonly creator: string | null;
  readonly publishedAt: string | null;
  readonly collectedAt: string;
  readonly durationMs: number | null;
  readonly views: number | null;
  readonly likes: number | null;
  readonly comments: number | null;
  readonly shares: number | null;
  readonly engagementRate: number | null;
  readonly adStatus: string;
  readonly metricsAvailable: string;
  readonly collectionMethod: string;
  readonly confidence: number | null;
  readonly localAssetId: string | null;
}

export interface ShotRow {
  readonly shotId: string;
  readonly idx: number;
  readonly startMs: number;
  readonly endMs: number;
  readonly shotType: string | null;
  readonly visualDesc: string | null;
  readonly cameraMotion: string | null;
  readonly creatorAction: string | null;
  readonly productAction: string | null;
  readonly productVisibility: string | null;
  readonly onScreenText: string | null;
  readonly spokenDialogue: string | null;
  readonly audioNote: string | null;
  readonly hookRole: string | null;
  readonly emotionalTone: string | null;
  readonly transition: string | null;
  readonly frameRef: string | null;
}

export interface AnalysisRow {
  readonly analysisId: string;
  readonly refId: string;
  readonly modelId: string;
  readonly createdAt: string;
  readonly durationMs: number;
  readonly shotCount: number;
  readonly hookText: string | null;
  readonly shots: readonly ShotRow[];
  readonly summary: Readonly<Record<string, unknown>>;
}

export interface StrategyRow {
  readonly strategyId: string;
  readonly projectId: string;
  readonly modelId: string;
  readonly persona: string | null;
  readonly hook: string | null;
  readonly script: string | null;
  readonly shotPlan: readonly Record<string, unknown>[];
  readonly voiceStrategy: string | null;
  readonly subtitleStyle: string | null;
  readonly cta: string | null;
  readonly riskNotes: string | null;
  readonly truthCheck: string | null;
  readonly createdAt: string;
}

export interface SubtitleCue {
  readonly index: number;
  readonly startMs: number;
  readonly endMs: number;
  readonly text: string;
}

export interface SubtitleStyle {
  readonly marginL?: number;
  readonly marginR?: number;
  readonly fontName: string;
  readonly fontSize: number;
  readonly primaryColour: string;
  readonly outlineColour: string;
  readonly backColour: string;
  readonly outline: number;
  readonly shadow: number;
  readonly marginV: number;
  readonly alignment: number;
}

export interface TimelineDoc {
  readonly timelineId: string;
  readonly projectId: string;
  readonly versionNo: number;
  readonly width: number;
  readonly height: number;
  readonly fps: number;
  readonly durationMs: number;
  readonly clips: readonly TimelineClip[];
  readonly createdAt: string;
}

export interface HermesVideoInputs {
  readonly skuId: string;
  readonly analysisId: string;
  readonly referenceId: string;
  readonly assetIds: readonly string[];
  readonly appliedRuleIds: readonly string[];
  readonly voiceoverAssetId?: string;
  readonly productFactVersion?: string;
}

export interface HermesResearchStep {
  readonly tool: string;
  readonly startedAt: string;
  readonly durationMs: number;
  readonly input: Record<string, unknown>;
  readonly result: Record<string, unknown>;
}

export interface CommercialBudgetView {
  readonly earlierPending?: number;
  readonly independentRound?: boolean;
  readonly pendingCount?: number;
  readonly unbounded?: boolean;
  readonly authorizedCny: number | null;
  readonly reservedCny: number | null;
  readonly spentCny: number | null;
  readonly remainingCny: number | null;
  readonly approvedAt: string | null;
  readonly cloudProductPhotosAuthorized: boolean;
  readonly originalWithoutExactReferenceAuthorized: boolean;
  readonly unsettled: boolean;
}

export interface CommercialProviderView {
  readonly serviceLabel?: string;
  readonly authorized: boolean;
  readonly configured: boolean;
  readonly authHttpStatus: number | null;
  readonly accountModels: readonly string[];
  readonly listingVerified: boolean;
  readonly quotedCnyPerMillionTokens: number | null;
  readonly maxChargeCny: number | null;
  readonly blocker: string;
  readonly checkedAt: string;
}

export interface CommercialProductReview {
  readonly checkedAt: string;
  readonly photos: readonly { assetId:string; sha256:string; ocrState:'READ'|'NO_TEXT'|'UNAVAILABLE'; text:readonly string[] }[];
  readonly comparison: readonly { assetIds:readonly string[]; observation:string|null; model:string|null; device:string|null }[];
}

export type ProductRegionPurpose = 'folds' | 'top' | 'base' | 'hardware';
export interface ProductRegionSelection {
  readonly assetId: string;
  readonly purpose: ProductRegionPurpose;
  readonly bounds: readonly [number, number, number, number];
}
export interface ProductRegionEvidence extends ProductRegionSelection {
  readonly originalSha256: string;
  readonly cropSha256: string;
  readonly width: number;
  readonly height: number;
  readonly thumbnail: string;
  readonly visibleObservation: string | null;
  readonly printedText: readonly string[];
  readonly model: string | null;
}
export interface ProductDetailReview {
  readonly reviewId: string;
  readonly checkedAt: string;
  readonly regions: readonly ProductRegionEvidence[];
  readonly humanDecision: { readonly notedAt:string; readonly foldCount:number; readonly ends:string } | null;
}

export interface CommercialReferenceReview {
  readonly state:string;
  readonly checkedAt:string;
  readonly sources:readonly { url:string; title:string|null; httpStatus:number|null; hasMediaMetadata:boolean }[];
}

export interface PreproductionEvidence {
  readonly productImages: readonly { assetId:string; sha256:string; model:string|null; device:string|null; observation:string|null }[];
  readonly reference: { url:string; httpStatus:number|null; title:string|null; publicVideoCount:number; status:'PAGE_READ'|'UNAVAILABLE'; note:string } | null;
  readonly referenceMediaAnalyzed: boolean;
  readonly quotedProductionCny: null;
  readonly paidProductionAuthorized: false;
  readonly derivedFromTaskId?: string;
  readonly review?: { proposedShots:number; excludedUnconfirmedEntries:number; referencePending:boolean };
  readonly research?: readonly HermesResearchStep[];
}

export interface RenderRequest {
  readonly projectId: string;
  readonly timelineId: string | null;
  readonly clips: readonly TimelineClip[];
  readonly width: number;
  readonly height: number;
  readonly fps: number;
  readonly cues: readonly SubtitleCue[];
  readonly style: SubtitleStyle;
  readonly burnSubtitles: boolean;
  /** 图片片段底色。商品图多为透明底，默认黑会吞掉黑色商品。 */
  readonly padColour?: string;
  readonly backgroundMode?: 'solid' | 'blur';
  /**
   * 配音轨（LOOP24 新增，可选）。给了就用它做最终音轨（apad/atrim 对齐到
   * 时间线总长），替代从片段里抽音频。由 LION 的 voice:generate 产出后传入，
   * 保证音画在同一趟 render_timeline 里合流，不另开一条 mux 后处理。
   */
  readonly voiceoverPath?: string | null;
  /**
   * 逐镜配音（LOOP24 新增，可选）。给了就用它替代 voiceoverPath：
   * 每段按 startMs 延迟后混成一条音轨，再 apad/atrim 对齐到时间线总长。
   * 用途：一个镜头一句旁白，配音与镜头严格同步，不需要再做一次外部对齐。
   */
  readonly voiceovers?: readonly { readonly assetId: string; readonly startMs: number }[];
  /** LOOP25：现场底噪在混音里的增益（0–1）。片段自带音轨时才生效。 */
  readonly ambienceGain?: number;
}

export interface RenderResult {
  readonly workerRequestId?: string;
  readonly ok: boolean;
  readonly relPath: string | null;
  readonly absPath: string | null;
  readonly digest: string | null;
  readonly bytes: number | null;
  readonly durationMs: number | null;
  readonly stderrTail: string;
  readonly command: string;
}

export interface QaFinding {
  readonly severity: 'PASS' | 'WARN' | 'FAIL';
  readonly code: string;
  readonly message: string;
  readonly detail?: string;
}

export interface QaReport {
  readonly qaId: string;
  readonly targetAbsPath: string;
  readonly preset: string;
  readonly passed: boolean;
  readonly technical: Readonly<Record<string, unknown>>;
  readonly findings: readonly QaFinding[];
  readonly createdAt: string;
}

export interface ModelCallRequest {
  readonly capability: 'llm' | 'vlm' | 'ocr' | 'asr' | 'tts' | 'embedding';
  readonly payload: Readonly<Record<string, unknown>>;
}

export interface ModelCallResult {
  readonly ok: boolean;
  readonly capability: string;
  readonly model: string | null;
  readonly device: string | null;
  readonly output: unknown;
  readonly durationMs: number;
  readonly error: string | null;
}

/* ─── LOOP35：独立伴侣窗口 + 软件知识库 + 多模态引导 ─── */

/** 知识库命中条目（来自 software_knowledge 表，全部为真实扫描/登记内容）。 */
export interface KnowledgeHit {
  readonly id: string;
  readonly scope: string;
  readonly page: string;
  readonly intent: string;
  readonly question: string;
  readonly answer: string;
  readonly steps: readonly string[];
  readonly boundaries: readonly string[];
  readonly tone: string;
  readonly score: number;
}

/** 知识库统计（布尔由真实落库条目推导，不硬编码）。 */
export interface KnowledgeStats {
  readonly total: number;
  readonly byScope: Readonly<Record<string, number>>;
  readonly source: string;
  readonly loadedAt: string;
}

/** 伴侣对话结果：知识库命中 + 本地 LLM 组织，失败降级为知识原文，绝不编造。 */
export interface CompanionAskResult {
  readonly answer: string;
  readonly hits: readonly KnowledgeHit[];
  readonly source: 'llm' | 'knowledge' | 'guide' | 'none';
  readonly error: string | null;
}

/** 主进程捕获的主窗口截图（VLN 视觉识别输入）。 */
export interface CompanionScreenshotResult {
  readonly ok: boolean;
  readonly path: string | null;
  readonly error: string | null;
}

export interface WorkerHealth {
  readonly alive: boolean;
  readonly pid: number | null;
  readonly restarts: number;
  readonly lastError: string | null;
  readonly protocolVersion: string | null;
}

export interface SelfTestReport {
  readonly ok: boolean;
  readonly steps: readonly { name: string; ok: boolean; detail: string }[];
  readonly screenshotPath: string | null;
  readonly dbPath: string;
}

// ─── LOOP22 Creative Studio ────────────────────────────────────────────────

export type DnaFieldState = 'PRESENT' | 'MISSING' | 'UNVERIFIED';

export interface CreativeDnaField {
  readonly field: string;
  readonly state: DnaFieldState;
  readonly value: string | null;
  readonly note: string | null;
}

export interface CreativeProductDna {
  readonly skuId: string;
  readonly projectId: string;
  readonly skuCode: string;
  readonly name: string;
  readonly category: string | null;
  readonly market: string | null;
  readonly language: string | null;
  readonly description: string | null;
  readonly dimensions: string | null;
  readonly materials: readonly string[];
  readonly colors: readonly string[];
  readonly structure: string | null;
  readonly features: readonly string[];
  readonly accessories: readonly string[];
  readonly usage: string | null;
  readonly verifiedClaims: readonly string[];
  readonly forbiddenClaims: readonly string[];
  readonly referenceImages: readonly { assetId: string; role: string | null; relPath: string }[];
  readonly provenance: string;
  readonly verified: boolean;
  readonly completeness: number;
  readonly fields: readonly CreativeDnaField[];
  readonly gaps: readonly string[];
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface CreativeBrandDna {
  readonly brandId: string;
  readonly projectId: string;
  readonly brandName: string;
  readonly logoAssetId: string | null;
  readonly logoRelPath: string | null;
  readonly colors: readonly string[];
  readonly fonts: readonly string[];
  readonly brandVoice: string | null;
  readonly description: string | null;
  readonly targetMarket: string | null;
  readonly approvedCopy: readonly string[];
  readonly forbiddenCopy: readonly string[];
  readonly visualGuidelines: string | null;
  readonly provenance: string;
  readonly completeness: number;
  readonly gaps: readonly string[];
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface CreativeBrandDnaInput {
  readonly projectId: string;
  readonly brandName: string;
  readonly logoAssetId?: string | null;
  readonly colors?: readonly string[];
  readonly fonts?: readonly string[];
  readonly brandVoice?: string | null;
  readonly description?: string | null;
  readonly targetMarket?: string | null;
  readonly approvedCopy?: readonly string[];
  readonly forbiddenCopy?: readonly string[];
  readonly visualGuidelines?: string | null;
}

export interface CreativeProductDnaExtInput {
  readonly skuId: string;
  readonly structureNote?: string | null;
  readonly features?: readonly string[];
  readonly accessories?: readonly string[];
  readonly usageNote?: string | null;
  readonly colors?: readonly string[];
  readonly dimensions?: Readonly<Record<string, string>>;
  readonly materials?: readonly string[];
  readonly referenceAssetIds?: readonly string[];
}

export type AdapterSupport =
  | 'AVAILABLE'
  | 'PARTIAL'
  | 'NOT_INSTALLED'
  | 'NOT_FOUND'
  | 'EXPERIMENTAL'
  | 'NOT_SUPPORTED';

export interface CreativeAdapterAction {
  readonly action: string;
  readonly support: AdapterSupport;
  readonly detail: string;
  readonly evidence: string | null;
}

export interface CreativeAppStatus {
  readonly appId: 'photoshop' | 'jianying' | 'capcut' | 'ffmpeg';
  readonly label: string;
  readonly installed: boolean;
  readonly version: string | null;
  readonly installPath: string | null;
  readonly actions: readonly CreativeAdapterAction[];
  readonly blockers: readonly string[];
  readonly note: string;
}

export interface CreativeDesktopMatrix {
  readonly capturedAt: string;
  readonly platform: string;
  readonly apps: readonly CreativeAppStatus[];
  readonly ffmpeg: {
    readonly ffmpegPath: string;
    readonly ffmpegVersion: string | null;
    /** 编译进二进制的硬件编码器 */
    readonly encoders: readonly string[];
    /** 真实试编码通过的硬件编码器 */
    readonly usable: readonly string[];
    readonly nvencAvailable: boolean;
    readonly detail: string;
  };
  readonly summary: readonly string[];
}

export type CreativeStepStatus = 'EXECUTED' | 'SKIPPED' | 'BLOCKED' | 'PENDING';

export interface CreativeWorkflowStep {
  readonly idx: number;
  readonly name: string;
  readonly status: CreativeStepStatus;
  readonly detail: string;
  readonly artifact: string | null;
}

export interface CreativeBriefElement {
  readonly kind: 'KEEP' | 'BORROW' | 'REPLACE' | 'FORBID';
  readonly item: string;
  readonly reason: string;
}

export interface CreativeBrief {
  readonly briefId: string;
  readonly projectId: string;
  readonly workflowType: 'IMAGE' | 'VIDEO';
  readonly refAnalysisId: string | null;
  readonly skuId: string | null;
  readonly brandId: string | null;
  readonly objective: string;
  readonly elements: readonly CreativeBriefElement[];
  readonly promptSkeleton: string;
  readonly promptVariables: Readonly<Record<string, string>>;
  readonly qcCriteria: readonly string[];
  readonly generator: string;
  readonly createdAt: string;
  readonly inputGaps: readonly string[];
}

export interface CreativePreflight {
  readonly canProduce: boolean;
  readonly blockers: readonly string[];
  readonly warnings: readonly string[];
  readonly product: CreativeProductDna | null;
  readonly brand: CreativeBrandDna | null;
  readonly analysis: {
    readonly analysisId: string;
    readonly refId: string;
    readonly modelId: string;
    readonly durationMs: number;
    readonly shotCount: number;
    readonly hookText: string | null;
  } | null;
}

export interface CreativeProductionTask {
  readonly taskId: string;
  readonly projectId: string;
  readonly workflowType: string;
  readonly skuId: string | null;
  readonly brandId: string | null;
  readonly refAnalysisId: string | null;
  readonly briefId: string | null;
  readonly providerId: string | null;
  readonly modelId: string | null;
  readonly promptVersion: string | null;
  readonly toolVersion: string | null;
  readonly state: string;
  readonly attempts: number;
  readonly rejected: readonly string[];
  readonly acceptedAssetId: string | null;
  readonly acceptedExportId: string | null;
  readonly generationCost: number | null;
  readonly processingCost: number | null;
  readonly humanTimeMin: number | null;
  readonly finalStatus: string;
  readonly customerFeedback: string | null;
  readonly marketingOutcome: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface CreativeProductionShot {
  readonly shotId: string;
  readonly taskId: string;
  readonly idx: number;
  readonly startMs: number;
  readonly endMs: number;
  readonly purpose: string | null;
  readonly prompt: string | null;
  readonly refAssetIds: readonly string[];
  readonly state: string;
  readonly attempts: number;
  readonly outputAssetId: string | null;
  readonly qaId: string | null;
  readonly error: string | null;
}

export interface CreativeCreateTaskResult {
  readonly ok: boolean;
  readonly task: CreativeProductionTask | null;
  readonly brief: CreativeBrief | null;
  readonly steps: readonly CreativeWorkflowStep[];
  readonly shots: readonly CreativeProductionShot[];
  readonly blockers: readonly string[];
}

export interface CreativeLedger {
  readonly projectId: string;
  readonly tasks: number;
  readonly tasksWithAcceptedOutput: number;
  readonly totalAttempts: number;
  readonly rejectedCount: number;
  readonly generationCost: number | null;
  readonly processingCost: number | null;
  readonly humanTimeMin: number | null;
  readonly costPerAccepted: number | null;
  readonly lines: readonly { label: string; value: number | null; note: string }[];
  readonly notes: readonly string[];
}

export interface CreativeEditTemplate {
  readonly templateId: string;
  readonly name: string;
  readonly version: string;
  readonly workflowType: string;
  readonly category: string | null;
  readonly platform: string | null;
  readonly targetDurationMs: number | null;
  readonly shotStructure: readonly { idx: number; purpose: string; durationMs: number; shotType: string }[];
  readonly assetRequirements: string | null;
  readonly usageNote: string | null;
  readonly usageCount: number;
  readonly adoptedCount: number;
  readonly avgHumanCorrectionMin: number | null;
}

export interface CreativeOtioResult {
  readonly ok: boolean;
  readonly timelineId: string | null;
  readonly clipCount: number;
  readonly problems: readonly string[];
  readonly roundTrip: { ok: boolean; clipCount: number; problems: readonly string[]; detail: string } | null;
  readonly otio: unknown;
  readonly savedPath: string | null;
}

export interface CreativeMediaFacts {
  readonly ok: boolean;
  readonly absPath: string;
  readonly formatName: string | null;
  readonly durationMs: number | null;
  readonly sizeBytes: number | null;
  readonly video: { codec: string | null; width: number | null; height: number | null; fps: number | null } | null;
  readonly audio: { codec: string | null; sampleRate: number | null; channels: number | null } | null;
  readonly error: string | null;
}

export interface CreativeBenchmarkRow {
  readonly label: string;
  readonly encoder: string;
  readonly quality: number;
  readonly ok: boolean;
  readonly ms: number;
  readonly bytes: number;
  readonly speedX: number | null;
  readonly exitCode: number | null;
}

export interface CreativeBenchmark {
  readonly inputAbs: string;
  readonly inputDurationMs: number | null;
  readonly rows: readonly CreativeBenchmarkRow[];
  readonly note: string;
}

/* ─── LOOP23 凭证与 LLM ─────────────────────────────────────────────────── */

export type CredentialStatusView = 'CONFIGURED' | 'NOT_CONFIGURED';
export type CredentialSourceView = 'SYSTEM_ENV' | 'ENV_FILE' | 'NONE';
export type CredentialLaneView = 'VIDEO' | 'IMAGE' | 'LLM' | 'BUDGET';

/** 只读投影。刻意不含任何值、不含掩码、不含可还原片段。 */
export type CredentialProbeStatus = 'NOT_PROBED' | 'VALID' | 'INVALID';

export interface CredentialSlotView {
  readonly lane: CredentialLaneView;
  readonly env: string;
  readonly label: string;
  readonly status: CredentialStatusView;
  readonly source: CredentialSourceView;
  readonly lengthBand: 'EMPTY' | 'TOO_SHORT' | 'NORMAL';
  /** 有值 ≠ 服务端认。没探测过就是 NOT_PROBED。 */
  readonly probe: {
    readonly status: CredentialProbeStatus;
    readonly detail: string;
    readonly httpStatus: number | null;
    readonly at: string;
    readonly endpoint: string;
  };
}

export interface CredentialReportView {
  readonly loaded: boolean;
  readonly slots: readonly CredentialSlotView[];
  readonly configuredCount: number;
  readonly validCount: number;
  readonly invalidCount: number;
  readonly budgetApproved: boolean;
}

export interface CredentialProbeView {
  readonly at: string;
  readonly rows: readonly {
    readonly env: string;
    readonly label: string;
    readonly status: CredentialProbeStatus;
    readonly httpStatus: number | null;
    readonly detail: string;
  }[];
  readonly validCount: number;
  readonly invalidCount: number;
  /** 恒为 false —— 只调元数据端点，不产生任何费用。 */
  readonly billable: false;
}

/** AI 服务中心的只读投影。密钥字段的值恒为空。 */
export type ClientProviderId = 'astra' | 'flash' | 'deepseek' | 'image' | 'seedance' | 'longxiabot' | 'zerofa';

export interface ClientApiFieldView {
  readonly key: string;
  readonly label: string;
  readonly kind: 'secret' | 'text';
  readonly value: string;
  readonly configured: boolean;
}

export interface ClientApiProviderView {
  readonly id: ClientProviderId;
  readonly label: string;
  readonly capability: 'LLM' | 'IMAGE' | 'VIDEO';
  readonly capabilityLabel: '大语言模型' | '生图' | '生视频';
  readonly status:
    | 'WAITING_FOR_CONFIGURATION'
    | 'CONFIGURED'
    | 'DISABLED'
    | 'REACHABLE_ADAPTER_UNVERIFIED'
    | 'INVALID';
  readonly enabled: boolean;
  readonly updatedAt: string | null;
  readonly fields: readonly ClientApiFieldView[];
  readonly lastTest?: ClientApiTestResult;
}

export interface ClientApiTestResult {
  readonly provider: ClientProviderId;
  readonly status: string;
  readonly detail: string;
  readonly httpStatus: number | null;
  readonly at: string;
  readonly videoModels?: readonly string[];
}

/** LOOP05 客户可见积分。内置本地能力不进入账本。 */
export interface CreditEntryView {
  readonly entryId: string;
  readonly requestId: string;
  readonly providerId: string;
  readonly modelId: string;
  readonly providerKind: 'IMAGE' | 'VIDEO' | 'LLM';
  readonly costCny: number;
  readonly points: number;
  readonly createdAt: string;
  readonly note: string;
}

export interface CreditStatusView {
  readonly balance: number;
  readonly openingBalance: number;
  readonly spentPoints: number;
  readonly spentCny: number;
  readonly cnyEquivalent: number;
  readonly creditsPerCny: number;
  readonly entryCount: number;
  readonly entries: readonly CreditEntryView[];
}

/** PHASE3：镜头来源分流建议（AI 生成 / 客户实拍 / 已有素材）。 */
export interface ShotClassifyRequest {
  readonly shots: readonly {
    readonly shotId: string;
    readonly description: string;
    readonly purpose?: string | undefined;
    readonly hasCustomerAsset?: boolean | undefined;
    readonly assetId?: string | undefined;
  }[];
}
export interface ShotClassifyResult {
  readonly shots: readonly {
    readonly shotId: string;
    readonly source: 'AI_GENERATED' | 'CUSTOMER_SHOOT' | 'EXISTING_ASSET';
    readonly reason: string;
    readonly confidence: 'HIGH' | 'MEDIUM' | 'LOW';
    readonly requiresHuman: boolean;
  }[];
  readonly summary: {
    readonly total: number;
    readonly bySource: Readonly<Record<'AI_GENERATED' | 'CUSTOMER_SHOOT' | 'EXISTING_ASSET', number>>;
    readonly needsHuman: number;
  };
}

/** PHASE6 帧级反馈：圈画几何（归一化 0..1 坐标）。 */
export interface FrameAnnotationView {
  readonly kind: 'RECT' | 'ARROW' | 'POLYGON' | 'TEXT' | 'CIRCLE';
  readonly x: number;
  readonly y: number;
  readonly w?: number | undefined;
  readonly h?: number | undefined;
  readonly points?: readonly { readonly x: number; readonly y: number }[] | undefined;
  readonly text?: string | undefined;
  readonly color?: string | undefined;
}

/** PHASE6 帧级反馈提交请求（由人类显式填写）。 */
export interface FrameFeedbackRecordReq {
  readonly tenantId: string;
  readonly projectId: string;
  readonly stage: string;
  readonly subject: string;
  readonly decision: 'ACCEPT' | 'REJECT' | 'REVISE';
  readonly rationale: string;
  readonly actorId: string;
  readonly videoId: string;
  readonly versionId: string;
  readonly startFrame: number;
  readonly endFrame: number;
  readonly fps: number;
  readonly annotations: readonly FrameAnnotationView[];
  readonly issueType: string;
  readonly desiredChange: string;
  readonly beforeAsset: string | null;
  readonly afterAsset: string | null;
  readonly accepted: boolean;
  readonly outcome: string | null;
}

/** PHASE2 统一 Connector 视图（只读展示；密钥/健康由主进程权威模块产生）。 */
export interface ConnectorView {
  readonly connectorId: string;
  readonly name: string;
  readonly capabilityType: string;
  readonly integrationType: string;
  readonly localOrRemote: 'LOCAL' | 'REMOTE';
  readonly version: string;
  readonly licenseCode: string;
  readonly commercialPermission: 'CLEAR' | 'REVIEW_REQUIRED' | 'PROHIBITED' | 'UNVERIFIED';
  readonly authType: string;
  readonly dataBoundary: 'LOCAL_ONLY' | 'LEAVES_MACHINE' | 'UNKNOWN';
  readonly estimatedCost: string;
  readonly availabilityStatus: 'AVAILABLE' | 'UNAVAILABLE' | 'NOT_TESTED';
  readonly healthStatus: 'HEALTHY' | 'UNHEALTHY' | 'UNKNOWN';
  readonly lastVerifiedAt: string;
  readonly supportedWorkflows: readonly string[];
  readonly fitForLion: 'HIGH' | 'MEDIUM' | 'LOW';
  readonly note: string;
}

export interface LlmProviderView {
  readonly providerId: string;
  readonly label: string;
  readonly baseUrl: string;
  readonly modelId: string;
  readonly modelIdVerified: boolean;
  readonly declaredVersion: string;
  readonly capability: readonly string[];
  readonly price: {
    readonly amount: number | null;
    readonly unit: string | null;
    readonly currency: string | null;
    readonly verified: boolean;
  };
  readonly credentialEnv: string;
  readonly credentialStatus: CredentialStatusView;
  readonly notes: string;
}

export interface LlmDryRunView {
  readonly providerId: string;
  readonly modelId: string;
  readonly requestUnits: number;
  readonly credentialStatus: string;
  readonly priceVerified: boolean;
  readonly budgetApproved: boolean;
  readonly canExecute: boolean;
  readonly blockers: readonly string[];
  readonly summary: string;
}

/** FINAL DELIVERY：应用内云端图片生成（Qwen-Image via Moyu）真实结果。 */
export interface ImageGenerateView {
  readonly ok: boolean;
  readonly provider: 'moyu';
  readonly route: string;
  readonly endpoint: string;
  readonly model: string;
  readonly httpStatus: number | null;
  readonly requestId: string | null;
  readonly credentialFingerprint: string | null;
  readonly sourceUrl: string | null;
  readonly savedPath: string | null;
  readonly bytes: number | null;
  readonly sha256: string | null;
  readonly durationMs: number;
  readonly error: string | null;
}

/** FINAL DELIVERY：应用内云端 LLM（DeepSeek via Moyu）真实生成结果。 */
export interface LlmGenerateView {
  readonly ok: boolean;
  readonly provider: 'moyu';
  readonly route: string;
  readonly endpoint: string;
  readonly model: string;
  readonly content: string | null;
  readonly httpStatus: number | null;
  readonly requestId: string | null;
  readonly usage: { promptTokens: number; completionTokens: number; totalTokens: number } | null;
  readonly costCny: number | null;
  readonly credentialFingerprint: string | null;
  readonly intentKey: string;
  readonly durationMs: number;
  readonly retryCount: number;
  readonly error: string | null;
}

/** 通道名 → 请求/响应类型。作为唯一真源，主进程与 preload 都从此生成。 */
export interface IpcMap {
  'app:info': { req: void; res: AppInfo };
  'authority:status': { req: void; res: AuthorityStatus };
  'works:listWorkspaces': { req: void; res: readonly WorkspaceRow[] };
  'works:createWorkspace': { req: { name: string }; res: WorkspaceRow };
  'works:listProjects': { req: { workspaceId?: string }; res: readonly ProjectRow[] };
  'works:createProject': {
    req: { workspaceId: string; name: string; objective?: string | undefined; customerId?: string | null | undefined };
    res: ProjectRow;
  };
  'project:bindCustomer': {
    req: { projectId: string; customerId: string | null };
    res: { readonly ok: true; readonly projectId: string; readonly customerId: string | null };
  };
  'works:getProductTruth': { req: { projectId: string }; res: ProductTruthRow | null };
  /** PI-GATE-03：只读列出当前项目真实 SKU，供 UI 选择，禁止前端硬编码。 */
  'works:listProductSkus': { req: { projectId: string }; res: readonly ProductSkuView[] };
  'product:extractFromUrl': { req: { url: string }; res: ProductSourceExtract };
  'product:downloadImage': {
    req: { projectId: string; url: string; role?: string; skuId?: string; productId?: string };
    res: AssetRow & {
      readonly sourceUrl: string;
      readonly downloadedAt: string;
      readonly fileName: string;
      readonly fileSize: number;
      readonly sha256: string;
    };
  };
  'works:saveProductTruth': { req: Omit<ProductTruthRow, 'createdAt' | 'updatedAt'>; res: ProductTruthRow };
  'works:listAssets': { req: { projectId: string }; res: readonly AssetRow[] };
  'works:listVideoCandidates': { req: { projectId: string; skuId: string }; res: readonly AssetRow[] };
  'works:importAsset': { req: ImportAssetRequest; res: ImportedAsset };
  'works:setWorkspaceSources': { req: { projectId: string; skuId: string; assetIds: readonly string[]; voiceoverAssetId?: string }; res: { ok: true } };
  'works:listCorrections': { req: { projectId: string }; res: readonly CorrectionRow[] };
  'works:interview': {req:{projectId:string;op:string;asset?:string;text?:string;index?:number};res:Record<string,unknown>|null};
  'app:wakeKey': {req:{key:string};res:boolean};
  'works:catalogBatch': {req:{projectId:string;op:string;goal?:string};res:Record<string,unknown>|null};
  'works:nativeBoard': {req:{projectId:string;op:string;revision?:string;brief?:string;shot?:string;note?:string};res:Record<string,unknown>|null};
  'works:orderStatus': {req:{projectId:string};res:{task:string;state:string;revision:number;folded:boolean;missing:string[];site?:boolean;grid?:string|undefined;clips?:{url:string;label:string}[];partial?:string|undefined;reason?:string}|null};
  'app:agentRadar': {req:{prepare?:boolean};res:{offline:boolean;prepared:boolean;checkedAt:string;agents:{name:string;current:string|null;target:string|null;status:string}[]}};
  'works:creationReview': { req:{projectId:string;query?:string}; res:unknown };
  'works:rememberTurn': { req:{projectId:string;input:string;answer:string}; res:{ok:true} };
  'works:renameProject': { req:{projectId:string;name:string}; res:ProjectRow };
  'works:continueProduct': { req:{projectId:string;skuId:string}; res:ProjectRow };
  'works:setCorrectionActive': { req: { projectId: string; correctionId: string; active: boolean }; res: { ok: true } };
  'works:addCorrection': {
    req: { projectId: string; targetKind: string; targetId: string; before: unknown; after: unknown; reason?: string };
    res: CorrectionRow;
  };
  'works:integrity': { req: void; res: { ok: boolean; quickCheck: string; foreignKeyViolations: number; schemaVersion: number } };
  'works:backup': { req: void; res: { path: string; bytes: number; digest: string } };
  'works:stats': { req: void; res: Readonly<Record<string, number>> };
  'works:listCreators': { req: { projectId: string }; res: readonly CreatorProfileRow[] };
  'works:saveCreator': {
    req: {
      creatorId?: string | undefined;
      projectId: string;
      mode: 'AI_CREATOR' | 'REAL_CREATOR';
      displayName: string;
      referenceAssetId?: string | null | undefined;
      consentNote?: string | null | undefined;
      disclosureRequired?: boolean | undefined;
    };
    res: CreatorProfileRow;
  };
  'works:archiveProject': { req: { projectId: string; archived: boolean }; res: ProjectRow };
  'source:status': { req: void; res: readonly SourceStatus[] };
  'competitor:search': {
    req: {
      projectId?: string | undefined;
      query: string;
      platform?: SourceKind | undefined;
      region?: string | undefined;
      language?: string | undefined;
      limit?: number | undefined;
      adStatus?: 'ORGANIC' | 'PAID' | 'ALL' | undefined;
      publishedWithinDays?: number | null | undefined;
    };
    res: { ok: boolean; authState: AuthState; detail: string; inserted: number; refs: readonly ReferenceRow[] };
  };
  'competitor:importUrl': {
    req: {
      projectId: string;
      url: string;
      /** 调用方已从公开页面核实的字段。只覆盖传入的键，不覆盖为 null。 */
      verified?: {
        title?: string | null;
        creator?: string | null;
        publishedAt?: string | null;
        durationMs?: number | null;
        views?: number | null;
        likes?: number | null;
        comments?: number | null;
        shares?: number | null;
        adStatus?: string;
        collectionMethod?: string;
      };
    };
    res: { ok: boolean; detail: string; ref: ReferenceRow | null };
  };
  'competitor:listRefs': { req: { projectId: string }; res: readonly ReferenceRow[] };
  'competitor:registerLocal': { req: { projectId: string; assetId: string }; res: ReferenceRow };
  'analysis:run': {
    req: {
      refId: string;
      localAbsPath?: string;
      /**
       * 镜头窗口上限。场景切分点多于上限时 analyzer 会合并相邻窗口。
       * LOOP24 新增（可选，默认 10，保持旧行为）：61s/15 切点的参考片如果
       * 压到 10 个窗口，会丢掉原片结构，无法做逐镜复刻。
       */
      maxShots?: number;
    };
    res: { ok: boolean; detail: string; analysis: AnalysisRow | null };
  };
  'analysis:get': { req: { refId: string }; res: AnalysisRow | null };
  'strategy:generate': {
    req: {
      projectId: string;
      refAnalysisId?: string | undefined;
      objective?: string | undefined;
      /** 以下三项 main.ts 的 generateStrategy 已经在用，补齐契约避免类型与实现漂移。 */
      creatorType?: string | undefined;
      durationSec?: number | undefined;
      aspect?: string | undefined;
    };
    res: { ok: boolean; detail: string; strategy: StrategyRow | null };
  };
  'strategy:latest': { req: { projectId: string }; res: StrategyRow | null };
  'timeline:save': { req: { projectId: string; doc: Omit<TimelineDoc, 'timelineId' | 'versionNo' | 'createdAt'> }; res: TimelineDoc };
  'timeline:latest': { req: { projectId: string; assetId?: string }; res: TimelineDoc | null };
  'timeline:render': { req: RenderRequest; res: RenderResult };
  'qa:run': {
    req: {
      projectId: string;
      absPath: string;
      preset: string;
      /** 本版渲染实际使用的字幕与样式，用于字幕安全区检查。 */
      cues?: readonly { index: number; startMs: number; endMs: number; text: string }[] | undefined;
      style?: Readonly<Record<string, unknown>> | null | undefined;
      /** 商品参考图，用于真实商品一致性比对；不给就如实跳过。 */
      referenceImagePath?: string | null | undefined;
    };
    res: QaReport;
  };
  'qa:latest': { req: { projectId: string }; res: QaReport | null };
  /** LOOP27 工作台：只读业务聚合（当前任务/员工工作/待审/最近成果），不暴露技术状态。 */
  'dashboard:workspace': {
    req: { projectId?: string };
    res: {
      projectCount: number;
      activeTasks: { taskId: string; label: string; state: string; updatedAt: string }[];
      pendingReview: { assetId: string; label: string; createdAt: string }[];
      recentResults: { exportId: string; label: string; channel: string; createdAt: string }[];
      nextAction: string;
    };
  };
  /** LOOP27.1 AI 员工状态：从真实任务/质检数据推导岗位状态，不新建第二任务系统。 */
  'dashboard:employees': {
    req: void;
    res: readonly {
      employeeId: string | null; // 无 employee Authority 时为 null，禁止虚构
      roleId: string;
      displayName: string;
      responsibility: string;
      status: 'IDLE' | 'RUNNING' | 'WAITING_APPROVAL' | 'DONE' | 'ERROR' | 'NOT_CONNECTED';
      isRealInstance: boolean; // 恒为 false：这是岗位视图，不是真实员工实例
      taskId: string | null;
      projectId: string | null;
      lastActivityAt: string | null;
      lastOutput: string | null;
      failureReason: string | null;
    }[];
  };
  'provider:matrix': { req: void; res: readonly Record<string, unknown>[] };
  /** Moyu 凭证/可达性/模型/单价审计。无凭证时也返回真实 HTTP 语义。 */
  'moyu:audit': { req: void; res: Record<string, unknown> };
  /** 把 Works 里的参考片段与商品图组装成 Seedance 请求体，并给出闸门结论。 */
  /** PI-GATE-02：prepare 必须携带真实 SKU/审核输入；缺失 SKU 时只允许产品级公共知识。 */
  'moyu:prepare': {
    req: {
      projectId: string;
      durationSec?: number;
      tenantId?: string | null;
      skuId?: string | null;
      variantId?: string | null;
      shot?: {
        benchmarkId: string;
        benchmarkTimestamp: string;
        evidenceGrade: 'E0' | 'E1' | 'E2' | 'E3' | 'E4';
        action: string;
        productBehaviour: string;
        scene: string;
        intent: string;
        preservedElements: readonly string[];
      } | null;
      originalPrompt?: string;
      keywords?: readonly string[];
      requiredFactKeys?: readonly string[];
    };
    res: Record<string, unknown>;
  };
  /** 过闸门后真实提交；被拦时 submitted=false 并记录原因。 */
  'moyu:submit': {
    req: {
      projectId: string;
      body: Record<string, unknown> | null;
      requestValid: boolean;
      contractId?: string | null;
      tenantId?: string | null;
      skuId?: string | null;
    };
    res: Record<string, unknown>;
  };
  'moyu:poll': { req: { taskId: string }; res: Record<string, unknown> };
  'moyu:download': { req: { url: string; projectId: string }; res: Record<string, unknown> };
  'moyu:requests': { req: { projectId: string }; res: readonly Record<string, unknown>[] };
  /** 资产规格回填：修复历史上因异步探测漏写 width/height/duration 的行。 */
  'asset:reprobe': { req: { projectId: string }; res: Record<string, unknown> };
  /** LOOP25：价目与成本估算（双级证据：价目表 + 账户真实账单样本）。 */
  'moyu:price': { req: { modelId?: string }; res: Record<string, unknown> };
  /** LOOP25：提交单镜 AI 视频生成（文生视频 / 参考图生视频）。 */
  'moyu:shot:submit': {
    req: {
      projectId: string;
      shotId: string;
      modelId: string;
      prompt: string;
      ratio?: '9:16' | '16:9' | '1:1' | 'adaptive';
      resolution?: '480p' | '720p' | '1080p';
      durationSec?: number;
      generateAudio?: boolean;
      seed?: number;
      /** 首帧参考图：用商品资产 id，主进程自己编码，渲染层不碰二进制 */
      imageAssetId?: string | null;
      /** PI-GATE-02：必须携带 prepare 生成的审核回执，否则拒绝提交。 */
      contractId?: string | null;
      tenantId?: string | null;
      skuId?: string | null;
    };
    res: Record<string, unknown>;
  };
  /** LOOP25：轮询并落盘一个已提交的生成请求。 */
  'moyu:shot:poll': { req: { requestId: string }; res: Record<string, unknown> };
  /**
   * 结算端点不可读时（令牌额度用尽但 provider 任务已成功）把产物收回资产库。
   * 只接受本进程提交过的 requestId，产物仍归 LION 自己的 provider task。
   */
  'moyu:shot:attach': {
    req: { requestId: string; resultUrl: string; completionTokens?: number };
    res: Record<string, unknown>;
  };
  'model:call': { req: ModelCallRequest; res: ModelCallResult };
  'worker:health': { req: void; res: WorkerHealth };
  'worker:restart': { req: void; res: WorkerHealth };
  'system:openPath': { req: { target: string }; res: { ok: boolean } };
  'system:pickFile': { req: { filters?: readonly { name: string; extensions: string[] }[] }; res: { path: string | null } };
  'system:pickFiles': { req: { filters: readonly { name: string; extensions: string[] }[] }; res: { paths: readonly string[] } };
  'selftest:run': { req: void; res: SelfTestReport };
  // ─── LOOP22 Creative Studio ───
  'creative:piPreflight': {req:{projectId:string};res:{installed:boolean;licensed:number;expected:number;videos:number;frames:number;checkedAt:string}};
  'creative:desktopApps': { req: void; res: CreativeDesktopMatrix };  'creative:productDna': { req: { projectId: string }; res: CreativeProductDna | null };
  'creative:saveProductDnaExt': { req: CreativeProductDnaExtInput; res: CreativeProductDna | null };
  'creative:brandDna': { req: { projectId: string }; res: CreativeBrandDna | null };
  'creative:saveBrandDna': { req: CreativeBrandDnaInput; res: CreativeBrandDna };
  'creative:preflight': {
    req: { projectId: string; workflowType: 'IMAGE' | 'VIDEO'; refAnalysisId?: string | null };
    res: CreativePreflight;
  };
  'creative:brief': {
    req: { projectId: string; workflowType: 'IMAGE' | 'VIDEO'; refAnalysisId?: string | null; objective?: string };
    res: CreativeBrief;
  };
  'creative:createTask': {
    req: {
      projectId: string;
      workflowType: 'IMAGE' | 'VIDEO';
      refAnalysisId?: string | null;
      objective?: string;
      templateId?: string | null;
    };
    res: CreativeCreateTaskResult;
  };
  // LOOP-IMPERFECTION-02：确定性任务执行编排（非 Agent Authority）
  'task:execute': {
    req: {
      taskId?: string;
      projectId: string;
      workflowType: 'IMAGE' | 'VIDEO';
      objective?: string;
      mediaPath?: string | null;
      productTruth?: string | null;
    };
    res: {
      taskId: string;
      state: 'PLANNED' | 'RUNNING' | 'SUCCEEDED' | 'FAILED' | 'BLOCKED';
      authority: 'HERMES' | 'DETERMINISTIC_WORKER';
      steps: readonly {
        name: string; capability: string; ok: boolean;
        durationMs: number; error: string | null; summary: string;
      }[];
      reason: string;
      startedAt: string;
      finishedAt: string;
    };
  };
  // LOOP-IMPERFECTION-03：本地委托 Agent 闭环。永远不是 Hermes Authority。
  'agent:run': {
    req: {
      goal: string;
      projectId: string;
      mediaPath?: string | null;
      productTruth?: string | null;
      workflowType?: 'IMAGE' | 'VIDEO' | 'GENERAL';
    };
    res: {
      runId: string;
      goal: string;
      projectId: string;
      state: 'RUNNING' | 'SUCCEEDED' | 'FAILED' | 'BLOCKED' | 'NEEDS_HUMAN_REVIEW';
      authority: 'DELEGATED_LOCAL_AGENT';
      hermesDelegation: 'NOT_DELEGATED' | 'DELEGATED_BY_HERMES';
      secondAuthorityCreated: false;
      steps: readonly {
        index: number;
        phase: 'plan' | 'observe' | 'plan-content' | 'reflect' | 'review' | 'repair';
        tool: 'vlm' | 'llm' | 'ocr' | 'asr';
        thought: string;
        summary: string;
        ok: boolean;
        durationMs: number;
        error: string | null;
      }[];
      finalAnswer: string;
      reason: string;
      humanReviewRequired: true;
      startedAt: string;
      finishedAt: string;
    };
  };
  // CODEX_LOOP_01：Hermes 正式调度 Adapter（唯一 Authority 的客户端）
  'commercial:recordQuote': {req:{projectId:string; model:string; duration:number; resolution:string; aspectRatio:string; maxCny:string; source:string};res:{saved:boolean;expiresAt:string|null}};
  'commercial:budget': { req: { projectId: string }; res: CommercialBudgetView };
  'commercial:authorize': {
    req: { projectId: string; amountCny: string; cloudProductPhotosAuthorized: boolean; originalWithoutExactReferenceAuthorized: boolean };
    res: CommercialBudgetView;
  };
  'commercial:importExternalAuthorization': { req: { projectId: string }; res: CommercialBudgetView };
  'commercial:submitNativeVideo': { req: {
    projectId:string; shotId:string; contractId:string; skuId:string; imageAssetId:string;
    modelId:string; prompt:string; durationSec:number; resolution:'480P'|'720P'|'1080P'; aspectRatio:'9:16'|'16:9'|'1:1';
  }; res: Record<string, unknown> };
  'commercial:pollNativeVideo': { req: { projectId:string; requestId:string }; res: Record<string, unknown> };
  'commercial:hermesProduce': { req: { projectId:string; objective:string; referenceId?:string }; res: Record<string, unknown> };
  'commercial:localOriginalDraft': { req: { projectId:string; objective:string }; res: Record<string, unknown> };
  'timeline:renderLocalEdit': {
    req: { projectId: string; manifestPath: string; selectedMedia: readonly string[] };
    res: { assetId: string; exportId: string; timelineId: string; workerRequestId: string; requestId: string;
      sha256: string; durationMs: number; reviewRequired: true };
  };
  'timeline:renderSelection': {
    req: {projectId:string; skuId:string; clips: {assetId:string; inMs:number; durationMs:number; text:string}[];
      voiceId?: string; musicId?: string; burn: boolean; overhead?:boolean; liveIndices?:number[]; speechCues?:{startMs:number;endMs:number;text:string}[]};
    res: IpcMap['timeline:renderLocalEdit']['res'] & { folder:string };
  };
  'works:studyControl': {req:{projectId:string;command:'pause'|'continue'|'stop'|'query'};res:{state:string;completed:number}};
  'works:illustrate': {req:{projectId:string;skuId:string;refId:string;sourceId:string;startMs:number;backMs:number;endMs:number;roomTone?:[number,number][]};res:{clips:{assetId:string;durationMs:number;inMs:number;text:string}[];folder:string;task:string}};
  'works:story': { req: import('./story.ts').StoryRequest;res:import('./story.ts').Story };
  'works:editorPackage': {req:{projectId:string;assetId:string;launch:boolean};res:{folder:string;editor:string;subtitle:boolean;opened:boolean;clips:number}};
  'works:exportStoryboard': {
    req:{projectId:string;skuId:string;refId:string;shots:{image:string;video:string;referenceId:string}[]};
    res:{folder:string};
  };
  'commercial:checkProvider': { req: { projectId: string }; res: CommercialProviderView };
  'commercial:productReview': { req: { projectId: string }; res: CommercialProductReview | null };
  'commercial:inspectProduct': { req: { projectId: string; skuId?: string }; res: CommercialProductReview };
  'commercial:productDetails': { req: { projectId:string }; res: ProductDetailReview | null };
  'commercial:inspectProductDetails': { req: { projectId:string; regions:readonly ProductRegionSelection[] }; res: ProductDetailReview };
  'commercial:confirmProductDetails': { req: { projectId:string; reviewId:string; foldCount:number; ends:string }; res: ProductDetailReview };
  'commercial:readReference': { req:{projectId:string}; res:CommercialReferenceReview|null };
  'commercial:reviewReference': { req:{projectId:string}; res:CommercialReferenceReview };
  'hermes:submit': {
    req: {
      taskId?: string;
      projectId: string;
      requestBody: string;
      workflowType?: 'IMAGE' | 'VIDEO';
      preproduction?: { productImageIds: readonly string[]; referenceUrl?: string };
      planningMode?: 'LOCAL_PREVIEW';
      publicResearch?: true;
      referenceId?: string;
      skuId?: string;
      assetIds?: readonly string[];
      voiceoverAssetId?: string;
      transport?: 'CLI_ONESHOT' | 'HTTP_GATEWAY';
    };
    res: {
      taskId: string;
      projectId: string;
      fingerprint: string;
      state: 'SUBMITTED' | 'RUNNING' | 'SUCCEEDED' | 'FAILED' | 'BLOCKED' | 'DUPLICATE';
      transport: 'CLI_ONESHOT' | 'HTTP_GATEWAY';
      sessionId: string | null;
      exitCode: number | null;
      tokens: unknown | null;
      resultText: string | null;
      error: string | null;
      submittedAt: string;
      updatedAt: string;
      attempts: number;
      humanReviewRequired: true;
      modelRoute?: { mode: 'MOYU_CLOUD' | 'LOCAL_PREVIEW' | 'ASTRA_REVIEW'; modelId: string | null };
      videoInputs?: HermesVideoInputs;
      preproduction?: PreproductionEvidence;
      research?: readonly HermesResearchStep[];
    };
  };
  'hermes:query': {
    req: { projectId: string; taskId?: string };
    res: {
      taskId: string;
      projectId: string;
      fingerprint: string;
      state: 'SUBMITTED' | 'RUNNING' | 'SUCCEEDED' | 'FAILED' | 'BLOCKED' | 'DUPLICATE';
      transport: 'CLI_ONESHOT' | 'HTTP_GATEWAY';
      sessionId: string | null;
      exitCode: number | null;
      tokens: unknown | null;
      resultText: string | null;
      error: string | null;
      submittedAt: string;
      updatedAt: string;
      attempts: number;
      humanReviewRequired: true;
      modelRoute?: { mode: 'MOYU_CLOUD' | 'LOCAL_PREVIEW' | 'ASTRA_REVIEW'; modelId: string | null };
      videoInputs?: HermesVideoInputs;
      preproduction?: PreproductionEvidence;
    } | null;
  };
  'hermes:recover': {
    req: { taskId: string; projectId: string; requestBody?: string };
    res: {
      taskId: string;
      projectId: string;
      fingerprint: string;
      state: 'SUBMITTED' | 'RUNNING' | 'SUCCEEDED' | 'FAILED' | 'BLOCKED' | 'DUPLICATE';
      transport: 'CLI_ONESHOT' | 'HTTP_GATEWAY';
      sessionId: string | null;
      exitCode: number | null;
      tokens: unknown | null;
      resultText: string | null;
      error: string | null;
      submittedAt: string;
      updatedAt: string;
      attempts: number;
      humanReviewRequired: true;
      videoInputs?: HermesVideoInputs;
      preproduction?: PreproductionEvidence;
    };
  };
  'hermes:renderVideo': {
    req: { projectId: string; taskId: string };
    res: {
      timelineId: string;
      assetId: string;
      exportId: string;
      qaId: string;
      digest: string;
      durationMs: number;
      reviewRequired: true;
      commercialStatus?: 'NEEDS_REVIEW';
    };
  };
  'creative:listTasks': { req: { projectId: string }; res: readonly CreativeProductionTask[] };
  'creative:getTask': {
    req: { taskId: string };
    res: { task: CreativeProductionTask; shots: readonly CreativeProductionShot[] } | null;
  };
  'creative:recordShot': {
    req: {
      shotId: string;
      state: 'GENERATED' | 'FAILED' | 'APPROVED' | 'REJECTED' | 'BLOCKED';
      providerTaskId?: string | null;
      outputAssetId?: string | null;
      qaId?: string | null;
      error?: string | null;
      /** LOOP25：钉住真实下发的提示词与 provider/model，供反向追溯。 */
      prompt?: string | null;
      providerId?: string | null;
      modelId?: string | null;
      purpose?: string | null;
    };
    res: CreativeProductionShot;
  };
  'creative:updateTask': {
    req: {
      taskId: string;
      state?: string;
      finalStatus?: string;
      generationCost?: number | null;
      processingCost?: number | null;
      humanTimeMin?: number | null;
      acceptedAssetId?: string | null;
      acceptedExportId?: string | null;
      rejectedNote?: string | null;
      customerFeedback?: string | null;
      marketingOutcome?: string | null;
    };
    res: CreativeProductionTask;
  };
  'creative:ledger': { req: { projectId: string }; res: CreativeLedger };
  'creative:templates': { req: void; res: readonly CreativeEditTemplate[] };
  'creative:exportOtio': {
    req: { projectId: string; timelineId?: string | null; writeToDisk?: boolean };
    res: CreativeOtioResult;
  };
  'creative:probeMedia': { req: { absPath: string }; res: CreativeMediaFacts };
  'creative:benchmarkEncoders': {
    req: { inputAbs: string; variants?: readonly { label: string; encoder: string; quality: number }[] };
    res: CreativeBenchmark;
  };
  'creative:verifyOutput': {
    req: { absPath: string; expectWidth?: number; expectHeight?: number; expectVideo?: boolean; expectAudio?: boolean };
    res: {
      ok: boolean;
      bytes: number | null;
      digest: string | null;
      problems: readonly string[];
      facts: CreativeMediaFacts | null;
    };
  };
  // ─── 契约补齐：以下 7 个通道此前只存在于 preload 白名单与手写 ipcMain.handle，
  // 从未进入 IpcMap / CHANNELS，等于绕过了"单一真源"，渲染层调用没有任何类型约束。
  // 签名抄自 main.ts 的实现（不是猜的）。
  'works:dir': { req: void; res: string };
  'asset:abs': { req: { assetId: string }; res: { absPath: string; asset: AssetRow } };
  'competitor:attachAsset': { req: { refId: string; assetId: string }; res: { ok: boolean } };
  'voice:generate': {
    req: { projectId: string; text: string; lang?: string; alignSentences?:boolean };
    res: { ok: boolean; detail: string; asset: AssetRow | null; speechCues?:{startMs:number;endMs:number;text:string}[] };
  };
  'provider:dryRun': {
    req: { providerId: string; units: number };
    res: {
      providerId: string;
      modelId: string;
      requestUnits: number;
      estimatedCost: number | null;
      currency: string | null;
      priceVerified: boolean;
      budgetApproved: boolean;
      canExecute: boolean;
      blockers: readonly string[];
      summary: string;
    };
  };
  'system:logs': { req: { file?: string; lines?: number }; res: readonly string[] };
  'export:register': {
    req: { projectId: string; absPath: string; channel: string; qaId: string | null };
    res: {
      ok: boolean;
      exportId: string;
      assetId: string;
      digest: string;
      absPath: string;
      durationMs: number;
      width: number;
      height: number;
    };
  };
  // ─── LOOP23 凭证状态与 LLM 接线（只读投影，返回值不含任何凭证值）───
  'security:credentials': { req: void; res: CredentialReportView };
  'security:probe': { req: void; res: CredentialProbeView };
  // LOOP05 客户 API 配置中心：三个 Provider 独立保存 / 测试 / 删除 / 启停
  'clientApi:list': { req: void; res: readonly ClientApiProviderView[] };
  'clientApi:brainStatus': { req: void; res: {catalog:number|null;pricing:number|null;model:string|null;visible:boolean;rates:{input:number;output:number}|null;status:string} };
  'clientApi:save': {
    req: { provider: ClientProviderId; fields: Record<string, string> };
    res: ClientApiProviderView;
  };
  'clientApi:test': { req: { provider: ClientProviderId }; res: ClientApiTestResult };
  'clientApi:delete': { req: { provider: ClientProviderId }; res: ClientApiProviderView };
  'clientApi:setEnabled': {
    req: { provider: ClientProviderId; enabled: boolean };
    res: ClientApiProviderView;
  };
  'credits:status': { req: void; res: CreditStatusView };
  'connector:list': { req: void; res: readonly ConnectorView[] };
  'frameFeedback:record': {
    req: FrameFeedbackRecordReq;
    res: { ok: boolean; decisionId: string; error: string | null };
  };
  'frameFeedback:list': {
    req: { tenantId: string; projectId: string; videoId?: string | undefined };
    res: readonly Record<string, unknown>[];
  };
  'contentFactory:shotClassify': { req: ShotClassifyRequest; res: ShotClassifyResult };
  'llm:matrix': { req: void; res: readonly LlmProviderView[] };
  'llm:dryRun': { req: { providerId: string; units: number }; res: LlmDryRunView };
  'llm:generate': {
    req: { prompt: string; system?: string | undefined; model?: string | undefined; temperature?: number | undefined; maxTokens?: number | undefined; jsonMode?: boolean | undefined };
    res: LlmGenerateView;
  };
  'image:generate': {
    req: { prompt: string; savePath: string; size?: string | undefined; model?: string | undefined };
    res: ImageGenerateView;
  };
  // ─── LOOP26.1 LION 原生图片生成（ComfyUI 工作流执行器）───
  'comfyui:health': {
    req: void;
    res: {
      ok: boolean;
      version: string | null;
      models: readonly string[];
      gpu: string | null;
      vramTotalMiB: number | null;
      error: string | null;
    };
  };
  'comfyui:generate': {
    req: {
      projectId: string;
      prompt: string;
      negativePrompt?: string | undefined;
      ratio?: '9:16' | '16:9' | '1:1' | undefined;
      seed?: number | undefined;
      workflowVersion?: string | undefined;
      creativeDirection?: string | undefined;
      forceNew?: boolean | undefined;
    };
    res: {
      ok: boolean;
      requestId: string;
      assetId: string | null;
      absPath: string | null;
      sha256: string | null;
      width: number | null;
      height: number | null;
      durationMs: number | null;
      promptId: string | null;
      state: string;
      error: string | null;
      costCny: number;
      reused: boolean;
    };
  };
  'comfyui:list': {
    req: { projectId: string };
    res: readonly {
      requestId: string;
      assetId: string | null;
      prompt: string;
      state: string;
      createdAt: string;
      costCny: number;
      error: string | null;
    }[];
  };
  // ─── LOOP26.2 商品主体保真合成（真实商品不重绘，零 API 费用）───
  'comfyui:fidelity': {
    req: { projectId: string; scene: string; forceNew?: boolean; skuId: string; assetId: string; preview?: boolean; confirmedCut?:string };
    res: {
      ok: boolean;
      requestId: string;
      assetId: string | null;
      absPath: string | null;
      sha256: string | null;
      scene: string;
      state: string;
      error: string | null;
      costCny: number;
      reused: boolean;
      cutProof?: string; maskPreview?:string; sourcePreview?:string;
      qaGate?: FidelityQaGateView32 | undefined;
    };
  };
  // ─── LOOP28 真实业务闭环（Assistant / 审核 / 岗位能力）───
  'assistant:chat': { req: AssistantChatRequest; res: AssistantChatResponse };
  'assistant:history': {
    req: { conversationId?: string };
    res: readonly AssistantMessage[];
  };
  'assistant:tools': { req: void; res: readonly AssistantToolDescriptor[] };
  'review:list': {
    req: { projectId?: string; status?: string; deliveryOnly?: boolean };
    res: ReviewQueue;
  };
  'review:inspectCut': {
    req: { projectId:string; assetId:string; reviewVersion:string };
    res: { taskId:string; summary:string; estimatedUsd:number };
  };
  'review:detail': { req: { reviewId: string }; res: ReviewItem | null };
  'review:decide': {
    req: ReviewDecision;
    res: { ok: boolean; decisionId: string; error?: string };
  };
  'employee:capabilities': { req: void; res: readonly EmployeeCapability[] };
  // ─── LOOP30 Reality Learning Loop ───
  'reality:capture': { req: CaptureExpressionRequest; res: CaptureExpressionResult };
  'reality:confirm': { req: ConfirmKnowledgeRequest; res: ConfirmKnowledgeResult };
  'reality:knowledge': { req: KnowledgeQuery; res: readonly RealityKnowledge[] };
  'reality:delta': {
    req: {
      projectId: string;
      realAssetId: string | null;
      generatedAssetId: string | null;
      lineageVerified: boolean;
      meanAbsDiff?: number | null;
      region?: string | null;
      note?: string;
    };
    res: RealityDeltaFinding | null;
  };
  'reality:product-profile': {
    req: { projectId: string; skuId: string };
    res: {
      skuId: string;
      name: string;
      verified: boolean;
      attributes: Readonly<Record<string, unknown>>;
      forbiddenClaims: string | null;
      evidenceAssets: readonly AssetRow[];
      confirmedRules: readonly VerifiedRule[];
    } | null;
  };

  // LOOP32 身份与工作区
  'auth:session': { req: void; res: AuthSessionView | null };
  'auth:login': { req: LoginRequest; res: AuthSessionView | null };
  'auth:logout': { req: void; res: { readonly ok: true } };
  'auth:members': { req: void; res: readonly MemberView32[] };
  'auth:createMember': { req: CreateMemberRequest; res: MemberView32 };

  // LOOP32 客户、品牌、商品与实物
  'customer:list': { req: void; res: readonly CustomerView32[] };
  'customer:create': { req: { name: string; market: string | null }; res: CustomerView32 };
  'customer:grant': {
    req: { customerId: string; userId: string; permission: 'READ' | 'WRITE' };
    res: CustomerGrantView32;
  };
  'customer:revoke': { req: { customerId: string; userId: string }; res: { readonly ok: true } };
  'customer:grants': { req: { customerId: string }; res: readonly CustomerGrantView32[] };
  'brand:list': { req: { customerId?: string }; res: readonly BrandView32[] };
  'brand:create': { req: { customerId: string; brandName: string; notes: string | null }; res: BrandView32 };
  'specimen:list': { req: { skuId: string }; res: readonly SpecimenView32[] };
  'specimen:create': { req: { skuId: string; label: string; notes: string | null }; res: SpecimenView32 };

  // LOOP32 多模态 Founder Inbox 与结果回流
  'founder:media': { req: FounderMediaInput32; res: FounderMediaView32 };
  'founder:mediaList': { req: { projectId: string }; res: readonly FounderMediaView32[] };
  'founder:region': { req: FounderRegionInput32; res: { readonly regionId: string; readonly createdAt: string } };
  'outcome:create': { req: OutcomeInput32; res: OutcomeView32 };
  'outcome:list': { req: { projectId?: string }; res: readonly OutcomeView32[] };
  'outcome:listWorks': { req: { projectId: string }; res: readonly OutcomeWork32[] };
  'outcome:update': { req: { outcomeId: string; value: number | null; note: string | null; measuredAt: string }; res: OutcomeView32 };

  // LOOP32 经验复用与 Reality Delta 产品运行
  'learning:bundle': { req: { projectId: string; skuId: string }; res: LearningBundleView32 };
  'delta:run': { req: DeltaRunRequest32; res: DeltaRunResult32 };

  // LOOP33 · IMPERFECTION BUSINESS OS（单一 Authority 内的增量能力）
  'business:overview': { req: { projectId?: string | null | undefined }; res: BusinessOverview33 };
  'role:runWorkflow': {
    req: {
      objective: string;
      projectId?: string | null | undefined;
      customerId?: string | null | undefined;
      skuId?: string | null | undefined;
    };
    res: WorkflowResult33;
  };
  'role:listTasks': { req: { projectId?: string | null | undefined }; res: readonly Readonly<Record<string, unknown>>[] };
  'qa:runGate': { req: QaGateRequest33; res: QaGateView33 };
  'qa:listGates': { req: { projectId?: string | null | undefined }; res: readonly Readonly<Record<string, unknown>>[] };
  'outcome:runInsights': { req: { customerId?: string | null | undefined }; res: OutcomeInsight33 };
  'chat:recordMessage': {
    req: {
      sessionId: string;
      role: 'user' | 'assistant' | 'tool' | 'system';
      content: string;
      projectId?: string | null | undefined;
      meta?: unknown | undefined;
    };
    res: { readonly messageId: string };
  };
  'chat:loadMessages': { req: { sessionId: string; limit?: number | undefined }; res: readonly ConversationMessage33[] };
  'lineage:list': { req: { assetId?: string | null | undefined }; res: readonly Readonly<Record<string, unknown>>[] };
  'project:bindings': { req: Record<string, never>; res: readonly Readonly<Record<string, unknown>>[] };
  'founder:runAnalysis': { req: { mediaId: string }; res: FounderAnalysis33 };
  // ─── LOOP35：独立伴侣窗口 + 软件知识库 + 多模态引导 ───
  'companion:open': { req: void; res: { ok: boolean } };
  'companion:close': { req: void; res: { ok: boolean } };
  /** 伴侣窗请求主窗口切换到指定页面（主进程转发给主窗口 renderer）。 */
  'companion:navigate': {
    req: { target: string; assetId?: string; reviewId?: string; projectId?: string };
    res: { ok: boolean };
  };
  'companion:focusMain': { req: void; res: { ok: boolean } };
  /** LOOP38：任意页面 → 伴侣窗的人话通知（如"场景图做好了"）。 */
  'companion:notify': {
    req: { kind: 'done' | 'info' | 'warning'; title: string; detail?: string; assetPath?: string; target?: string };
    res: { ok: boolean };
  };
  'companion:state': { req: void; res: { open: boolean; alwaysOnTop: boolean } };
  'companion:screenshot': { req: void; res: CompanionScreenshotResult };
  /** 本地模型能力真实探测（来自 worker capabilities + 模型文件存在性）。 */
  'companion:capabilities': { req: void; res: { stt: boolean; tts: boolean; vln: boolean; adapters: readonly string[]; error: string | null } };
  'companion:speak': { req: { text: string; lang?: 'zh' | 'en' }; res: { ok: boolean; path: string | null; error: string | null } };
  /**
   * STT：渲染进程录制麦克风后传 base64（或已落盘路径）。主进程落临时文件、
   * 转 16k mono wav 后交本地 ASR。绝不把音频发往任何远端。
   */
  'companion:transcribe': {
    req: { audioBase64?: string; audioPath?: string; mimeType?: string; lang?: string };
    res: ModelCallResult;
  };
  'knowledge:query': { req: { query: string; scope?: string }; res: readonly KnowledgeHit[] };
  'knowledge:stats': { req: void; res: KnowledgeStats };
  'companion:ask': { req: { question: string; projectId?: string | null; lang?: 'zh' | 'en' }; res: CompanionAskResult };
  // LOOP-IMPERFECTION-03：真实生产状态（只读本地已生成的报告，不伪造）
  'production:status': {
    req: void;
    res: {
      evidenceRoot: string;
      amazon: {
        generatedAt: string;
        writtenCount: number;
        readyCount: number;
        canDeliverToCustomer: boolean;
        deliveryRoot: string;
        slots: readonly {
          slotId: string; title: string; group: string;
          evidenceRoles: readonly string[];
          contentStatus: string;
          output: string;
          qa: { ok: boolean; bytes: number; sha256: string };
        }[];
        truthNote: string | null;
      } | null;
      video: {
        generatedAt: string; output: string; bytes: number; sha256: string | null;
        durationMs: number; frames: number; width: number; height: number;
        audioNote: string; canDeliverToCustomer: boolean;
      } | null;
    };
  };
  'video:produce': {
    req: { projectId: string };
    res: {
      generatedAt: string; output: string; bytes: number; sha256: string | null;
      durationMs: number; frames: number; width: number; height: number;
      audioNote: string; canDeliverToCustomer: boolean;
    };
  };
  // LOOP-IMPERFECTION-01 · P4：Amazon 交付目录真实生成
  'listing:deliver': {
    req: {
      projectId: string;
      customer: string;
      brand: string;
      product: string;
      assets: readonly {
        assetId: string; slotId: string; group: 'LISTING' | 'APLUS';
        ext: string; digest: string;
      }[];
    };
    res: {
      root: string;
      folders: readonly string[];
      written: readonly { slotId: string; relPath: string; bytes: number }[];
      missing: readonly string[];
      manifestPath: string;
    };
  };
  // LOOP04 PHASE 4：统一模型注册表 + 路由决策 + 真实 GPU 快照（只读）
  'model:registry': {
    req: void;
    res: {
      assetsRoot: string;
      modelCount: number;
      models: readonly {
        modelId: string; name: string; category: string; loadStatus: string;
        license: string; supportedTasks: readonly string[]; sizeBytes: number;
      }[];
      gpu: { gpuName: string; vramTotalGb: number; freeVramGb: number; source: string };
      notices: readonly string[];
    };
  };
}

export type Channel = keyof IpcMap;

export const CHANNELS: readonly Channel[] = [
  'app:info',
  'authority:status',
  'works:listWorkspaces',
  'works:createWorkspace',
  'works:listProjects',
  'works:createProject',
  'project:bindCustomer',
  'works:getProductTruth',
  'works:listProductSkus',
  'product:extractFromUrl',
  'product:downloadImage',
  'works:saveProductTruth',
  'works:listAssets',
  'works:listVideoCandidates',
  'works:importAsset',
  'works:setWorkspaceSources',
  'works:listCorrections',
  'works:interview','app:wakeKey','works:catalogBatch',
  'works:nativeBoard',
  'works:orderStatus',
  'app:agentRadar',
  'works:creationReview',
  'works:rememberTurn',
  'works:renameProject',
  'works:continueProduct',
  'works:setCorrectionActive',
  'works:addCorrection',
  'works:integrity',
  'works:backup',
  'works:stats',
  'works:listCreators',
  'works:saveCreator',
  'works:archiveProject',
  'source:status',
  'competitor:search',
  'competitor:importUrl',
  'competitor:listRefs',
  'competitor:registerLocal',
  'analysis:run',
  'analysis:get',
  'strategy:generate',
  'strategy:latest',
  'timeline:save',
  'timeline:latest',
  'timeline:render',
  'qa:run',
  'qa:latest',
  'dashboard:workspace',
  'dashboard:employees',
  'provider:matrix',
  'moyu:audit',
  'moyu:prepare',
  'moyu:submit',
  'moyu:poll',
  'moyu:download',
  'moyu:requests',
  'asset:reprobe',
  'moyu:price',
  'moyu:shot:submit',
  'moyu:shot:poll',
  'moyu:shot:attach',
  'model:call',
  'worker:health',
  'worker:restart',
  'system:openPath',
  'system:pickFile',
  'system:pickFiles',
  'selftest:run',
  // LOOP22 Creative Studio
  'creative:piPreflight',
  'creative:desktopApps',
  'creative:productDna',
  'creative:saveProductDnaExt',
  'creative:brandDna',
  'creative:saveBrandDna',
  'creative:preflight',
  'creative:brief',
  'creative:createTask',
  'task:execute',
  'agent:run',
  'commercial:recordQuote',
  'commercial:budget',
  'commercial:authorize',
  'commercial:importExternalAuthorization',
  'commercial:submitNativeVideo',
  'commercial:pollNativeVideo',
  'commercial:hermesProduce',
  'commercial:localOriginalDraft',
  'timeline:renderLocalEdit',
  'timeline:renderSelection',
  'works:studyControl',
  'works:illustrate',
  'works:story',
  'works:editorPackage',
  'works:exportStoryboard',
  'commercial:checkProvider',
  'commercial:productReview',
  'commercial:inspectProduct',
  'commercial:productDetails',
  'commercial:inspectProductDetails',
  'commercial:confirmProductDetails',
  'commercial:readReference',
  'commercial:reviewReference',
  'hermes:submit',
  'hermes:query',
  'hermes:recover',
  'hermes:renderVideo',
  'creative:listTasks',
  'creative:getTask',
  'creative:recordShot',
  'creative:updateTask',
  'creative:ledger',
  'creative:templates',
  'creative:exportOtio',
  'creative:probeMedia',
  'creative:benchmarkEncoders',
  'creative:verifyOutput',
  // LOOP23 凭证状态与 LLM 接线（只读，绝不回显凭证值）
  'works:dir',
  'asset:abs',
  'competitor:attachAsset',
  'voice:generate',
  'provider:dryRun',
  'system:logs',
  'export:register',
  'security:credentials',
  'security:probe',
  'clientApi:list',
  'clientApi:brainStatus',
  'clientApi:save',
  'clientApi:test',
  'clientApi:delete',
  'clientApi:setEnabled',
  'credits:status',
  'connector:list',
  'frameFeedback:record',
  'frameFeedback:list',
  'contentFactory:shotClassify',
  'llm:matrix',
  'llm:dryRun',
  'llm:generate',
  'image:generate',
  'comfyui:health',
  'comfyui:generate',
  'comfyui:list',
  'comfyui:fidelity',
  // LOOP28 真实业务闭环
  'assistant:chat',
  'assistant:history',
  'assistant:tools',
  'review:list',
  'review:detail',
  'review:inspectCut',
  'review:decide',
  'employee:capabilities',
  // LOOP30 Reality Learning Loop
  'reality:capture',
  'reality:confirm',
  'reality:knowledge',
  'reality:delta',
  'reality:product-profile',
  // LOOP32
  'auth:session',
  'auth:login',
  'auth:logout',
  'auth:members',
  'auth:createMember',
  'customer:list',
  'customer:create',
  'customer:grant',
  'customer:revoke',
  'customer:grants',
  'brand:list',
  'brand:create',
  'specimen:list',
  'specimen:create',
  'founder:media',
  'founder:mediaList',
  'founder:region',
  'outcome:create',
  'outcome:list',
  'outcome:listWorks',
  'outcome:update',
  'learning:bundle',
  'delta:run',
  // LOOP33
  'business:overview',
  'role:runWorkflow',
  'role:listTasks',
  'qa:runGate',
  'qa:listGates',
  'outcome:runInsights',
  'chat:recordMessage',
  'chat:loadMessages',
  'lineage:list',
  'project:bindings',
  'founder:runAnalysis',
  // LOOP35
  'companion:open',
  'companion:close',
  'companion:navigate',
  'companion:focusMain',
  'companion:notify',
  'companion:state',
  'companion:screenshot',
  'companion:capabilities',
  'companion:speak',
  'companion:transcribe',
  'knowledge:query',
  'knowledge:stats',
  'companion:ask',
  'production:status',
  'video:produce',
  'listing:deliver',
  'model:registry',
];

export interface LionOsBridge {
  invoke<C extends Channel>(channel: C, request: IpcMap[C]['req']): Promise<IpcMap[C]['res']>;
  onWorkerEvent(listener: (payload: unknown) => void): () => void;
}
