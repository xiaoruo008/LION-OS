import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { bridge, call, type ProjectRow, type WorkerHealthRow, type WorkspaceRow } from './api.ts';
import { Ctx, type AppCtx } from './ctx.tsx';
import { Badge, StatusDot, ToastProvider, useToast } from './ui.tsx';
import { Dashboard } from './screens/Dashboard.tsx';
import { WorkHome } from './screens/WorkHome.tsx';
import { ProductTruthScreen } from './screens/ProductTruth.tsx';
import { Competitor } from './screens/Competitor.tsx';
import { Analyzer } from './screens/Analyzer.tsx';
import { Strategy } from './screens/Strategy.tsx';
import { Creator } from './screens/Creator.tsx';
import { ImageStudio, VideoStudio } from './screens/ProviderStudio.tsx';
import { SeedanceStudio } from './screens/SeedanceStudio.tsx';
import { TimelineScreen } from './screens/TimelineScreen.tsx';
import { QaExport } from './screens/QaExport.tsx';
import { Works } from './screens/Works.tsx';
import { Settings } from './screens/Settings.tsx';
import { CreativeStudio } from './screens/CreativeStudio.tsx';
import { VisualCreation } from './screens/VisualCreation.tsx';
import { ReviewCenter } from './screens/ReviewCenter.tsx';
import { Universe } from './screens/Universe.tsx';
import { RealityOperations } from './screens/RealityOperations.tsx';
import { BusinessWorkspace } from './screens/BusinessWorkspace.tsx';
import { ProductRealityProfile } from './screens/ProductRealityProfile.tsx';
import { RealityReview } from './screens/RealityReview.tsx';
import { ProductReadiness } from './screens/ProductReadiness.tsx';
import { AmazonListing } from './screens/AmazonListing.tsx';
import { WorkflowLearning } from './screens/WorkflowLearning.tsx';
import { ProductHome } from './screens/ProductHome.tsx';
import { MemoryHome } from './screens/MemoryHome.tsx';
import { AgentDesk } from './screens/AgentDesk.tsx';
import { VideoProduction } from './screens/VideoProduction.tsx';
import { LivingWorkspace } from './screens/LivingWorkspace.tsx';
import { LivingCompanion, type LivingPhase } from './components/LivingCompanion.tsx';
import { useLivingPreferences } from './living-preferences.ts';
import { Awakening } from './components/Awakening.tsx';
import { WorkspaceAppearance } from './components/WorkspaceAppearance.tsx';
import { useWorkspaceSound } from './moonlight-media.ts';
import { loadLang, saveLang, LANG_LABEL, NAV_LABELS, type Lang } from './i18n.ts';
import { useGlobalI18n } from './useGlobalI18n.ts';
import { useBusinessTaskEvent, useTaskActivity } from './use-task-events.ts';
import { classifyProject, defaultCustomerProject, spaceLabel, type ProjectSpace } from './project-classify.ts';

/**
 * LOOP-IMPERFECTION-01 · P2：22 个技术导航收敛为客户能懂的 5 个主区。
 * 不删除任何已验证能力：22 个 screen 路由全部保留，原技术入口移入二级任务栏或高级区。
 * 客户默认只看到 5 个主区 + 当前主区的业务语言子任务；凭证/日志/模型/IPC 等仅高级可见。
 */
