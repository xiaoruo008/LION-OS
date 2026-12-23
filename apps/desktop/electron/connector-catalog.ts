/**
 * PHASE2 统一 Connector Catalog（外部能力注册视图）。
 *
 * 设计：不重复造轮子。已有实现的连接（DeepSeek/Moyu/FFmpeg/ComfyUI/OTIO/MCP…）在这里
 * 只做"统一登记 + 状态聚合"，真实调用/密钥/健康探测仍复用各自的权威模块：
 *   - client-api-config.ts  （DeepSeek/Image/Seedance 的保存/启停/删除/测试）
 *   - providers.ts          （图片/视频 Provider 矩阵、dryRun、付费护栏）
 *   - capability-registry.ts（AI 岗位能力健康探测）
 *
 * 本模块零 I/O、零密钥：所有值来自注入的快照。状态绝不臆造——没探测就是 NOT_TESTED。
 */

export type IntegrationType =
  | 'API' | 'SDK' | 'CLI' | 'LOCAL_HTTP' | 'FILE_EXCHANGE' | 'MCP' | 'COMPUTER_USE';
export type AvailabilityStatus = 'AVAILABLE' | 'UNAVAILABLE' | 'NOT_TESTED';
export type HealthStatus = 'HEALTHY' | 'UNHEALTHY' | 'UNKNOWN';
export type DataBoundary = 'LOCAL_ONLY' | 'LEAVES_MACHINE' | 'UNKNOWN';

export interface ConnectorRecord {
  readonly connectorId: string;
  readonly name: string;
  readonly capabilityType: string;
  readonly integrationType: IntegrationType;
  readonly localOrRemote: 'LOCAL' | 'REMOTE';
  readonly version: string;
  readonly licenseCode: string;
  readonly commercialPermission: 'CLEAR' | 'REVIEW_REQUIRED' | 'PROHIBITED' | 'UNVERIFIED';
  readonly authType: 'NONE' | 'API_KEY' | 'OAUTH' | 'HF_TOKEN' | 'UNKNOWN';
  readonly dataBoundary: DataBoundary;
  readonly estimatedCost: string;
  readonly latency: string;
  readonly qualityScore: number | null;
  readonly reliabilityScore: number | null;
  readonly availabilityStatus: AvailabilityStatus;
  readonly healthStatus: HealthStatus;
  readonly lastVerifiedAt: string;
  readonly supportedWorkflows: readonly string[];
  readonly fitForLion: 'HIGH' | 'MEDIUM' | 'LOW';
  readonly note: string;
}

