/** LOOP27.1-FINAL — 全局固定 UI 文案词典。
 *
 * 只收录"固定 UI 文案"（标签/按钮/状态/空状态/说明）。
 * 动态业务内容（商品名/SKU/URL/达人资料/用户输入/评论/字幕）绝不入词典，保留原文。
 * URL、SKU、平台名、国际品牌名保留英文。
 */
export type Lang = 'zh' | 'en';

// LOOP33：按业务流程组织，不再按技术模块分类。
export const NAV_GROUPS: Record<Lang, string[]> = {
  zh: ['今日工作', '客户与商品', '创作与生产', '审核与交付', '系统与高级'],
  en: ['Today', 'Customers & Products', 'Create & Produce', 'Review & Deliver', 'System & Advanced'],
};

export const NAV_LABELS: Record<Lang, Record<string, string>> = {
  zh: {
    dashboard: '工作台', products: '商品资料', visual: '商品图片', creator: '内容创作',
    analyzer: '视频分析', strategy: '创作方案', qa: '质检与导出', competitor: '竞品与达人',
    projects: '项目管理', works: '素材库', studio: '创意工作台', image: '图片服务',
    video: '视频服务', seedance: '视频生成', timeline: '视频时间线', settings: '设置与诊断',
    'review-center': '审核中心', universe: '智能宇宙', 'reality-ops': '真实业务中枢',
    workspace: '今日工作', 'product-reality': '商品真实档案', 'reality-review': '审核与现实差异',
    readiness: '资料检查', amazon: 'Amazon 图片', learning: '教狮子学习',
    agentdesk: '交给助理做', videoproduction: '生产现场',
  },
  en: {
    dashboard: 'Workbench', products: 'Product Info', visual: 'Product Images', creator: 'Content Studio',
    analyzer: 'Video Analysis', strategy: 'Creative Plans', qa: 'QA & Export', competitor: 'Competitors & Creators',
    projects: 'Projects', works: 'Asset Library', studio: 'Creative Workbench', image: 'Image Services',
    video: 'Video Services', seedance: 'Video Generation', timeline: 'Video Timeline', settings: 'Settings & Diagnostics',
    'review-center': 'Review Center', universe: 'Smart Universe', 'reality-ops': 'Reality Operations',
    workspace: 'Today', 'product-reality': 'Product Reality', 'reality-review': 'Review & Reality Delta',
    readiness: 'Check Materials', amazon: 'Amazon Images', learning: 'Teach Lion',
    agentdesk: 'Ask the Assistant', videoproduction: 'Production Desk',
  },
};

export const WORKSPACE_TEXT: Record<Lang, Record<string, string>> = {
  zh: {
    workbench: '工作台', subtitle: '今天要做什么、AI 岗位正在做什么、哪些结果等你审核。',
    next: '现在就做', active: '正在进行的任务', review: '等待你审核', results: '最近成果',
    overview: '业务概览', projects: '项目', activeTasks: '进行中任务', pending: '待审核', delivered: '已交付成品',
    emptyActive: '当前没有进行中的任务。', emptyReview: '没有等待审核的结果。', emptyResults: '还没有导出的成品。',
    noProject: '请先在「项目」里选择或创建一个项目。', bizWork: '业务工作', universe: '智能宇宙',
    tech: '查看系统状态（高级）', techHide: '收起系统状态', serviceOk: '服务正常', serviceBad: '服务暂不可用',
  },
  en: {
    workbench: 'Workbench', subtitle: "Today's work, what AI roles are doing, and what needs your review.",
    next: 'Do this next', active: 'Active tasks', review: 'Awaiting your review', results: 'Recent results',
    overview: 'Business overview', projects: 'Projects', activeTasks: 'Active', pending: 'Pending review', delivered: 'Delivered',
    emptyActive: 'No active tasks right now.', emptyReview: 'Nothing awaiting review.', emptyResults: 'No exports yet.',
    noProject: 'Select or create a project first.', bizWork: 'Business', universe: 'Smart Universe',
    tech: 'System status (advanced)', techHide: 'Hide system status', serviceOk: 'Service OK', serviceBad: 'Service unavailable',
  },
};