type Label = { zh: string; en: string };
const PRIMARY_NAV: { key: string; zh: string; en: string; icon: string; children: string[] }[] = [
  { key: 'workspace', zh: '开始新工作', en: 'Start work', icon: 'create', children: [] },
  { key: 'projects', zh: '我的工作', en: 'My work', icon: 'work', children: ['projects', 'analyzer', 'competitor', 'strategy', 'asset-library'] },
  { key: 'products', zh: '我的商品', en: 'Products', icon: 'product', children: ['products', 'product-facts', 'readiness'] },
  { key: 'works', zh: '我的作品', en: 'Works', icon: 'film', children: ['works', 'visual', 'timeline', 'qa'] },
  { key: 'learning', zh: '我的记忆', en: 'Memory', icon: 'memory', children: [] },
  { key: 'settings', zh: '设置', en: 'Settings', icon: 'settings', children: [] },
];
/** 技术/诊断页：仅高级模式显示，客户默认不可见。 */
const ADVANCED_NAV: { key: string; label: Label }[] = [
  { key: 'dashboard', label: { zh: '业务概览', en: 'Overview' } },
  { key: 'reality-ops', label: { zh: '真实业务中枢', en: 'Reality Hub' } },
  { key: 'universe', label: { zh: '智能宇宙', en: 'Smart Universe' } },
  { key: 'image', label: { zh: '图片服务', en: 'Image Services' } },
  { key: 'video', label: { zh: '视频服务', en: 'Video Services' } },
  { key: 'videoproduction', label: { zh: '历史生产诊断', en: 'Production diagnostics' } },
  { key: 'studio', label: { zh: '原创作台', en: 'Legacy creative studio' } },
  { key: 'legacy-assets', label: { zh: '资产与修正记录', en: 'Assets and correction records' } },
  { key: 'legacy-learning', label: { zh: '录屏流程实验', en: 'Recorded workflow experiment' } },
  { key: 'legacy-tools', label: { zh: '原专业工具', en: 'Legacy studio tools' } },
];
const PAGE_LABELS: Record<string, Label> = {
  'product-facts': { zh: '核对商品资料', en: 'Verify product facts' },
  'asset-library': { zh: '项目素材', en: 'Project media' },
  visual: { zh: '图片工作台', en: 'Image workspace' },
  timeline: { zh: '视频工作台', en: 'Video workspace' },
  qa: { zh: '审核与导出', en: 'Review and export' },
};

function primaryOf(screen: string): string | null {
  for (const p of PRIMARY_NAV) {
    if (p.key === screen || p.children.includes(screen)) return p.key;
  }
  return null;
}

