/**
 * LOOP-IMPERFECTION-01 · P3
 * 商品资料完整性判断与动态补拍引导。
 *
 * 设计原则（瑕疵理论）：
 * - 未知不能自动变成事实；只有真实上传的资产或客户确认的档案字段才算证据。
 * - 不同目标内容需要不同证据，不要求所有商品拍齐六面。
 * - 所有规则为纯函数，不依赖 Electron / 网络，便于真实测试。
 */

export type EvidenceRole =
  | 'front' | 'back' | 'left' | 'right' | 'top' | 'bottom'
  | 'detail' | 'video' | 'document' | 'logo' | 'spec' | 'competitor';

export type GoalKey =
  | 'white-main' | 'scene' | 'material' | 'size' | 'internal' | 'back' | 'feature' | 'aplus';

export interface EvidenceSource {
  readonly role: string | null;
  readonly kind: string;
}

export interface TruthFacts {
  readonly category: string;
  readonly dimensionNote: string | null;
  readonly materialNote: string | null;
  readonly verified: boolean;
  readonly attributes: Readonly<Record<string, unknown>>;
}

export interface RetakeInstruction {
  readonly role: EvidenceRole;
  readonly title: string;
  readonly why: string;
  readonly what: string;
  readonly angle: string;
  readonly closeup: boolean;
  readonly usedFor: string;
}

export interface CompletenessResult {
  readonly goal: GoalKey;
  readonly score: number;
  readonly status: 'READY' | 'PARTIAL' | 'BLOCKED';
  readonly satisfied: readonly EvidenceRole[];
  readonly missing: readonly EvidenceRole[];
  readonly retakes: readonly RetakeInstruction[];
  readonly reason: string;
}

/** 资产 role / 文件用途 → 标准证据角色。中文习惯写法与英文别名都覆盖。 */
const ROLE_ALIASES: Readonly<Record<string, EvidenceRole>> = {
  front: 'front', main: 'front', 正面: 'front', 主图: 'front', 主视图: 'front',
  back: 'back', 背面: 'back', 后视图: 'back',
  left: 'left', 左侧: 'left', 左侧面: 'left',
  right: 'right', 右侧: 'right', 右侧面: 'right',
  top: 'top', 顶部: 'top', 俯视: 'top', 顶视图: 'top',
  bottom: 'bottom', 底部: 'bottom', 仰视: 'bottom', 底视图: 'bottom',
  detail: 'detail', 细节: 'detail', 特写: 'detail', 局部: 'detail', closeup: 'detail',
  video: 'video', 视频: 'video', 录屏: 'video',
  document: 'document', 文档: 'document', pdf: 'document', 说明书: 'document',
  logo: 'logo', 标志: 'logo', 品牌标识: 'logo',
  spec: 'spec', 规格: 'spec', 参数: 'spec', 尺寸表: 'spec',
  competitor: 'competitor', 竞品: 'competitor', 参考: 'competitor',
};

export function normalizeRole(value: string | null | undefined): EvidenceRole | null {
  if (!value) return null;
  const key = value.trim().toLowerCase();
  if (ROLE_ALIASES[key]) return ROLE_ALIASES[key];
  for (const [alias, role] of Object.entries(ROLE_ALIASES)) {
    if (key.includes(alias.toLowerCase())) return role;
  }
  return null;
}

/** 不同目标内容需要哪些证据。required 全必需；anyOf 任一即可；optional 只影响评分。 */
export const GOAL_REQUIREMENTS: Readonly<Record<GoalKey, {
  readonly label: string;
  readonly required: readonly EvidenceRole[];
  readonly anyOf: readonly EvidenceRole[];
  readonly optional: readonly EvidenceRole[];
}>> = {
  'white-main': { label: '白底主图', required: ['front'], anyOf: [], optional: ['detail'] },
  scene: { label: '场景图', required: ['front', 'detail'], anyOf: [], optional: ['video', 'competitor'] },
  material: { label: '材质细节图', required: ['detail'], anyOf: [], optional: ['document'] },
  size: { label: '尺寸对比图', required: ['spec'], anyOf: [], optional: ['front', 'document'] },
  internal: { label: '内部结构图', required: [], anyOf: ['video', 'document'], optional: ['detail'] },
  back: { label: '背面展示图', required: ['back'], anyOf: [], optional: ['front'] },
  feature: { label: '功能说明图', required: ['front', 'detail'], anyOf: [], optional: ['video', 'document'] },
  aplus: { label: 'A+ 内容图', required: ['front', 'detail', 'spec'], anyOf: [], optional: ['back', 'logo', 'competitor'] },
};