/** 岗位状态文案 */
export const EMP_STATUS_I18N: Record<Lang, Record<string, string>> = {
  zh: { IDLE: '当前空闲', RUNNING: '正在工作', WAITING_APPROVAL: '等待审核', DONE: '已完成', ERROR: '处理失败', NOT_CONNECTED: '暂未接入' },
  en: { IDLE: 'Idle', RUNNING: 'Working', WAITING_APPROVAL: 'Awaiting review', DONE: 'Done', ERROR: 'Failed', NOT_CONNECTED: 'Not connected' },
};

/** 通用固定 UI 文案：精确匹配文本节点后替换（仅这些，不动动态数据）。 */
export const UI_DICT: Record<string, Record<Lang, string>> = {
  '时长': { zh: '时长', en: 'Duration' },
  '状态': { zh: '状态', en: 'Status' },
  '时间': { zh: '时间', en: 'Time' },
  '类型': { zh: '类型', en: 'Type' },
  '凭证': { zh: '凭证', en: 'Credentials' },
  '素材': { zh: '素材', en: 'Assets' },
  '打开': { zh: '打开', en: 'Open' },
  '模型': { zh: '模型', en: 'Model' },
  '画面': { zh: '画面', en: 'Frame' },
  '角色': { zh: '角色', en: 'Role' },
  '项目': { zh: '项目', en: 'Project' },
  '来源': { zh: '来源', en: 'Source' },
  '单价': { zh: '单价', en: 'Unit price' },
  '说明': { zh: '说明', en: 'Notes' },
  '尝试': { zh: '尝试', en: 'Retry' },
  '大小': { zh: '大小', en: 'Size' },
  '名称': { zh: '名称', en: 'Name' },
  '创建时间': { zh: '创建时间', en: 'Created' },
  '当前': { zh: '当前', en: 'Current' },
  '分辨率': { zh: '分辨率', en: 'Resolution' },
  '资产': { zh: '资产', en: 'Asset' },
  '原因': { zh: '原因', en: 'Reason' },
  '备份': { zh: '备份', en: 'Backup' },
  '— 选择 —': { zh: '— 选择 —', en: '— Select —' },
  '— 自动匹配 —': { zh: '— 自动匹配 —', en: '— Auto —' },
  '导入视频文件': { zh: '导入视频文件', en: 'Import video file' },
  '运行分析': { zh: '运行分析', en: 'Run analysis' },
  '把文件关联到该参考': { zh: '把文件关联到该参考', en: 'Link file to this reference' },
  '未知': { zh: '未知', en: 'Unknown' },
  '屏幕文字': { zh: '屏幕文字', en: 'On-screen text' },
  '对白': { zh: '对白', en: 'Dialogue' },
  '全部': { zh: '全部', en: 'All' },
  '自然流量': { zh: '自然流量', en: 'Organic' },
  '付费广告': { zh: '付费广告', en: 'Paid ads' },
  '执行检索': { zh: '执行检索', en: 'Search' },
  '标题 / 频道': { zh: '标题 / 频道', en: 'Title / Channel' },
  '播放': { zh: '播放', en: 'Views' },
  '赞': { zh: '赞', en: 'Likes' },
  '评': { zh: '评', en: 'Comments' },
};

/** 把一组中文 UI 词典转成 en 反查表（English 模式下把英文还原成中文源文本，供 React 重新渲染）。 */
export function buildReverse(dict: Record<string, Record<Lang, string>>, from: Lang, to: Lang): Map<string, string> {
  const m = new Map<string, string>();
  for (const [zh, v] of Object.entries(dict)) {
    const src = v[from]; const dst = v[to];
    if (src !== dst) m.set(src, dst);
  }
  return m;
}

export const LANG_LABEL: Record<Lang, string> = { zh: '简体中文', en: 'English' };

export function loadLang(): Lang {
  try { return localStorage.getItem('lionos.lang') === 'en' ? 'en' : 'zh'; } catch { return 'zh'; }
}
export function saveLang(l: Lang): void {
  try { localStorage.setItem('lionos.lang', l); } catch { /* ignore */ }
}
