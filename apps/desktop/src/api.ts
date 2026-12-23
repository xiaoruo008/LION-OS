/** Renderer 侧唯一能力入口。所有数据都来自主进程真实调用。 */

export interface LionOsBridge {
  invoke(channel: string, request?: unknown): Promise<unknown>;
  onWorkerEvent(listener: (payload: unknown) => void): () => void;
  onSelectedFiles(listener: (paths: string[]) => void): () => void;
  onAppEvent(event: string, listener: (payload: unknown) => void): () => void;
  channels: readonly string[];
}

declare global {
  interface Window {
    lionos?: LionOsBridge;
  }
}

export function bridge(): LionOsBridge {
  const b = window.lionos;
  if (!b) {
    throw new Error('未检测到 LION OS bridge —— renderer 未在 Electron 中运行，或 preload 未加载');
  }
  return b;
}

export async function call<T = unknown>(channel: string, request?: unknown): Promise<T> {
  return (await bridge().invoke(channel, request)) as T;
}

/* ---------------------------------- 类型 --------------------------------- */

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

export interface AppInfo {
  appVersion: string;
  electronVersion: string;
  chromeVersion: string;
  nodeVersion: string;
  platform: string;
  arch: string;
  dataRoot: string;
  dbPath: string;
  repoRoot: string;
  uptimeMs: number;
  devServer: string | null;
}

export interface AuthorityStatus {
  availability: string;
  selectedAuthority: string | null;
  secondAuthorityCreated: boolean;
  agentExecution: string;
  detail: string;
}

export interface WorkspaceRow { workspaceId: string; name: string; createdAt: string }
export interface ProjectRow {
  projectId: string;
  workspaceId: string;
  customerId: string | null;
  name: string;
  objective: string | null;
  status: string;
  createdAt: string;
}
export interface ProductTruthRow {
  skuId: string;
  projectId: string;
  skuCode: string;
  name: string;
  category: string;
  market: string;
  language: string;
  attributes: Record<string, unknown>;
  coreSellingPoints: string[];
  forbiddenClaims: string[];
  dimensionNote: string | null;
  materialNote: string | null;
  provenance: string;
  verified: boolean;
  createdAt: string;
  updatedAt: string;
}
/** PI-GATE-03：SKU 选择器只读视图（与 core IPC 契约一致）。 */
export interface ProductSkuView {
  readonly skuId: string;
  readonly skuCode: string;
  readonly name: string;
  readonly category: string | null;
  readonly verified: boolean;
  readonly imageAssetId: string | null;
}

export interface AssetRow {
  assetId: string;
  projectId: string;
  skuId: string | null;
  kind: string;
  role: string | null;
  digest: string;
  relPath: string;
  bytes: number;
  width: number | null;
  height: number | null;
  durationMs: number | null;
  createdAt: string;
}
export interface ImportedAsset extends AssetRow { absPath: string; sourcePath: string }

export interface CorrectionRow {
  correctionId: string;
  projectId: string;
  targetKind: string;
  targetRef: string | null;
  reason: string | null;
  before: string | null;
  after: string | null;
  createdAt: string;
}

export interface ProductSourceVariant {
  id: string;
  title: string;
  sku: string | null;
  price: string | null;
  currency: string | null;
  available: boolean | null;
  options: Record<string, string>;
}

export interface ProductSourceImage {
  url: string;
  alt: string | null;
  role: string;
}

export interface ProductSourceExtract {
  url: string;
  finalUrl: string | null;
  fetchedAt: string;
  httpStatus: number | null;
  title: string | null;
  vendor: string | null;
  handle: string | null;
  currency: string | null;
  priceMin: string | null;
  priceMax: string | null;
  optionNames: string[];
  variants: ProductSourceVariant[];
  images: ProductSourceImage[];
  description: string | null;
  specs: Record<string, string>;
  rating: { value: number; count: number; source: string } | null;
  jsonLd: unknown;
  pageTextSample: string;
  warnings: string[];
}

export interface DownloadedProductImage extends AssetRow {
  sourceUrl: string;
  downloadedAt: string;
  fileName: string;
  fileSize: number;
  sha256: string;
}

export interface CreatorProfileRow {
  creatorId: string;
  projectId: string;
  mode: 'AI_CREATOR' | 'REAL_CREATOR';
  displayName: string;
  referenceAssetId: string | null;
  consentNote: string | null;
  disclosureRequired: boolean;
  createdAt: string;
}

export interface SourceStatusRow {
  source: string;
  authState: string;
  detail: string;
  supports: string[];
  doesNotSupport: string[];
  search: boolean;
  importByUrl: boolean;
  collectionMethod: string;
  limitation: string;
}

export interface CompetitorRow {
  platform: string;
  videoId: string;
  sourceUrl: string;
  title: string;
  creator: string;
  publishedAt: string | null;
  publishedRelative: string | null;
  collectedAt: string;
  durationSec: number | null;
  views: { value: number | null; raw: string | null };
  likes: { value: number | null; raw: string | null };
  comments: { value: number | null; raw: string | null };
  shares: { value: number | null; raw: string | null };
  engagementRate: number | null;
  adStatus: string;
  metricsAvailable: string[];
  collectionMethod: string;
  confidence: number;
  rankScore: number;
  thumbnailUrl: string | null;
  rawSourceData: Record<string, unknown>;
}