/** 现有实现已接通的连接（可用性 VERIFIED 或 PARTIAL 由快照注入，不在本模块写死）。 */
const IMPLEMENTED: readonly ConnectorRecord[] = [
  {
    connectorId: 'ffmpeg', name: 'FFmpeg 9.1 (LGPL)', capabilityType: 'EDIT/RENDER',
    integrationType: 'CLI', localOrRemote: 'LOCAL', version: '9.1 essentials',
    licenseCode: 'LGPL-2.1-or-later', commercialPermission: 'REVIEW_REQUIRED', authType: 'NONE',
    dataBoundary: 'LOCAL_ONLY', estimatedCost: '0', latency: 'local', qualityScore: null,
    reliabilityScore: null, availabilityStatus: 'NOT_TESTED', healthStatus: 'UNKNOWN', lastVerifiedAt: '',
    supportedWorkflows: ['视频导出', '字幕烧录', '拼接', '抽帧'],
    fitForLion: 'HIGH', note: '已有真实渲染证据；分发必须保持 LGPL 构建，勿启用 GPL 组件。',
  },
  {
    connectorId: 'deepseek', name: 'DeepSeek LLM', capabilityType: 'LLM',
    integrationType: 'API', localOrRemote: 'REMOTE', version: 'deepseek-flash',
    licenseCode: '商业服务', commercialPermission: 'CLEAR', authType: 'API_KEY',
    dataBoundary: 'LEAVES_MACHINE', estimatedCost: '按实际结算', latency: 'network', qualityScore: null,
    reliabilityScore: null, availabilityStatus: 'NOT_TESTED', healthStatus: 'UNKNOWN', lastVerifiedAt: '',
    supportedWorkflows: ['任务理解', '文案'],
    fitForLion: 'HIGH', note: '密钥存 DPAPI；/models 只读探测；付费调用需显式授权。',
  },
  {
    connectorId: 'moyu-seedance', name: 'Moyu Seedance', capabilityType: 'VIDEO',
    integrationType: 'API', localOrRemote: 'REMOTE', version: 'doubao-seedance-2-0-mini',
    licenseCode: '商业服务', commercialPermission: 'REVIEW_REQUIRED', authType: 'API_KEY',
    dataBoundary: 'LEAVES_MACHINE', estimatedCost: '按实际结算×2积分', latency: 'network', qualityScore: null,
    reliabilityScore: null, availabilityStatus: 'NOT_TESTED', healthStatus: 'UNKNOWN', lastVerifiedAt: '',
    supportedWorkflows: ['文生视频', '图生视频'],
    fitForLion: 'HIGH', note: 'moyu:* handler 与积分结算已接；真实生成未验收。',
  },
  {
    connectorId: 'comfyui', name: 'ComfyUI', capabilityType: 'IMAGE/VIDEO',
    integrationType: 'LOCAL_HTTP', localOrRemote: 'LOCAL', version: '0.46.0',
    licenseCode: 'GPL-3.0', commercialPermission: 'REVIEW_REQUIRED', authType: 'NONE',
    dataBoundary: 'LOCAL_ONLY', estimatedCost: '0', latency: 'local', qualityScore: null,
    reliabilityScore: null, availabilityStatus: 'NOT_TESTED', healthStatus: 'UNKNOWN', lastVerifiedAt: '',
    supportedWorkflows: ['商品保真', '图生视频'],
    fitForLion: 'MEDIUM', note: '已有适配器；GPL 分发义务需法务；本轮进程未运行。',
  },
  {
    connectorId: 'opentimelineio', name: 'OpenTimelineIO', capabilityType: 'TIMELINE',
    integrationType: 'SDK', localOrRemote: 'LOCAL', version: '0.18.1',
    licenseCode: 'Apache-2.0', commercialPermission: 'CLEAR', authType: 'NONE',
    dataBoundary: 'LOCAL_ONLY', estimatedCost: '0', latency: 'local', qualityScore: null,
    reliabilityScore: null, availabilityStatus: 'NOT_TESTED', healthStatus: 'UNKNOWN', lastVerifiedAt: '',
    supportedWorkflows: ['时间轴交换', '模板复刻'],
    fitForLion: 'HIGH', note: 'timeline-otio.ts 已有适配器；许可最干净。',
  },
  {
    connectorId: 'mcp', name: 'MCP SDK', capabilityType: 'AGENT_TOOLING',
    integrationType: 'MCP', localOrRemote: 'LOCAL', version: 'TS 2.4.0 / Py 2.3.0',
    licenseCode: 'Apache-2.0(迁移中)', commercialPermission: 'CLEAR', authType: 'UNKNOWN',
    dataBoundary: 'UNKNOWN', estimatedCost: '0', latency: 'local', qualityScore: null,
    reliabilityScore: null, availabilityStatus: 'UNAVAILABLE', healthStatus: 'UNKNOWN', lastVerifiedAt: '',
    supportedWorkflows: ['工具编排'],
    fitForLion: 'HIGH', note: '现场未见 LION 侧真实 MCP client 连接；登记为候选，未接通。',
  },
  {
    connectorId: 'computer-use', name: 'Computer Use', capabilityType: 'GUI_AUTOMATION',
    integrationType: 'COMPUTER_USE', localOrRemote: 'LOCAL', version: '—',
    licenseCode: '—', commercialPermission: 'UNVERIFIED', authType: 'UNKNOWN',
    dataBoundary: 'UNKNOWN', estimatedCost: '0', latency: 'local', qualityScore: null,
    reliabilityScore: null, availabilityStatus: 'UNAVAILABLE', healthStatus: 'UNKNOWN', lastVerifiedAt: '',
    supportedWorkflows: ['API 不可用时的受控 GUI'],
    fitForLion: 'MEDIUM', note: '现场未见 LION 侧实现；登记为候选，未接通。',
  },
];

