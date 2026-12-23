/**
 * Preload：唯一的能力出口。
 *
 * 只暴露一个 invoke(channel, req) 与一个事件订阅，通道白名单在构造时固化。
 * 不暴露 ipcRenderer、不暴露 require、不暴露 fs。
 */

import { contextBridge, ipcRenderer, webUtils } from 'electron';

const CHANNELS = [
  'startup:fullscreen',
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
  'works:dir',
  'source:status',
  'competitor:search',
  'competitor:importUrl',
  'competitor:listRefs',
  'competitor:attachAsset',
  'competitor:registerLocal',
  'hermes:renderVideo',
  'asset:abs',
  'voice:generate',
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
  'provider:dryRun',
  'moyu:audit',
  'moyu:prepare',
  'moyu:submit',
  'moyu:poll',
  'moyu:download',
  'moyu:requests',
  'model:call',
  'worker:health',
  'worker:restart',
  'system:openPath',
  'system:pickFile',
  'system:pickFiles',
  'system:logs',
  'export:register',
  'selftest:run',
  // LOOP22 Creative Studio
  'creative:desktopApps',
  'creative:piPreflight',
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
  'moyu:audit',
  'moyu:prepare',
  'moyu:submit',
  'moyu:poll',
  'moyu:download',
  'moyu:requests',
  'moyu:price',
  'moyu:shot:submit',
  'moyu:shot:poll',
  'moyu:shot:attach',
  'asset:reprobe',
  // LOOP28 真实业务闭环（Assistant / 审核 / 岗位能力）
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
  // LOOP33 · IMPERFECTION BUSINESS OS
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
  // LOOP35 独立伴侣窗口 + 知识库 + 多模态引导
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
] as const;

const allowed = new Set<string>(CHANNELS);

/** LOOP32：会话令牌只保存在 preload 隔离世界，Renderer 无法通过业务请求伪造身份。 */
let sessionToken: string | null = null;

function rememberSession(response: unknown): void {
  if (!response || typeof response !== 'object') return;
  const token = (response as { token?: unknown }).token;
  sessionToken = typeof token === 'string' && token ? token : null;
}

const sessionReady = ipcRenderer
  .invoke('auth:session')
  .then(rememberSession)
  .catch(() => undefined);

const attachListeners = new Set<(paths: string[]) => void>();
function receiveAttachments(event: DragEvent | ClipboardEvent | Event): void {
  if (!event.isTrusted || !(event.target instanceof Element) || !event.target.closest('[data-lion-attach-zone]')) return;
  const input = event.target instanceof HTMLInputElement && event.target.type === 'file' ? event.target : null;
  const files = input?.files ?? (event instanceof DragEvent ? event.dataTransfer?.files :
    event instanceof ClipboardEvent ? event.clipboardData?.files : null);
  if (!files?.length) return;
  event.preventDefault();
  const paths = Array.from(files).slice(0, 24).map((file) => webUtils.getPathForFile(file)).filter(Boolean);
  if (input) input.value = '';
  if (!paths.length) return;
  void sessionReady.then(async () => {
    const granted = await ipcRenderer.invoke('workbench:trustedAttachments', { paths, sessionToken }) as string[];
    for (const listener of attachListeners) listener(granted);
  }).catch(() => undefined);
}
document.addEventListener('drop', receiveAttachments, true);
document.addEventListener('change', receiveAttachments, true);
document.addEventListener('paste', receiveAttachments, true);

contextBridge.exposeInMainWorld('lionos', {
  onSelectedFiles(listener: (paths: string[]) => void) {
    attachListeners.add(listener);
    return () => { attachListeners.delete(listener); };
  },
  async invoke(channel: string, request: unknown) {
    if (!allowed.has(channel)) {
      throw new Error(`通道未授权：${channel}`);
    }
    if (channel === 'auth:login' || channel === 'auth:session') {
      const response = await ipcRenderer.invoke(channel, request);
      rememberSession(response);
      return response;
    }
    await sessionReady;
    const payload = request && typeof request === 'object'
      ? { ...(request as Record<string, unknown>), sessionToken }
      : { sessionToken };
    return ipcRenderer.invoke(channel, payload);
  },
  onWorkerEvent(listener: (payload: unknown) => void) {
    const wrapped = (_e: Electron.IpcRendererEvent, payload: unknown): void => listener(payload);
    ipcRenderer.on('worker:event', wrapped);
    return () => ipcRenderer.removeListener('worker:event', wrapped);
  },
  /** LOOP35：主进程 → 渲染进程的应用事件（导航、伴侣消息等）。仅接受白名单事件名。 */
  onAppEvent(event: string, listener: (payload: unknown) => void) {
    const allowedEvents = new Set(['lion:wake','companion:navigate', 'companion:message', 'companion:state-changed', 'companion:notice']);
    if (!allowedEvents.has(event)) throw new Error(`事件未授权：${event}`);
    const wrapped = (_e: Electron.IpcRendererEvent, payload: unknown): void => listener(payload);
    ipcRenderer.on(event, wrapped);
    return () => ipcRenderer.removeListener(event, wrapped);
  },
  channels: CHANNELS,
});