const RETAKE_COPY: Readonly<Record<EvidenceRole, Omit<RetakeInstruction, 'role'>>> = {
  front: { title: '补拍正面主视图', why: '没有可靠正面外观，AI 无法确认商品真实形状与颜色，只能猜测。', what: '完整商品正面，占画面 70% 左右，避免遮挡', angle: '与商品正面垂直，镜头与商品中心齐平', closeup: false, usedFor: '白底主图、场景图、A+ 内容图' },
  back: { title: '补拍背面', why: '当前没有背面资料，生成背面展示会把正面细节错误复制到背面。', what: '完整背面，包含接口、标签、结构', angle: '与正面相反方向，同样垂直拍摄', closeup: false, usedFor: '背面展示图、A+ 内容图' },
  left: { title: '补拍左侧面', why: '缺少左侧结构证据，侧面细节图会凭空生成。', what: '商品完整左侧轮廓', angle: '与正面成 90 度', closeup: false, usedFor: '多角度展示' },
  right: { title: '补拍右侧面', why: '缺少右侧结构证据，侧面细节图会凭空生成。', what: '商品完整右侧轮廓', angle: '与正面成 90 度', closeup: false, usedFor: '多角度展示' },
  top: { title: '补拍顶部', why: '顶部开口、按钮或纹理没有证据。', what: '俯视完整顶面', angle: '镜头正对下方，与地面垂直', closeup: false, usedFor: '结构细节图' },
  bottom: { title: '补拍底部', why: '底部结构没有证据，补图会编造。', what: '完整底面，包含脚垫、铭牌', angle: '商品倒置或镜头从下方拍摄', closeup: false, usedFor: '结构细节图' },
  detail: { title: '补拍关键细节特写', why: '材质、纹理、接口等细节看不清，AI 会把它们美化掉或改错。', what: '材质表面、关键结构、 Logo 字样的近距离清晰照片', angle: '对准细节，背景虚化', closeup: true, usedFor: '材质细节图、功能说明图、A+ 内容图' },
  video: { title: '补充商品视频', why: '内部结构或动作过程无法从静态照片推断。', what: '展示内部结构、开合或使用过程的短视频', angle: '正常手持或固定机位，画面稳定', closeup: false, usedFor: '内部结构图、功能说明图' },
  document: { title: '上传产品说明或规格文件', why: '尺寸、容量、材质等参数需要可靠来源，不能由 AI 推断。', what: 'PDF / 规格表 / 说明书，需含真实参数', angle: '不适用', closeup: false, usedFor: '尺寸对比图、内部结构图、A+ 内容图' },
  logo: { title: '上传品牌 Logo', why: '品牌标识必须来自真实文件，不能由图像模型重新画一个。', what: '原始 Logo 文件（PNG/SVG 优先）', angle: '不适用', closeup: false, usedFor: 'A+ 内容图、品牌规范' },
  spec: { title: '补充可验证尺寸/参数', why: '没有可靠规格，尺寸对比图会编造数字。', what: '上传尺寸表，或在商品档案中填写并确认尺寸、容量等参数', angle: '不适用', closeup: false, usedFor: '尺寸对比图、A+ 内容图' },
  competitor: { title: '补充竞品参考', why: '缺少视觉结构参考，创意方案只能凭空生成。', what: '竞品链接或公开图片，仅用于学习结构，不复制版权素材', angle: '不适用', closeup: false, usedFor: '场景图、A+ 内容图' },
};

/**
 * 从真实资产与商品档案判断证据是否具备。
 * 档案字段只有在客户确认（verified）后才算证据——AI 推断不能自动升级为事实。
 */
export function collectEvidence(
  assets: readonly EvidenceSource[],
  truth: TruthFacts | null,
): ReadonlySet<EvidenceRole> {
  const found = new Set<EvidenceRole>();
  for (const a of assets) {
    const role = normalizeRole(a.role);
    if (role) found.add(role);
    else if (a.kind === 'video') found.add('video');
    else if (a.kind === 'document') found.add('document');
    else if (a.kind === 'image') found.add('detail');
  }
  if (truth) {
    if (truth.verified && truth.dimensionNote?.trim()) found.add('spec');
    if (truth.verified && truth.materialNote?.trim()) found.add('detail');
    if (truth.verified && Object.keys(truth.attributes).length > 0) found.add('spec');
  }
  return found;
}

export function assessCompleteness(
  goal: GoalKey,
  assets: readonly EvidenceSource[],
  truth: TruthFacts | null,
): CompletenessResult {
  const requirement = GOAL_REQUIREMENTS[goal];
  if (!requirement) throw new Error(`未知的内容目标：${goal}`);
  const evidence = collectEvidence(assets, truth);
  const satisfied = requirement.required.filter((r) => evidence.has(r));
  const anyOfHit = requirement.anyOf.filter((r) => evidence.has(r));
  const missing = requirement.required.filter((r) => !evidence.has(r));
  // anyOf 全部未命中时，只提示第一种补法，不强迫客户同时提供两种。
  if (requirement.anyOf.length > 0 && anyOfHit.length === 0) missing.push(requirement.anyOf[0]!);
  const optionalHit = requirement.optional.filter((r) => evidence.has(r));
  const totalWeight = requirement.required.length + (requirement.anyOf.length > 0 ? 1 : 0) + requirement.optional.length;
  const hitWeight = satisfied.length + (anyOfHit.length > 0 ? 1 : 0) + optionalHit.length;
  const score = totalWeight === 0 ? 0 : Math.round((hitWeight / totalWeight) * 100);
  const allSatisfied = missing.length === 0;
  const hitCount = satisfied.length + anyOfHit.length;
  const status: CompletenessResult['status'] =
    allSatisfied ? 'READY'
      : hitCount === 0 ? 'BLOCKED'
        : 'PARTIAL';
  const reason = allSatisfied
    ? `${requirement.label}所需证据齐备，可以进入生成。`
    : `${requirement.label}还缺 ${missing.map((m) => RETAKE_COPY[m].title).join('、')}。缺失部分不会由 AI 编造。`;
  return {
    goal,
    score,
    status,
    satisfied: [...satisfied, ...anyOfHit],
    missing,
    retakes: missing.map((role) => ({ role, ...RETAKE_COPY[role] })),
    reason,
  };
}

/** 客户视角的一句话总结，不含任何模型/术语。 */
export function humanSummary(result: CompletenessResult): string {
  if (result.status === 'READY') return `资料够用了：${result.reason}`;
  if (result.status === 'BLOCKED') return `还不能开始：${result.reason}`;
  return `可以先做一部分，但建议先补齐：${result.reason}`;
}
