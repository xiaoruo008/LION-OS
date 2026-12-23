/**
 * LOOP-IMPERFECTION-01 K：项目空间分类。
 * 不删除任何历史数据，只在展示层明确区分 CUSTOMER / INTERNAL_TEST / HISTORICAL，
 * 客户工作区默认只展示 CUSTOMER 类，测试与历史移入"内部空间"（高级模式可见）。
 * 规则基于通用测试命名约定（TEST / E2E / LOOP 前缀），不绑定任何具体客户或行业。
 */
export type ProjectSpace = 'CUSTOMER' | 'INTERNAL_TEST' | 'HISTORICAL';

export interface ClassifiableProject {
  projectId: string;
  name: string;
  status?: string | null;
  customerId?: string | null;
}

const TEST_NAME_PATTERNS: RegExp[] = [
  /^LOOP\d+_TEST_/i,
  /^LION\s*E2E\b/i,
  /(^|_)E2E[_\s]/i,
  /_TEST_/i,
];

/** 内部历史客户 ID：非付费客户，其项目默认不进入客户工作区。 */
const INTERNAL_CUSTOMER_IDS = new Set(['cus_internal_legacy']);

export function classifyProject(p: ClassifiableProject): ProjectSpace {
  if (TEST_NAME_PATTERNS.some((re) => re.test(p.name))) return 'INTERNAL_TEST';
  if (INTERNAL_CUSTOMER_IDS.has(p.customerId ?? '')) return 'INTERNAL_TEST';
  if ((p.status ?? '').toUpperCase() === 'ARCHIVED') return 'HISTORICAL';
  return 'CUSTOMER';
}

/** 客户工作区默认项目：仅 CUSTOMER 类；没有则返回 null，让 UI 走空状态引导。 */
export function defaultCustomerProject<T extends ClassifiableProject>(projects: readonly T[]): T | null {
  return projects.find((p) => classifyProject(p) === 'CUSTOMER') ?? null;
}

/** 下拉选项可见性：客户选择器不默认展示测试/历史；includeInternal=true 时全部可见并带标签。 */
export function classifyForDisplay<T extends ClassifiableProject>(
  projects: readonly T[],
  includeInternal: boolean,
): { project: T; space: ProjectSpace }[] {
  return projects
    .map((project) => ({ project, space: classifyProject(project) }))
    .filter(({ space }) => includeInternal || space === 'CUSTOMER');
}

export function spaceLabel(space: ProjectSpace, lang: 'zh' | 'en'): string {
  const zh: Record<ProjectSpace, string> = {
    CUSTOMER: '客户项目', INTERNAL_TEST: '内部测试', HISTORICAL: '历史归档',
  };
  const en: Record<ProjectSpace, string> = {
    CUSTOMER: 'Customer', INTERNAL_TEST: 'Internal test', HISTORICAL: 'Archived',
  };
  return (lang === 'zh' ? zh : en)[space];
}