/** 候选能力（来自 PHASE1 雷达，未安装 → NOT_TESTED；不含已接通的以简化）。 */
const CANDIDATES: readonly ConnectorRecord[] = [
  {
    connectorId: 'pyscenedetect', name: 'PySceneDetect', capabilityType: 'SHOT_DETECTION',
    integrationType: 'CLI', localOrRemote: 'LOCAL', version: '0.7.3',
    licenseCode: 'BSD-3-Clause', commercialPermission: 'CLEAR', authType: 'NONE',
    dataBoundary: 'LOCAL_ONLY', estimatedCost: '0', latency: 'local', qualityScore: null,
    reliabilityScore: null, availabilityStatus: 'NOT_TESTED', healthStatus: 'UNKNOWN', lastVerifiedAt: '2026-11-28',
    supportedWorkflows: ['镜头切分', '逐帧理解'],
    fitForLion: 'HIGH', note: '许可清晰、纯本地、接入成本最低；本轮未安装。',
  },
  {
    connectorId: 'whisperx', name: 'WhisperX', capabilityType: 'ASR/ALIGNMENT',
    integrationType: 'CLI', localOrRemote: 'LOCAL', version: '3.8.6',
    licenseCode: 'BSD-2-Clause(代码)', commercialPermission: 'REVIEW_REQUIRED', authType: 'HF_TOKEN',
    dataBoundary: 'LOCAL_ONLY', estimatedCost: '0', latency: 'local', qualityScore: null,
    reliabilityScore: null, availabilityStatus: 'NOT_TESTED', healthStatus: 'UNKNOWN', lastVerifiedAt: '2026-11-28',
    supportedWorkflows: ['口播时间对齐', '字幕'],
    fitForLion: 'HIGH', note: '非英语对齐器 CC-BY-NC 不可商用；diarization 需用户自带 HF Token。',
  },
  {
    connectorId: 'motion', name: 'Motion', capabilityType: 'UI_ANIMATION',
    integrationType: 'SDK', localOrRemote: 'LOCAL', version: '14.14.0',
    licenseCode: 'MIT', commercialPermission: 'CLEAR', authType: 'NONE',
    dataBoundary: 'LOCAL_ONLY', estimatedCost: '0', latency: 'local', qualityScore: null,
    reliabilityScore: null, availabilityStatus: 'NOT_TESTED', healthStatus: 'UNKNOWN', lastVerifiedAt: '2026-11-28',
    supportedWorkflows: ['页面动效'],
    fitForLion: 'HIGH', note: 'peer 覆盖 React19、零外部依赖；本轮未安装。',
  },
  {
    connectorId: 'rive', name: 'Rive React', capabilityType: 'UI_ANIMATION',
    integrationType: 'SDK', localOrRemote: 'LOCAL', version: '4.41.0',
    licenseCode: 'MIT(运行时)', commercialPermission: 'REVIEW_REQUIRED', authType: 'NONE',
    dataBoundary: 'LOCAL_ONLY', estimatedCost: '编辑器需账号', latency: 'local', qualityScore: null,
    reliabilityScore: null, availabilityStatus: 'NOT_TESTED', healthStatus: 'UNKNOWN', lastVerifiedAt: '2026-11-28',
    supportedWorkflows: ['狮子/伴侣交互动画'],
    fitForLion: 'MEDIUM', note: '免费档导出带 splash，去 splash 需付费。',
  },
];

const ALL: readonly ConnectorRecord[] = [...IMPLEMENTED, ...CANDIDATES];

/** 列出全部连接器。可按能力类型/接入方式/适合度过滤。 */
export function listConnectors(filter?: {
  capabilityType?: string;
  integrationType?: IntegrationType;
  fit?: 'HIGH' | 'MEDIUM' | 'LOW';
}): readonly ConnectorRecord[] {
  return ALL.filter((c) =>
    (!filter?.capabilityType || c.capabilityType.includes(filter.capabilityType)) &&
    (!filter?.integrationType || c.integrationType === filter.integrationType) &&
    (!filter?.fit || c.fitForLion === filter.fit),
  );
}

export function getConnector(id: string): ConnectorRecord | null {
  return ALL.find((c) => c.connectorId === id) ?? null;
}

/**
 * 用真实健康快照合并状态。没有快照的连接器保持 UNKNOWN/NOT_TESTED，绝不臆造为健康。
 * 快照只覆盖 availability/health/lastVerifiedAt，不改许可/成本等静态事实。
 */
export function mergeHealth(
  records: readonly ConnectorRecord[],
  snapshots: Readonly<Record<string, { available: boolean; healthy: boolean; at: string }>>,
): readonly ConnectorRecord[] {
  return records.map((c) => {
    const s = snapshots[c.connectorId];
    if (!s) return c;
    return {
      ...c,
      availabilityStatus: s.available ? 'AVAILABLE' : 'UNAVAILABLE',
      healthStatus: s.healthy ? 'HEALTHY' : 'UNHEALTHY',
      lastVerifiedAt: s.at,
    };
  });
}

/** 只允许 commercialPermission=CLEAR 且非出机的连接器进入"默认启用"候选。 */
export function defaultEligible(records: readonly ConnectorRecord[]): readonly ConnectorRecord[] {
  return records.filter((c) => c.commercialPermission === 'CLEAR' && c.dataBoundary !== 'LEAVES_MACHINE');
}