function Shell() {
  const toast = useToast();
  const [lang, setLangState] = useState<Lang>(() => loadLang());
  const setLang = useCallback((l: Lang) => { setLangState(l); saveLang(l); }, []);
  const zh = lang === 'zh';
  const t = NAV_LABELS[lang];
  useGlobalI18n(lang);
  const [screen, setScreen] = useState('workspace');
  const [proposedGoal, setProposedGoal] = useState<string | null>(null);
  const [newDraft, setNewDraft] = useState('');
  const [preferences, updatePreferences] = useLivingPreferences();
  const [intro, setIntro] = useState(() => window.lionos && !matchMedia('(prefers-reduced-motion: reduce)').matches ? preferences.introMode : 'off');
  const finishIntro = useCallback(() => setIntro('off'), []);
  const [livingPhase, setLivingPhase] = useState<LivingPhase>('idle');
  const studioMode = preferences.mode === 'studio';
  const [navParams, setNavParams] = useState<NonNullable<AppCtx['navParams']> | null>(null);
  const goto = useCallback((target: string, params?: NonNullable<AppCtx['navParams']>) => {
    const resolved = target === 'review-item' || target === 'review-center' ? 'works' : target;
    if (!resolved) return;
    setNavParams(params ?? null);
    setScreen(resolved);
  }, []);
  const [workspaces, setWorkspaces] = useState<WorkspaceRow[]>([]);
  const [projects, setProjects] = useState<ProjectRow[]>([]);
  const [workspaceId, setWorkspaceId] = useState<string | null>(null);
  const [projectId, setProjectId] = useState<string | null>(null);
  const businessEvent = useBusinessTaskEvent(projectId);
  useWorkspaceSound(businessEvent, preferences, intro !== 'off');
  /** 高级模式下允许保留内部测试项目选择；客户模式仍强制隔离，防止测试数据混入客户工作区。 */
  const projectIdRef = useRef<string | null>(null);
  const advancedRef = useRef(false);
  const [health, setHealth] = useState<WorkerHealthRow | null>(null);
  const [bootError, setBootError] = useState<string | null>(null);
  const [tick, setTick] = useState(0);
  const [advanced, setAdvanced] = useState(false);
  const [customers, setCustomers] = useState<{ customerId: string; name: string }[]>([]);
  const [customersLoaded, setCustomersLoaded] = useState(false);
  const [customerId, setCustomerId] = useState<string | null>(() => localStorage.getItem('lion.workspace.customer'));
  const changeCustomer = useCallback((id: string | null) => {
    if (!id) localStorage.removeItem('lion.workspace.customer');
    setProjectId(null); setCustomerId(id);
  }, []);
  useEffect(() => { if (customerId) localStorage.setItem('lion.workspace.customer', customerId); }, [customerId]);
  useEffect(() => {
    if (workspaceId && customerId && projectId && projects.some(p => p.projectId === projectId && p.customerId === customerId)) {
      localStorage.setItem(`lion.workspace.project.${workspaceId}.${customerId}`, projectId);
    }
  }, [workspaceId, customerId, projectId, projects]);
  /** PHASE3: 真实 worker:event 驱动的活动状态（无事件恒为 IDLE）。 */
  const activity = useTaskActivity();
  const [capTick, setCapTick] = useState(0);
  const refreshCapabilities = useCallback(() => setCapTick((t) => t + 1), []);
  /** 真实任务活动到达时刷新员工能力状态，避免"挂载快照"永远不更新。 */
  useEffect(() => {
    if (activity.eventCount > 0) refreshCapabilities();
  }, [activity.eventCount, refreshCapabilities]);

  useEffect(() => {
    document.body.classList.toggle('ds-show-advanced', advanced);
    advancedRef.current = advanced;
    return () => document.body.classList.remove('ds-show-advanced');
  }, [advanced]);

  useEffect(() => { projectIdRef.current = projectId; }, [projectId]);

  // 全局客户上下文：只选择一次，所有页面沿用；切换明确，防止数据混淆。
  useEffect(() => {
    void call<{ customerId: string; name: string }[]>('customer:list')
      .then((cs) => {
        setCustomers(cs);
        // K：内部历史客户（测试数据）不默认选中；无真实客户则留空并走空状态引导。
        const real = cs.filter((c) => c.customerId !== 'cus_internal_legacy');
        setCustomerId((prev) => prev && cs.some(c => c.customerId === prev) ? prev : real.length === 1 ? real[0]!.customerId : null);
        setCustomersLoaded(true);
      })
      .catch(() => undefined);
  }, [tick]);

  const refreshWorkspaces = useCallback(() => setTick((t) => t + 1), []);
  const refreshProjects = useCallback(() => setTick((t) => t + 1), []);

  useEffect(() => {
    void (async () => {
      try {
        const ws = await call<WorkspaceRow[]>('works:listWorkspaces');
        setWorkspaces(ws);
        setWorkspaceId((prev) => prev ?? ws[0]?.workspaceId ?? null);
      } catch (e) {
        setBootError(e instanceof Error ? e.message : String(e));
      }
    })();
  }, [tick]);

  useEffect(() => {
    if (!workspaceId) return;
    let current = true;
    void call<ProjectRow[]>('works:listProjects', { workspaceId })
      .then((ps) => {
        if (!current) return;
        setProjects(ps);
        // K：客户工作区默认不选中测试/历史项目；高级诊断模式允许保留已选内部项目，
        // 否则「高级可见带标签」会变成能看到但一刷新就丢失，无法真正检查。
        const scoped = ps.filter((p) => p.customerId === customerId);
        const remembered = localStorage.getItem(`lion.workspace.project.${workspaceId}.${customerId}`);
        const selected = scoped.find((p) => p.projectId === projectIdRef.current) ?? scoped.find(p => p.projectId === remembered);
        const keep = selected && (advancedRef.current || classifyProject(selected) === 'CUSTOMER') ? selected : null;
        const chosen = keep ?? defaultCustomerProject(scoped);
        setProjectId(chosen?.projectId ?? null);
      })
      .catch(() => undefined);
    return () => { current = false; };
  }, [workspaceId, customerId, tick]);

  useEffect(() => {
    const poll = (): void => {
      void call<WorkerHealthRow>('worker:health').then(setHealth).catch(() => undefined);
    };
    poll();
    const t = setInterval(poll, 5000);
    return () => clearInterval(t);
  }, []);

  // 独立伴侣窗的导航请求：即便目标在高级区也能正确切页（不因收敛而丢能力）。
  useEffect(() => {
    const off = bridge().onAppEvent('companion:navigate', (payload) => {
      const nav = payload as { target?: string; assetId?: string; reviewId?: string; projectId?: string } | null;
      if (nav?.target) {
        const params: { assetId?: string; reviewId?: string; projectId?: string } = {};
        if (nav.assetId) params.assetId = nav.assetId;
        if (nav.reviewId) params.reviewId = nav.reviewId;
        if (nav.projectId) params.projectId = nav.projectId;
        goto(nav.target, params);
      }
    });
    return off;
  }, [goto]);

  const ctx: AppCtx = useMemo(
    () => ({
      workspaces, projects: projects.filter(p => p.customerId === customerId && (advanced || classifyProject(p) !== 'INTERNAL_TEST')),
      workspaceId, projectId, customerId, setCustomerId: changeCustomer,
      setWorkspaceId, setProjectId,
      refreshWorkspaces, refreshProjects,
      goto, navParams, lang, setLang, studioMode, advanced,
      prepareWork: (goal) => { setProposedGoal(goal); goto('workspace'); },
      startNewWork: () => { setProposedGoal(null); setNewDraft(crypto.randomUUID()); setProjectId(null); goto('workspace'); },
      activity, refreshCapabilities,
    }),
    [workspaces, projects, workspaceId, projectId, customerId, changeCustomer, refreshWorkspaces, refreshProjects, goto, navParams, lang, setLang, activity, refreshCapabilities, studioMode, advanced],
  );

  const currentProject = projects.find((p) => p.projectId === projectId) ?? null;
  const activePrimary = screen === 'workspace' && projectId ? 'projects' : primaryOf(screen);
  const activeGroup = PRIMARY_NAV.find((p) => p.key === activePrimary) ?? null;

  const needsProject = ['product-facts', 'competitor', 'analyzer', 'strategy', 'creator', 'seedance', 'timeline', 'qa', 'visual', 'asset-library', 'studio', 'reality-ops', 'product-reality', 'reality-review'].includes(screen);

  const body = (() => {
    if (needsProject && !projectId) {
      return (
        <div className="card">
          <div className="row" style={{ marginBottom: 8 }}><Badge kind="warn">无项目</Badge></div>
          <div className="note">该模块需要项目上下文。请先到「我的项目」创建或打开一个项目。</div>
          <div style={{ marginTop: 10 }}>
            <button className="btn primary" onClick={() => goto('projects')}>去创建项目</button>
          </div>
        </div>
      );
    }
    switch (screen) {
      case 'workspace': return null;
      case 'product-reality': return <ProductRealityProfile />;
      case 'reality-review': return <RealityReview />;
      case 'dashboard': return <Dashboard />;
      case 'projects': return <WorkHome taskEvent={businessEvent} />;
      case 'products': return <ProductHome />;
      case 'product-facts': return <ProductTruthScreen />;
      case 'readiness': return <ProductReadiness />;
      case 'amazon': return <AmazonListing />;
      case 'agentdesk': return <AgentDesk />;
      case 'videoproduction': return advanced ? <VideoProduction /> : null;
      case 'learning': return <MemoryHome />;
      case 'legacy-learning': return advanced ? <WorkflowLearning /> : null;
      case 'competitor': return <Competitor />;
      case 'analyzer': return <Analyzer />;
      case 'strategy': return <Strategy />;
      case 'creator': return <Creator />;
      case 'visual': return <VisualCreation />;
      case 'studio': return advanced ? <CreativeStudio maintenance /> : null;
      case 'image': return <ImageStudio />;
      case 'video': return <VideoStudio />;
      case 'seedance': return <SeedanceStudio />;
      case 'timeline': return <TimelineScreen />;
      case 'qa': return <QaExport />;
      case 'asset-library': return <Works mediaOnly />;
      case 'legacy-assets': return advanced ? <Works /> : null;
      case 'legacy-tools': return advanced ? <div className="card row">{['amazon', 'creator', 'agentdesk', 'seedance', 'product-reality', 'reality-review'].map(key => <button className="btn" key={key} onClick={() => goto(key)}>{t[key] ?? key}</button>)}</div> : null;
      case 'works': return navParams?.assetId
        ? <ReviewCenter focusAssetId={navParams.assetId} />
        : <ReviewCenter />;
      case 'universe': return <Universe />;
      case 'reality-ops': return <RealityOperations />;
      case 'settings': return <><WorkspaceAppearance preferences={preferences} update={updatePreferences} zh={zh} /><Settings maintenance={studioMode && advanced} /></>;
      default: return <BusinessWorkspace />;
    }
  })();

  if (bootError) {
    return (
      <div style={{ padding: 32 }}>
        <h2>LION OS 启动异常</h2>
        <div className="err">{bootError}</div>
        <div className="note" style={{ marginTop: 8 }}>
          若提示未检测到 bridge，说明 renderer 未在 Electron 中运行。
        </div>
      </div>
    );
  }

  return (
    <Ctx.Provider value={ctx}>
      <div className={`shell living-shell ${studioMode ? 'living-studio' : 'living-simple'}`} inert={intro !== 'off'}
        onPlayCapture={event => { if (event.target instanceof HTMLMediaElement) event.target.volume = preferences.volumes.work; }}>
        <aside className="rail living-rail">
          <div className="rail-brand"><span className="living-brand-mark" aria-hidden="true">L</span>LION OS</div>
          <nav className="rail-nav">
            {PRIMARY_NAV.map((p) => <button key={p.key} data-primary={p.key}
              className={`rail-primary ${activePrimary === p.key ? 'active' : ''}`} aria-current={activePrimary === p.key ? 'page' : undefined}
              onClick={() => p.key === 'workspace' ? ctx.startNewWork() : goto(p.key)}><i className={`living-nav-icon nav-${p.icon}`} aria-hidden="true" />{zh ? p.zh : p.en}</button>)}
            {studioMode && advanced && (
              <div className="rail-advanced">
                <div className="rail-group-label">{zh ? '高级诊断' : 'Advanced'}</div>
                {ADVANCED_NAV.map((a) => (
                  <button key={a.key}
                    className={`rail-item ${screen === a.key ? 'active' : ''}`}
                    onClick={() => goto(a.key)}>
                    <span>{zh ? a.label.zh : a.label.en}</span>
                  </button>
                ))}
              </div>
            )}
          </nav>
          <div className="rail-foot">
            <div className="row" style={{ gap: 6 }}>
              <StatusDot state={health?.alive ? 'ok' : 'fail'} />
              <span>{health?.alive ? (zh ? '服务正常' : 'Service OK') : (zh ? '服务暂不可用' : 'Service unavailable')}</span>
            </div>
          </div>
        </aside>

        <div className="main">
          <header className="topbar">
            <h1 key={screen}>{screen === 'workspace' && projectId ? (zh ? '当前工作' : 'Current work') :
              PAGE_LABELS[screen]?.[lang] ?? PRIMARY_NAV.find(page => page.key === screen)?.[lang] ?? t[screen] ?? (activeGroup ? activeGroup[lang] : '')}</h1>
            <div className="spacer" />
            <div role="group" aria-label={zh ? '工作模式' : 'Workspace mode'} className="living-mode">
              <span className="switch-ink" aria-hidden="true" />
              <button data-testid="mode-simple" type="button" aria-pressed={!studioMode} onClick={() => { setAdvanced(false); updatePreferences({ mode: 'simple' }); }}>{zh ? '极简模式' : 'Simple'}</button>
              <button data-testid="mode-studio" type="button" aria-pressed={studioMode} onClick={() => updatePreferences({ mode: 'studio' })}>{zh ? '专业模式' : 'Studio'}</button>
            </div>
            <button className="btn ghost sm" title="Language" onClick={() => setLang(lang === 'zh' ? 'en' : 'zh')}>
              {LANG_LABEL[lang]}
            </button>
            {studioMode && screen === 'settings' && <button className={`btn ghost sm ${advanced ? 'primary' : ''}`}
              onClick={() => setAdvanced((a) => !a)} title={zh ? '高级模式' : 'Advanced'}>
              {advanced ? (zh ? '退出维护' : 'Exit maintenance') : (zh ? '维护' : 'Maintenance')}
            </button>}
            {screen === 'settings' && <button className="btn ghost sm" onClick={() => { refreshWorkspaces(); refreshProjects(); toast('info', zh ? '已刷新' : 'Refreshed'); }}>{zh ? '刷新' : 'Refresh'}</button>}
            {preferences.hidden && <button className="btn ghost sm" onClick={() => updatePreferences({ hidden: false })}>{zh ? '显示伴侣' : 'Show companion'}</button>}
          </header>

          {/* 二级任务栏：只显示当前主区的业务语言子任务，技术词不外露。 */}
          {studioMode && activeGroup && activeGroup.children.length > 0 && (
            <div className="taskbar" data-primary={activeGroup.key}>
              {activeGroup.children.map((s) => (
                <button key={s}
                  className={`taskbar-item ${screen === s ? 'active' : ''}`}
                  data-screen={s}
                  onClick={() => goto(s)}>
                  {PAGE_LABELS[s]?.[lang] ?? PRIMARY_NAV.find(page => page.key === s)?.[lang] ?? t[s] ?? s}
                </button>
              ))}
            </div>
          )}

          <main className="content">
            {/* 全局客户上下文：一次选择，所有页面沿用；切换明确防止数据混淆。 */}
            {(screen === 'projects' || advanced) && <div className="ds-ctx">
              <span>{zh ? '客户' : 'Customer'} <b>{customers.find((c) => c.customerId === customerId)?.name ?? (zh ? '未选择' : 'None')}</b></span><span className="sep">/</span>
              <span>{zh ? '项目' : 'Project'} <b>{currentProject?.name ?? (zh ? '未选择' : 'None')}</b></span>
              <div className="ctx-switch ds-row">
                <select className="ds-select" data-testid="customer-select" value={customerId ?? ''}
                  onChange={(e) => changeCustomer(e.target.value || null)} title={zh ? '切换客户' : 'Switch customer'} style={{ width: 160 }}>
                  <option value="">— {zh ? '未选择客户' : 'No customer'} —</option>
                  {customers.filter(c => advanced || c.customerId !== 'cus_internal_legacy').map((c) => <option key={c.customerId} value={c.customerId}>{c.name}</option>)}
                </select>
                {advanced && <select className="ds-select" value={workspaceId ?? ''}
                  onChange={(e) => { setWorkspaceId(e.target.value || null); setProjectId(null); }}
                  title={zh ? '工作区' : 'Workspace'} style={{ width: 150 }}>
                  {workspaces.map((w) => <option key={w.workspaceId} value={w.workspaceId}>{w.name}</option>)}
                </select>}
                {advanced && <select className="ds-select" data-testid="project-select" value={projectId ?? ''}
                  onChange={(e) => setProjectId(e.target.value || null)} title={zh ? '项目' : 'Project'} style={{ width: 200 }}>
                  <option value="">— {zh ? '未选择项目' : 'No project'} —</option>
                  {(() => {
                    const counts = new Map<string, number>();
                    projects.forEach((p) => counts.set(p.name, (counts.get(p.name) ?? 0) + 1));
                    const nameOf = (p: ProjectRow): string =>
                      (counts.get(p.name) ?? 0) > 1 ? `${p.name} · ${p.projectId.slice(-6)}` : p.name;
                    // K：客户默认只见真实客户项目；测试/历史数据只在高级模式可见，不删除。
                    const visible = projects.filter((p) => p.customerId === customerId && (advanced || classifyProject(p) === 'CUSTOMER'));
                    const customerItems = visible.filter((p) => classifyProject(p) === 'CUSTOMER');
                    const internalItems = visible.filter((p) => classifyProject(p) !== 'CUSTOMER');
                    return (
                      <>
                        {customerItems.map((p) => <option key={p.projectId} value={p.projectId}>{nameOf(p)}</option>)}
                        {advanced && internalItems.length > 0 && (
                          <optgroup label={zh ? '内部空间（测试/历史，非客户数据）' : 'Internal (test/archived, not customer data)'}>
                            {internalItems.map((p) => {
                              const space: ProjectSpace = classifyProject(p);
                              return <option key={p.projectId} value={p.projectId}>[{spaceLabel(space, lang)}] {nameOf(p)}</option>;
                            })}
                          </optgroup>
                        )}
                      </>
                    );
                  })()}
                </select>}
              </div>
            </div>}
            <div className="content-inner" hidden={screen !== 'workspace'}>
              <LivingWorkspace key={`${customerId ?? ''}/${projectId ?? newDraft}`} freshDraft={newDraft} name={preferences.name} onPhase={setLivingPhase} visible={screen === 'workspace'}
                proposedGoal={proposedGoal} onAdoptGoal={() => setProposedGoal(null)} taskEvent={businessEvent}
                ensureProject={async goal => {
                  if (!workspaceId || !customersLoaded) throw new Error(zh ? '正在准备工作区，请稍后重试。' : 'The workspace is starting. Try again shortly.');
                  let currentCustomer = customerId;
                  // PRODUCT 001: start in a personal workspace without forcing a customer picker.
                  // The customer record is still created through the existing tenant authority.
                  if (!currentCustomer) currentCustomer = (await call<{ customerId: string }>('customer:create', { name: zh ? '??????' : 'Personal workspace', market: null })).customerId;
                  const project = await call<ProjectRow>('works:createProject', { workspaceId, customerId: currentCustomer,
                    name: goal.split(/[\r\n。！？!?]/, 1)[0]?.slice(0, 28).trim() || (zh ? '新工作' : 'New work'), objective: goal });
                  return { projectId: project.projectId, customerId: currentCustomer };
                }}
                onProjectReady={(id, owner) => { projectIdRef.current = id; setCustomerId(owner); setProjectId(id); refreshProjects(); }} />
            </div>
            {screen !== 'workspace' && <div className="content-inner" key={`${screen}/${projectId ?? ''}`}>{body}</div>}
          </main>
        </div>
      </div>
      <div inert={intro !== 'off'}><LivingCompanion screen={screen} ready={intro === 'off' && health?.alive === true} phase={livingPhase} taskEvent={businessEvent}
        preferences={preferences} onPreference={updatePreferences} onPrepareTask={goal => { setProposedGoal(goal); goto('workspace'); }} />
      </div>
      {intro !== 'off' && <Awakening mode={intro} preferences={preferences} zh={zh} onFinish={finishIntro} />}
    </Ctx.Provider>
  );
}

export function App() {
  return (
    <ToastProvider>
      <Shell />
    </ToastProvider>
  );
}