export interface SearchResultRow {
  ok: boolean;
  sourceId: string;
  detail: string;
  collectedAt: string;
  results: CompetitorRow[];
  formulaVersion: string;
}

export interface ReferenceRow {
  refId: string;
  projectId: string;
  platform: string;
  sourceUrl: string;
  title: string | null;
  creator: string | null;
  publishedAt: string | null;
  collectedAt: string;
  durationMs: number | null;
  views: number | null;
  likes: number | null;
  comments: number | null;
  shares: number | null;
  engagementRate: number | null;
  adStatus: string;
  metricsAvailable: string;
  collectionMethod: string;
  confidence: number | null;
  localAssetId: string | null;
}

export interface ShotRow {
  shotId: string;
  idx: number;
  startMs: number;
  endMs: number;
  shotType: string | null;
  visualDesc: string | null;
  cameraMotion: string | null;
  creatorAction: string | null;
  productAction: string | null;
  productVisibility: string | null;
  onScreenText: string | null;
  spokenDialogue: string | null;
  audioNote: string | null;
  hookRole: string | null;
  emotionalTone: string | null;
  transition: string | null;
  frameRef: string | null;
}
export interface AnalysisRow {
  analysisId: string;
  refId: string;
  modelId: string;
  createdAt: string;
  durationMs: number;
  shotCount: number;
  hookText: string | null;
  shots: ShotRow[];
  summary: Record<string, unknown>;
}

export interface StrategyRow {
  strategyId: string;
  projectId: string;
  modelId: string;
  persona: string | null;
  hook: string | null;
  script: string | null;
  shotPlan: Record<string, unknown>[];
  voiceStrategy: string | null;
  subtitleStyle: string | null;
  cta: string | null;
  riskNotes: string | null;
  truthCheck: string | null;
  createdAt: string;
}

export interface TruthCheck {
  passed: boolean;
  forbiddenHits: string[];
  unverifiedNumbers: string[];
  disclosureRequired: string[];
  notes: string[];
}

export interface SubtitleCue { index: number; startMs: number; endMs: number; text: string }
export interface SubtitleStyle {
  fontName: string; fontSize: number; primaryColour: string; outlineColour: string;
  backColour: string; outline: number; shadow: number; marginV: number; alignment: number;
}
export interface TimelineClip {
  clipId: string;
  assetId: string;
  trackKind: 'video' | 'audio' | 'text' | 'image';
  startMs: number;
  durationMs: number;
  inMs: number;
}
export interface TimelineDoc {
  timelineId: string;
  projectId: string;
  versionNo: number;
  width: number;
  height: number;
  fps: number;
  durationMs: number;
  clips: TimelineClip[];
  createdAt: string;
}
export interface RenderResult {
  ok: boolean;
  relPath: string | null;
  absPath: string | null;
  digest: string | null;
  bytes: number | null;
  durationMs: number | null;
  stderrTail: string;
  command: string;
}
export interface QaFinding { severity: 'PASS' | 'WARN' | 'FAIL'; code: string; message: string; detail?: string }
export interface QaReport {
  qaId: string;
  targetAbsPath: string;
  preset: string;
  passed: boolean;
  technical: Record<string, unknown>;
  findings: QaFinding[];
  createdAt: string;
}
export interface ProviderRow {
  providerId: string;
  label: string;
  modelId: string;
  capability: string;
  credentialStatus: string;
  credentialEnv: string;
  healthStatus: string;
  price: { amount: number | null; unit: string | null; currency: string | null; verified: boolean };
  watermarkPolicy: string;
  aiDisclosureRequired: boolean;
  resolutions: string[];
  durations: string[];
  productConsistency: string;
  referenceImageSupport: boolean;
  notes: string;
  commercialTerms: string;
}
export interface DryRunRow {
  providerId: string;
  modelId: string;
  requestUnits: number;
  estimatedCost: number | null;
  currency: string | null;
  priceVerified: boolean;
  budgetApproved: boolean;
  canExecute: boolean;
  blockers: string[];
  summary: string;
}
export interface WorkerHealthRow {
  alive: boolean;
  pid: number | null;
  restarts: number;
  lastError: string | null;
  protocolVersion: string | null;
}
export interface ModelCallRow {
  ok: boolean;
  capability: string;
  model: string | null;
  device: string | null;
  output: unknown;
  durationMs: number;
  error: string | null;
}

/* --------------------------------- 工具 ---------------------------------- */

export function fmtBytes(n: number | null | undefined): string {
  if (n === null || n === undefined) return '—';
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 ** 3) return `${(n / 1024 / 1024).toFixed(1)} MB`;
  return `${(n / 1024 ** 3).toFixed(2)} GB`;
}

export function fmtMs(ms: number | null | undefined): string {
  if (ms === null || ms === undefined) return '—';
  const total = Math.round(ms / 1000);
  const m = Math.floor(total / 60);
  const s = total % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}

export function fmtNum(n: number | null | undefined): string {
  if (n === null || n === undefined) return 'UNAVAILABLE';
  return n.toLocaleString('en-US');
}

export function shortSha(s: string | null | undefined): string {
  return s ? `${s.slice(0, 10)}…` : '—';
}

export const UNAVAILABLE = 'UNAVAILABLE';
