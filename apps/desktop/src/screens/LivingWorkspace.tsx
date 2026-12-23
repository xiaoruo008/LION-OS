import { useCallback, useEffect, useRef, useState } from 'react';
import { bridge, call } from '../api.ts';
import { useApp } from '../ctx.tsx';
import { useLocalDictation } from '../use-local-dictation.ts';
import { taskLabels, type LivingPhase } from '../components/LivingCompanion.tsx';
import { CommercialOrderPanel } from '../components/CommercialOrderPanel.tsx';
import { silverLion } from '../moonlight-media.ts';
import { isBusinessTaskEvent, type BusinessTaskEvent } from '../../../../packages/core/src/ipc/task-event.ts';
import { planParagraphs } from '../plan-view.ts';
import { workTitle } from '../work-title.ts';
import type { AssetRow, IpcMap, ReferenceRow, AnalysisRow, ProductTruthRow } from '../../../../packages/core/src/ipc/contract.ts';

type Receipt = IpcMap['hermes:submit']['res'];
type Kind = IpcMap['works:importAsset']['req']['kind'];
type Role = 'product' | 'detail' | 'reference' | 'original' | 'competitor' | 'narration' | 'unverified';
interface Attachment { id: string; name: string; role: Role; kind: Kind | 'link'; skuId?: string | null; url?: string }
interface UserMessage { id: string; text: string; attachments: Attachment[] }
interface Draft { text: string; attachments: Attachment[]; receipt?: { taskId: string; assetId: string }; messages?: UserMessage[] }

const roleLabels: Record<Role, readonly [string, string]> = {
  product: ['商品主图', 'Product photo'], detail: ['商品详情', 'Product details'], reference: ['风格参考', 'Style reference'],
  original: ['可用于成片的原创素材', 'Original footage for the edit'], competitor: ['竞品参考', 'Competitor reference'],
  narration: ['已授权的配音', 'Authorized narration'],
  unverified: ['待核对材料', 'Unverified material'],
};
const formats: Record<Kind, string[]> = {
  image: ['jpg', 'jpeg', 'png', 'webp', 'bmp'], video: ['mp4', 'mov', 'mkv', 'webm', 'avi', 'm4v'],
  audio: ['wav', 'mp3', 'm4a', 'ogg', 'aac'], text: ['txt', 'md', 'csv'], document: ['pdf', 'docx', 'xlsx', 'pptx'],
};

function initialDraft(key: string): Draft {
  try { return JSON.parse(localStorage.getItem(key) ?? 'null') ?? { text: '', attachments: [] }; }
  catch { return { text: '', attachments: [] }; }
}
function formatPhase(phase: LivingPhase, zh: boolean): string {
  if (zh) return { idle: '', researching: '正在整理参考和商品证据…', planning: '正在整理制作方案…', rendering: '正在制作草稿…',
    review: '草稿已登记，等待人工审核', failed: '这次任务需要处理后再继续' }[phase];
  return { idle: '', researching: 'Researching sources and product evidence…', planning: 'Planning your work…', rendering: 'Rendering the draft…',
    review: 'Draft ready for human review', failed: 'This task needs attention before it can continue' }[phase];
}
function understoodError(error: unknown, zh: boolean): string {
  const value = error instanceof Error ? error.message : String(error);
  if (/商品|素材|镜头|参考|字幕|审核|超出|方案|预算|费用|云端|充值|认证/.test(value) && !/[A-Z]:[\\/]|\b(?:Session|Contract|SQLite|IPC|FFmpeg|CUDA|NVENC)\b/.test(value)) {
    const business = value.replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '').replace(/\b(?:as|prj|qa|sku)_[a-z0-9_-]+\b/gi, '');
    if (zh) return business.slice(0, 200);
  }
  return zh ? '当前操作没有完成。请核对商品、素材和服务授权后再试。' : 'This action did not complete. Check the product, media and service authorization before retrying.';
}

type ProjectContext = { projectId: string; customerId: string };

export function LivingWorkspace({ freshDraft, name, onPhase, visible, proposedGoal, onAdoptGoal, ensureProject, onProjectReady, taskEvent }: {
  freshDraft: string; name: string;
  onPhase: (phase: LivingPhase) => void; visible: boolean; proposedGoal: string | null; onAdoptGoal: () => void;
  ensureProject: (goal: string) => Promise<ProjectContext>;
  onProjectReady: (projectId: string, customerId: string) => void;
  taskEvent: BusinessTaskEvent | null;
}) {
  const app = useApp();
  const zh = app.lang === 'zh';
  const s = (zhText: string, enText: string) => zh ? zhText : enText;
  const key = `lion.workspace.draft.${app.customerId ?? 'none'}.${app.projectId ?? (freshDraft || 'none')}`;
  const [draft, setDraft] = useState<Draft>(() => initialDraft(key));
  const [truth, setTruth] = useState<ProductTruthRow | null>(null);
  const [library, setLibrary] = useState<readonly AssetRow[]>([]);
  const [attachmentsOpen, openAttachments] = useState(false);
  const [url, setUrl] = useState('');
  const [libraryId, setLibraryId] = useState('');
  const [approval, setApproval] = useState(false);
  const [notice, setNotice] = useState('');
  const [receipt, setReceipt] = useState<Receipt | null>(null);
  const [evidence, setEvidence] = useState<AnalysisRow | null>(null);
  const [phase, setPhase] = useState<LivingPhase>('idle');
  const [preview, setPreview] = useState<{ name: string; url: string; type: Kind | 'link' } | null>(null);
  const [uploading, setUploading] = useState(false);
  const flight = useRef(false);
  const uploads = useRef(false);
  const voice = useLocalDictation(app.lang,
    text => setDraft(value => ({ ...value, text: value.text ? `${value.text} ${text}` : text })),
    () => setNotice(s('语音暂不可用，请继续输入文字。', 'Voice input is unavailable. You can keep typing.')));
  const projectId = app.projectId;
  const projectGoal = app.projects.find(item=>item.projectId===projectId)?.objective?.trim() ?? '';
  const [workstream, setWorkstream] = useState<BusinessTaskEvent[]>([]);
  useEffect(() => {
    setWorkstream([]);
    return bridge().onWorkerEvent(value => {
      if (!isBusinessTaskEvent(value) || value.projectId !== projectId) return;
      setWorkstream(previous => [...previous, value].slice(-50));
    });
  }, [projectId]);
  useEffect(() => {
    if (!receipt?.projectId || receipt.projectId !== projectId || !projectGoal) return;
    setDraft(current => {
      if (current.messages?.length) return current;
      return { ...current, text:current.text.trim() === projectGoal ? '' : current.text,
        messages:[{ id:'initial-' + projectId, text:projectGoal, attachments:current.attachments }] };
    });
  }, [projectId,projectGoal,receipt?.projectId]);
  function sent(current: Draft, text: string): Draft {
    return { ...current, text:current.text.trim() === text ? '' : current.text,
      messages:[...(current.messages ?? []), { id:crypto.randomUUID(),text,attachments:current.attachments }].slice(-24) };
  }
  const adoptProject = useCallback((context: ProjectContext, next: Draft) => {
    localStorage.setItem(`lion.workspace.draft.${context.customerId}.${context.projectId}`, JSON.stringify(next));
    onProjectReady(context.projectId, context.customerId);
  }, [onProjectReady]);

  useEffect(() => { localStorage.setItem(key, JSON.stringify(draft)); }, [draft, key]);
  useEffect(() => {
    if (!visible || !proposedGoal) return;
    const combined = [draft.text.trim(), proposedGoal].filter(Boolean).join('\n');
    if (combined.length > 8000) {
      setNotice(s('合并后超过 8000 字，已保留原草稿，未追加内容。请精简草稿或分批复制作品中的修改要求。',
        'The combined text exceeds 8000 characters. Your draft is unchanged. Shorten it or copy feedback in batches.'));
    } else {
      setDraft(previous => ({ ...previous, text: combined }));
    }
    onAdoptGoal();
  }, [visible, proposedGoal, onAdoptGoal, draft.text, zh]);
  const refreshLibrary = useCallback(async (project: string) => {
    const rows = await call<readonly AssetRow[]>('works:listAssets', { projectId: project });
    setLibrary(rows);
    return rows;
  }, []);
  useEffect(() => {
    if (!projectId) return;
    let active = true;
    const read = async () => {
      try {
        const result = await call<Receipt | null>('hermes:query', { projectId });
        if (active && (result || !flight.current)) setReceipt(result);
      } catch { /* Startup may be initializing. Keep any current receipt. */ }
    };
    void call<ProductTruthRow | null>('works:getProductTruth', { projectId }).then(result => { if (active) setTruth(result); }).catch(() => undefined);
    void refreshLibrary(projectId).catch(() => undefined);
    void read();
    const refresh = setInterval(() => void read(), 2500);
    return () => { active = false; clearInterval(refresh); };
  }, [projectId, refreshLibrary, visible]);
  useEffect(() => {
    const id = receipt?.videoInputs?.referenceId;
    if (!id) return;
    let current = true;
    void call<AnalysisRow | null>('analysis:get', { refId: id }).then(data => { if (current) setEvidence(data); }).catch(() => undefined);
    return () => { current = false; };
  }, [receipt?.videoInputs?.referenceId]);

  const addPaths = useCallback(async (paths: string[]) => {
    if (!visible || uploads.current || flight.current) return;
    uploads.current = true;
    setUploading(true);
    setNotice('');
    const imported: Attachment[] = [];
    const failed: string[] = [];
    try {
      const supported = paths.slice(0, 24).flatMap(file => {
        const name = file.split(/[\\/]/).at(-1) ?? '';
        const ext = name.split('.').at(-1)?.toLowerCase() ?? '';
        const kind = (Object.keys(formats) as Kind[]).find(type => formats[type].includes(ext));
        if (!kind) { failed.push(name); return []; }
        return [{ file, name, kind }];
      });
      const context = !projectId && supported.length ? await ensureProject(draft.text.trim()) : null;
      const destination = projectId ?? context?.projectId;
      for (const {file,name,kind} of supported) {
        try {
          const media = await call<AssetRow>('works:importAsset', { projectId: destination, sourcePath: file, kind,
            ...(truth?.skuId ? { skuId: truth.skuId } : {}), role: 'workbench_attachment' });
          imported.push({ id: media.assetId, name, kind, skuId: media.skuId,
            role: kind === 'image' ? 'product' : kind === 'video' ? 'reference' : 'unverified' });
        } catch { failed.push(name); }
      }
      if (context) {
        adoptProject(context, { ...draft, attachments: [...draft.attachments, ...imported] });
      } else if (imported.length && projectId) {
        setDraft(value => ({ ...value, attachments: [...value.attachments, ...imported] }));
        setApproval(false);
        void refreshLibrary(projectId).catch(() => undefined);
      }
      if (failed.length) setNotice((zh ? '未导入。压缩包请先解压：' : 'Could not import. Extract archives first: ') + failed.join('、'));
    } catch (error) { setNotice(understoodError(error, zh)); }
    finally { uploads.current = false; setUploading(false); }
  }, [visible, projectId, truth?.skuId, zh, refreshLibrary, draft, ensureProject, adoptProject]);
  useEffect(() => bridge().onSelectedFiles(paths => void addPaths(paths)), [addPaths]);

  async function browse() {
    try {
      const picked = await call<{ paths: string[] }>('system:pickFiles', { filters: [
        { name: s('支持的素材', 'Supported files'), extensions: Object.values(formats).flat() },
      ] });
      if (picked.paths.length) await addPaths(picked.paths);
    } catch (error) { setNotice(understoodError(error, zh)); }
  }
  function addLink(value = url) {
    try {
      const link = new URL(value.trim());
      if (!['https:', 'http:'].includes(link.protocol) || link.username || link.password) throw new Error('Invalid URL');
      setDraft(current => current.attachments.some(item => item.url === link.href) ? current : {
        ...current, attachments: [...current.attachments, { id: crypto.randomUUID(), name: link.hostname,
          kind: 'link', role: 'unverified', url: link.href }],
      });
      setUrl('');
      setNotice(s('链接已记录。商品链接可在商品页核对，视频请另附有权使用的本地文件。',
        'Link recorded. Verify product links in Products, and attach a local video you have permission to use.'));
    } catch { setNotice(s('请输入有效的网页链接。', 'Enter a valid web link.')); }
  }
  function addFromLibrary() {
    const asset = library.find(item => item.assetId === libraryId);
    if (!asset) return;
    const proper = (Object.keys(formats) as Kind[]).find(type => type === asset.kind);
    if (!proper) return;
    const item: Attachment = { id: asset.assetId, name: asset.role === 'review_draft' ? s('待审核作品', 'Review draft') : s('项目素材', 'Project asset'),
      kind: proper, skuId: asset.skuId, role: asset.role === 'reference' ? 'reference' : 'unverified' };
    setDraft(current => current.attachments.some(a => a.id === item.id) ? current : { ...current, attachments: [...current.attachments, item] });
    setApproval(false);
    setLibraryId('');
  }
  async function view(item: Attachment) {
    if (item.kind === 'link') { setPreview({ name: item.name, url: item.url ?? '', type: 'link' }); return; }
    try {
      const { absPath } = await call<{ absPath: string }>('asset:abs', { assetId: item.id });
      setPreview({ name: item.name, url: `file:///${encodeURI(absPath.replace(/\\/g, '/'))}`, type: item.kind });
    } catch (error) { setNotice(understoodError(error, zh)); }
  }

  const visualReference = draft.attachments.find(item => item.kind === 'video' && (item.role === 'reference' || item.role === 'competitor'));
  const source = draft.attachments.filter(item => (item.role === 'product' || item.role === 'detail' || item.role === 'original') &&
    (item.kind === 'video' || item.kind === 'image') && (!item.skuId || item.skuId === truth?.skuId));
  const narration = draft.attachments.filter(item => item.kind === 'audio' && item.role === 'narration');
  const isVideo = !!visualReference || !!receipt?.videoInputs || !!receipt?.preproduction || /视频|短片|成片|广告片|\bvideo\b|\bfootage\b/i.test(draft.text);
  const remotePending = receipt?.state === 'SUBMITTED' || receipt?.state === 'RUNNING';
  const currentDraft = draft.receipt?.taskId === receipt?.taskId ? draft.receipt : undefined;
  const evidencePhotos = draft.attachments.filter(item => item.kind === 'image' && (item.role === 'product' || item.role === 'detail'));
  const referenceLink = draft.attachments.find(item => item.kind === 'link' && (item.role === 'reference' || item.role === 'competitor'));
  async function researchPublic() {
    if (flight.current || uploads.current || !draft.text.trim() || draft.attachments.length) return;
    flight.current = true;
    setNotice('');
    setPhase('researching');
    const objective = draft.text.trim();
    try {
      const context = await ensureProject(objective);
      if (!projectId) adoptProject(context, sent(draft,objective));
      else setDraft(current=>sent(current,objective));
      const result = await call<Receipt>('hermes:submit', { projectId: context.projectId, requestBody: objective, publicResearch: true });
      const saved = result.state === 'DUPLICATE' ? await call<Receipt | null>('hermes:query', { projectId: context.projectId, taskId: result.taskId }) : result;
      setReceipt(saved);
      setPhase(saved?.state === 'FAILED' || saved?.state === 'BLOCKED' ? 'failed' : 'idle');
      if (saved?.error) setNotice(understoodError(saved.error, zh));
    } catch (error) { setPhase('failed'); setNotice(understoodError(error, zh)); }
    finally { flight.current = false; }
  }
  async function submit(preproduction = false, generateDynamic = false, localPreview = false) {
    if (flight.current || uploads.current || (!draft.text.trim() && !generateDynamic)) return;
    setNotice('');
    const goal = draft.text.trim();
    const objective = generateDynamic
      ? [s('根据当前订单方案继续生成 AI 动态商品视频。','Continue generating the AI product video from this order’s plan.'), goal].filter(Boolean).join('\n')
      : goal;
    // An explicit production instruction continues the existing order through
    // Hermes; planning questions keep using the existing planning flow.
    const productionIntent = /(?:开始|继续|立即|直接|请).{0,12}(?:制作|生成|生产).{0,10}(?:视频|成片|镜头|广告)|(?:开始|继续|立即|直接)(?:制作|生成|生产)/.test(objective)
      && !/(?:仅|只).{0,4}(?:方案|规划|脚本|分镜|报价)/.test(objective)
      && !/(?:生成|制作|整理|修改|完善).{0,10}(?:方案|规划|脚本|分镜|报价)\s*[。！!？?]*$/.test(objective);
    const revisionIntent = /(?:修改|调整|优化|重做|修复|补充|换掉|添加|加上|改进|revise|edit|fix|improve)/i.test(objective) &&
      /(?:视频|成片|作品|镜头|画面|裁切|旁白|字幕|音乐|配乐|音效|广告|video|draft|shot|voice|music|audio)/i.test(objective) &&
      library.some(asset => asset.kind === 'video' && asset.role === 'review_draft');
    const existingVideoWork = library.some(asset => asset.kind === 'video' && asset.role === 'review_draft');
    const dynamicIntent = /(?:生成|制作|继续).{0,12}(?:AI\s*)?动态.{0,8}(?:广告|视频|镜头)|(?:generate|make|continue).{0,15}(?:ai|dynamic).{0,15}(?:video|shot)/i.test(objective);
    if (!preproduction && !localPreview && projectId && (generateDynamic || dynamicIntent ||
        ((receipt?.preproduction || existingVideoWork) && productionIntent && !source.length) || revisionIntent)) {
      flight.current = true;
      setDraft(current => sent(current, objective));
      setPhase('planning');
      try {
        if (!generateDynamic && !dynamicIntent && /(?:本地(?:原图|图片|静态|草稿)|local (?:still[- ]image|photo) draft)/i.test(objective)) {
          const result=await call<Record<string,unknown>>('commercial:localOriginalDraft',{projectId,objective});
          setPhase('review');
          setNotice(s('本地原图草稿已登记，商品和画面文字仍需人工复核。','The local still-image draft is registered and needs review.'));
          if(typeof result.assetId==='string') app.goto('works',{assetId:result.assetId});
          return;
        }
        const result = await call<Receipt>('commercial:hermesProduce', { projectId, objective });
        setReceipt(result);
        setPhase(result.state === 'FAILED' || result.state === 'BLOCKED' ? 'failed' : 'idle');
        if (result.error) setNotice(understoodError(result.error, zh));
      } catch (error) { setPhase('failed'); setNotice(understoodError(error, zh)); }
      finally { flight.current = false; }
      return;
    }
    if (!projectId) {
      flight.current = true;
      setPhase('planning');
      try {
        const context = await ensureProject(objective);
        adoptProject(context, isVideo ? draft : sent(draft,objective));
        if (!isVideo) await call<Receipt>('hermes:submit', { projectId: context.projectId, requestBody: objective, workflowType: 'IMAGE' });
      } catch (error) { setNotice(understoodError(error, zh)); }
      finally { flight.current = false; setPhase('idle'); }
      return;
    }
    if (!preproduction && !localPreview && isVideo && !visualReference && evidencePhotos.length) {
      setNotice(s('请选择「本地准备方案」，或添加参考视频进入正式制作。','Choose local preparation or attach a reference for production.'));
      return;
    }
    if (preproduction && !evidencePhotos.length) { setNotice(s('请先添加本品原图，再准备制作方案。','Attach product photos before planning.')); return; }
    if (!preproduction && isVideo && !truth?.verified) { setNotice(s('请先到「我的商品」确认本项目的真实商品资料，或先准备制作方案。', 'Confirm the product in Products, or prepare a plan first.')); return; }
    if (!preproduction && isVideo && !visualReference) { setNotice(s('请添加有权使用的本地参考视频。', 'Attach a local reference video you have permission to use.')); return; }
    if (!preproduction && isVideo && (!source.length || source.length > 12 || !approval)) {
      setNotice(s('请选择 1–12 份属于当前商品的素材，并确认它们可以用于成片。', 'Select 1–12 media files for this product and confirm you can use them in the edit.')); return;
    }
    if (!preproduction && isVideo && (narration.length > 1 || narration.some(item => item.skuId && item.skuId !== truth?.skuId))) {
      setNotice(s('请只保留一份当前商品的授权配音。', 'Choose one authorized narration file for this product.')); return;
    }
    const requestBody = preproduction && projectGoal && projectGoal !== objective ?
      projectGoal + '\n\n本次补充要求：' + objective : objective;
    if (requestBody.length > 8000) {
      setNotice(s('原目标和本次补充要求合计超过 8000 字，请精简后再发送。','Shorten the combined project goal and instructions to 8000 characters.'));
      return;
    }
    flight.current = true;
    setDraft(current=>sent(current,objective));
    try {
      let referenceId: string | undefined;
      if ((isVideo || preproduction) && visualReference) {
        setPhase('researching');
        const refs = await call<readonly ReferenceRow[]>('competitor:listRefs', { projectId });
        const ref = refs.find(item => item.localAssetId === visualReference.id) ??
          await call<ReferenceRow>('competitor:registerLocal', { projectId, assetId: visualReference.id });
        referenceId = ref.refId;
        let analysis = await call<AnalysisRow | null>('analysis:get', { refId: referenceId });
        if (analysis?.summary?.mediaEvidenceReady !== true) {
          const result = await call<IpcMap['analysis:run']['res']>('analysis:run', { refId: referenceId });
          if (!result.ok || result.analysis?.summary?.mediaEvidenceReady !== true) throw new Error(s('参考视频分析未完成。请选择可正常播放的本地参考视频。', 'Reference analysis did not finish. Choose a playable local file.'));
          analysis = result.analysis;
        }
        setEvidence(analysis);
      }
      setPhase('planning');
      const voiceoverAssetId = isVideo ? narration[0]?.id : undefined;
      if (!preproduction && isVideo && truth) await call('works:setWorkspaceSources', { projectId, skuId: truth.skuId, assetIds: source.map(item => item.id),
        ...(voiceoverAssetId ? { voiceoverAssetId } : {}) });
      const result = await call<Receipt>('hermes:submit', { projectId, requestBody, workflowType: isVideo ? 'VIDEO' : 'IMAGE',
        ...(referenceId ? { referenceId } : {}), ...(truth ? { skuId: truth.skuId } : {}), ...(isVideo ? { assetIds: source.map(item => item.id) } : {}),
        ...(preproduction ? { preproduction:{productImageIds:evidencePhotos.map(photo=>photo.id),...(referenceLink?.url ? {referenceUrl:referenceLink.url} : {})} } : {}),
        ...(voiceoverAssetId ? { voiceoverAssetId } : {}),
        ...(localPreview ? { planningMode:'LOCAL_PREVIEW' } : {}),
      });
      const saved = result.state === 'DUPLICATE' ? await call<Receipt | null>('hermes:query', { projectId, taskId: result.taskId }) : result;
      setReceipt(saved);
      if (saved?.state === 'SUCCEEDED' && saved.videoInputs && productionIntent && !localPreview) {
        setPhase('rendering');
        const video = await call<IpcMap['hermes:renderVideo']['res']>('hermes:renderVideo', { projectId, taskId:saved.taskId });
        setDraft(current=>({ ...current,receipt:{taskId:saved.taskId,assetId:video.assetId} }));
        setPhase('review');
        return;
      }
      setPhase(saved?.state === 'FAILED' || saved?.state === 'BLOCKED' ? 'failed' : 'idle');
      if (saved?.error) setNotice(understoodError(saved.error, zh));
    } catch (error) { setPhase('failed'); setNotice(understoodError(error, zh)); }
    finally { flight.current = false; }
  }
  async function render() {
    if (flight.current || !projectId || !receipt) return;
    flight.current = true;
    setNotice('');
    setPhase('rendering');
    try {
      const result = await call<IpcMap['hermes:renderVideo']['res']>('hermes:renderVideo', { projectId, taskId: receipt.taskId });
      setDraft(current => ({ ...current, receipt: { taskId: receipt.taskId, assetId: result.assetId } }));
      setPhase('review');
    } catch (error) { setPhase('failed'); setNotice(understoodError(error, zh)); }
    finally { flight.current = false; }
  }
  async function renderLocalEdit() {
    if (flight.current || uploads.current) return;
    if (!projectId) {
      setNotice(s('请先从工作列表选择本次制作的项目。', 'Open the project for this edit from your work list.'));
      return;
    }
    flight.current = true;
    setPhase('rendering');
    setNotice('');
    try {
      const manifest = await call<IpcMap['system:pickFile']['res']>('system:pickFile', {
        filters: [{ name: s('本地剪辑清单', 'Local edit manifest'), extensions: ['json'] }],
      });
      if (!manifest.path) { setPhase('idle'); return; }
      const media = await call<IpcMap['system:pickFiles']['res']>('system:pickFiles', {
        filters: [{ name: s('清单中的视频与音轨', 'Video and audio in the manifest'), extensions: ['mp4', 'mp3', 'wav'] }],
      });
      if (!media.paths.length) { setPhase('idle'); return; }
      const result = await call<IpcMap['timeline:renderLocalEdit']['res']>('timeline:renderLocalEdit', {
        projectId, manifestPath: manifest.path, selectedMedia: media.paths,
      });
      setPhase('review');
      setNotice(s('本地制作已登记到我的作品，等待人工审核。', 'Your local edit is in Works for review.'));
      app.goto('works', { assetId: result.assetId });
    } catch (error) {
      setPhase('failed');
      setNotice(understoodError(error, zh));
    } finally {
      flight.current = false;
    }
  }
  const busy = phase === 'planning' || phase === 'rendering' || phase === 'researching' || uploading || remotePending;
  const displayedPhase = phase !== 'idle' ? phase : currentDraft ? 'review' : remotePending ? 'planning' :
    receipt?.state === 'FAILED' || receipt?.state === 'BLOCKED' ? 'failed' : 'idle';
  useEffect(() => { onPhase(displayedPhase); }, [displayedPhase, onPhase]);
  const summary = receipt?.state === 'SUCCEEDED' && !currentDraft;
  const blueprint = summary ? planParagraphs(receipt.resultText) : [];
  const research = receipt?.research ?? [];
  const workActive = Boolean(projectId || receipt || busy || taskEvent || draft.messages?.length);
  const findings = workstream.filter(item=>item.finding);
  const newMedia = library.filter(asset=>asset.role==='AI_SHOT');
  const hour = new Date().getHours();
  const greeting = name ? (zh ? `${hour < 11 ? '早上好' : hour < 14 ? '中午好' : hour < 19 ? '下午好' : '晚上好'}，${name}` : `Hello, ${name}`) : '';

  const composer = <section className="living-composer" data-lion-attach-zone onDragOver={event => { if (event.dataTransfer.types.includes('Files')) event.preventDefault(); }}>
      <form onSubmit={event => { event.preventDefault(); void submit(); }}>
        <textarea data-testid="living-goal" rows={3} value={draft.text} maxLength={8000}
          onPaste={event => { const value=event.clipboardData.getData('text/plain').trim(); if (/^https?:\/\/\S+$/i.test(value)) { event.preventDefault(); addLink(value); } }}
          aria-label={s('描述工作目标', 'Describe your goal')} onChange={event => setDraft(value => ({ ...value, text: event.target.value }))}
          placeholder={workActive ? s('补充当前工作要求…','Add to this work…') : s('参考这条视频，用我的商品做一条 20 秒的美国市场广告。', 'Use this reference to make a 20-second ad for my product in the US market.')} />
        {draft.attachments.length > 0 && <details className="living-composer-attachments" open={!workActive || undefined}><summary>{s('编辑附件','Edit attachments')}{' · '}{draft.attachments.length}</summary><ul className="living-attachments" aria-label={s('附件', 'Attachments')}>
          {draft.attachments.map(item => <li key={item.id}>
            <button type="button" className="living-file-name" onClick={() => void view(item)} title={item.name}>{item.name}</button>
            <select aria-label={`${item.name} ${s('用途', 'role')}`} value={item.role} disabled={busy}
              onChange={event => { const role = event.target.value as Role; setApproval(false); setDraft(value => ({ ...value,
                attachments: value.attachments.map(attachment => attachment.id === item.id ? { ...attachment, role } : attachment) })); }}>
              {Object.entries(roleLabels).filter(([id]) => item.kind === 'audio' ? id === 'narration' || id === 'unverified' : id !== 'narration')
                .map(([id, names]) => <option key={id} value={id}>{names[zh ? 0 : 1]}</option>)}
            </select>
            {item.kind === 'link' && item.role === 'product' && projectId && <button type="button"
              onClick={() => app.goto('product-facts', item.url ? { sourceUrl: item.url } : undefined)}>{s('核对本品链接', 'Review product link')}</button>}
            <button type="button" aria-label={`${s('移除', 'Remove')} ${item.name}`} disabled={busy} onClick={() => {
              setApproval(false); setDraft(value => ({ ...value, attachments: value.attachments.filter(listed => listed.id !== item.id) }));
            }}>×</button>
          </li>)}
        </ul></details>}
        {isVideo && source.length > 0 && <label className="living-media-consent"><input type="checkbox" checked={approval} disabled={busy} onChange={event => setApproval(event.target.checked)} />
          {s('确认当前勾选素材可用于成片，参考视频仅用于分析。', 'I can use the selected product media in the edit. Reference footage is for analysis only.')}</label>}
        <div className="living-compose-actions">
          <button type="button" className="living-add" title={s('添加附件', 'Add attachments')} aria-label={s('添加附件', 'Add attachments')} aria-expanded={attachmentsOpen}
            onClick={() => openAttachments(value => !value)} disabled={busy}>+</button>
          <button type="button" className="living-dictate" aria-label={s('语音输入', 'Dictate')} disabled={voice.state === 'opening' || voice.state === 'transcribing'}
            onClick={() => void voice.record()}>{voice.state === 'recording' ? s('结束录音', 'Finish recording') : voice.state === 'transcribing' ? s('正在转写…', 'Transcribing…') : s('语音', 'Voice')}</button>
          {voice.state !== 'idle' && <button type="button" onClick={() => voice.cancel()}>{s('取消', 'Cancel')}</button>}
          <span className="living-actions-spacer" />
          {!draft.attachments.length && /研究|调研|搜索|查找|查证|核实|\b(research|search|look up|verify sources)\b/i.test(draft.text) &&
            <button type="button" disabled={busy} onClick={() => void researchPublic()} title={s('只输入可以用于公开网页搜索的信息', 'Enter only information you can share with public search')}>{s('研究公开资料', 'Research public sources')}</button>}
          {isVideo && evidencePhotos.length > 0 && <button type="button" disabled={busy || !draft.text.trim()} onClick={() => void submit(true)}>{s('本地准备方案', 'Prepare locally')}</button>}
          {app.advanced && isVideo && visualReference && source.length > 0 && <button type="button" disabled={busy || !draft.text.trim()} onClick={() => void submit(false,false,true)}>{s('本地试排', 'Preview plan locally')}</button>}
          <button type="submit" className="living-send" data-testid="living-submit" disabled={!draft.text.trim() || busy}>{s('发送', 'Send')} <span aria-hidden="true">↗</span></button>
        </div>
      </form>
      {attachmentsOpen && <div className="living-attachment-menu">
        <button type="button" onClick={() => void browse()} disabled={busy}>{s('选择本地文件', 'Choose local files')}</button>
        {projectId && <button type="button" onClick={() => void renderLocalEdit()} disabled={busy}>
          {s('按本地清单制作草稿', 'Render a local edit draft')}
        </button>}
        <small>{s('支持多选图片、视频、音频和文档。压缩包请先解压。', 'Select any number of supported images, videos, audio files or documents. Extract archives first.')}</small>
        <form onSubmit={event => { event.preventDefault(); addLink(); }}><input type="url" value={url} aria-label={s('商品或参考链接', 'Product or reference link')}
          placeholder="https://" onChange={event => setUrl(event.target.value)} /><button>{s('加入链接', 'Add link')}</button></form>
        {library.length > 0 && <div><select aria-label={s('选择已有素材', 'Select existing media')} value={libraryId} onChange={event => setLibraryId(event.target.value)}>
          <option value="">{s('从当前项目选素材或作品', 'Media or works in this project')}</option>
          {library.map((asset, index) => <option key={asset.assetId} value={asset.assetId}>{`${index + 1}. ${asset.role === 'review_draft' ? s('待审核作品', 'Review draft') : asset.kind === 'video' ? s('视频', 'Video') : s('素材', 'Media')} · ${new Date(asset.createdAt).toLocaleDateString()}`}</option>)}
        </select><button type="button" disabled={!libraryId || busy} onClick={addFromLibrary}>{s('添加', 'Add')}</button></div>}
        {truth && <button type="button" onClick={() => app.goto('products')}>{s(`查看已选商品：${truth.name}`, `View selected product: ${truth.name}`)}</button>}
      </div>}
    </section>;

  return <div className={`living-workspace${workActive ? ' living-work-active' : ''}`} data-activity={taskEvent?.phase ?? 'IDLE'}>
    <div className="living-work-panel">
    <div className="living-hero" aria-hidden="true"><span className="moonlight-halo" /><img className="moonlight-lion" src={silverLion()} alt="" /></div>
    <section className="living-intro">
      <h2>{workActive ? workTitle(app.projects.find(item=>item.projectId===projectId)?.name ?? '', app.lang) : greeting || s('今天想做什么？', 'What are we making today?')}</h2>
      {workActive ? <div className="living-work-actions">
        <button className="living-link-button" type="button" onClick={() => app.goto('projects')}>{s('查看已有工作','Open a saved task')}</button>
        <button className="living-link-button" type="button" disabled={busy} onClick={() => app.startNewWork()}>{s('另开一项工作','Start new work')}</button>
      </div> :
        <p>{s('说说你想完成什么，资料可以一起发给我。', 'Tell me what you need and add your materials here.')}</p>}
    </section>
    {taskEvent && <div key={`${taskEvent.operationId}/${taskEvent.phase}`} className="moonlight-task" role="status"><i aria-hidden="true" />
      {taskLabels[taskEvent.phase][zh ? 0 : 1]}</div>}
    {draft.messages?.map(message=><article className="living-user-message" key={message.id}>
      <strong>{s('你的要求','Your request')}</strong>
      {message.text.length > 180 ? <>
        <p>{message.text.slice(0,180)}…</p>
        <details><summary>{s('查看完整要求','Read full request')}</summary><p>{message.text}</p></details>
      </> : <p>{message.text}</p>}
      {message.attachments.length > 0 && <details><summary>{s('随附资料','Attached material')}{' · '}{message.attachments.length}</summary>
        <ul>{message.attachments.map(item=><li key={item.id}><button type="button" className="living-link-button" onClick={()=>void view(item)}>{item.name}</button>{' · '}{roleLabels[item.role][zh?0:1]}</li>)}</ul>
      </details>}
    </article>)}
    {!workActive && composer}
    {!workActive && !draft.text && <div className="living-action-hint">{[
      [s('制作商品视频', 'Make a product video'), s('用我的商品素材制作一条商品视频。', 'Make a product video using my product materials.')],
      [s('规划商品图片', 'Plan product images'), s('为我的商品规划一组图片。', 'Plan a set of images for my product.')],
    ].map(([label, goal]) => <button key={label} type="button" disabled={busy} onClick={() => setDraft(value => ({...value,text:goal!}))}>{label}</button>)}</div>}
    {projectId && isVideo && !truth?.verified && <div className="living-action-hint"><span>{s('商品资料待确认', 'Product details need confirmation')}</span>
      <button onClick={() => app.goto('product-facts')}>{s('核对商品资料', 'Review product details')}</button></div>}
    {notice && <p role="status" className="living-notice">{notice}</p>}
    {(receipt || displayedPhase !== 'idle') && <section className="living-progress" aria-live="polite">
      <header><strong>{formatPhase(displayedPhase, zh) || (receipt?.preproduction ? s('制作准备与待确认事项', 'Production preparation') : summary && receipt?.research ? s('研究结果', 'Research findings') : summary ? s('已收到回复，作品尚未制作', 'Response received; no finished work yet') : s('最近一次工作', 'Latest work'))}</strong>
        {receipt?.modelRoute && <span>{receipt.modelRoute.mode === 'MOYU_CLOUD' ? receipt.modelRoute.modelId : s('本地试排','Local preview')}</span>}
        {currentDraft && <button onClick={() => app.goto('review-center', { assetId: currentDraft.assetId })}>{s('打开草稿审核', 'Review the draft')}</button>}
        {projectId && (truth?.verified || receipt?.preproduction) && <button type="button" data-testid="living-generate-video" disabled={busy} onClick={() => void submit(false, true)}>{s('生成 AI 动态视频', 'Generate AI video')}</button>}
        {summary && receipt?.videoInputs && <button type="button" data-testid="living-render" disabled={busy} onClick={() => void render()}>{s('剪辑已有素材', 'Edit existing media')}</button>}
        {summary && !receipt?.videoInputs && !receipt?.preproduction && !receipt?.research && <button type="button" onClick={() => app.goto('visual')}>{s('打开商品图片制作', 'Open product image production')}</button>}
      </header>
      {receipt?.error && displayedPhase === 'failed' && <p>{understoodError(receipt.error, zh)}</p>}
      {findings.length > 0 && <ol className="living-findings" aria-label={s('实时工作过程','Live work progress')}>
        {findings.map((item, index)=><li key={item.operationId + ':' + index}>
          <b>{item.finding?.label}</b>{item.finding?.detail && <p>{item.finding.detail}</p>}
          {item.finding?.sourceUrl && <small>{item.finding.sourceUrl}</small>}
          {item.finding?.assetId && <button type="button" onClick={()=>app.goto('products')}>{s('查看商品档案','Review the product profile')}</button>}
        </li>)}
      </ol>}
      {projectId && (receipt?.preproduction || receipt?.videoInputs) && <CommercialOrderPanel key={projectId} projectId={projectId}
        hasExactVideo={!!receipt.videoInputs || receipt.preproduction?.referenceMediaAnalyzed === true} />}
      {blueprint.length > 0 && <details open={!receipt?.preproduction || undefined}><summary>{s('查看当前结果与分镜','Review findings and shot list')}</summary>
        <div className="living-blueprint">{blueprint.map((line, index) => <p key={index}>{line}</p>)}</div></details>}
      {research.length > 0 && <details><summary>{s('查看研究来源与核对记录', 'Review sources and checks')}</summary>
        {research.map((step, index) => {
          if (step.tool === 'lion_public_browser') return <p key={index}>{String(step.result.title || step.input.url || '')}
            {' · '}{step.result.ok === true ? s('已查看公开网页', 'Public page viewed') : s('未能读取', 'Unavailable')}
            {Array.isArray(step.result.publicMedia) && step.result.publicMedia.length > 0 ? s(' · 找到播放器或媒体线索', ' · Media metadata found') : ''}
            {typeof step.result.finalUrl === 'string' && <small> {step.result.finalUrl}</small>}</p>;
          if (step.tool === 'lion_web_search') return <p key={index}>{s('公开搜索', 'Public search')}{' · '}{String(step.input.query ?? '')}
            {' · '}{step.result.ok === true ? s('已找到结果', 'Results found') : s('未取得结果', 'No results obtained')}</p>;
          return <p key={index}>{step.tool === 'lion_product_vision' ? s('本品局部观察', 'Product photo review') :
            step.tool === 'lion_work_inspect' ? s('已有作品核对', 'Existing work inspected') :
            step.tool.startsWith('lion_video_') ? s('视频制作步骤', 'Video production step') : s('方案核对', 'Plan review')}{' · '}
            {step.result.ok === true ? s('已返回结果', 'Result received') : s('仍需核对', 'Needs review')}</p>;
        })}
      </details>}
      {receipt?.preproduction && <section className="living-blueprint" aria-label={s('方案审核条件', 'Plan review conditions')}>
        <p><b>{(receipt.preproduction.review?.proposedShots ?? 0) < 5 || !receipt.preproduction.referenceMediaAnalyzed ?
          s('方案需核对与调整','Plan needs revision') : s('等待方案与预算确认', 'Plan and budget await approval')}</b></p>
        <p>{s(`已观察 ${receipt.preproduction.productImages.filter(photo=>photo.observation).length} 张本品图片。`, `Reviewed ${receipt.preproduction.productImages.filter(photo=>photo.observation).length} product images.`)}</p>
        {!receipt.preproduction.referenceMediaAnalyzed && <p>{s('参考视频的画面和声音仍待核实。', 'The reference video and audio still need verification.')}</p>}
      </section>}
      {newMedia.length > 0 && <details><summary>{s('已生成素材','Generated media')}{' · '}{newMedia.length}</summary>
        {newMedia.map((item,index)=><button type="button" key={item.assetId} onClick={()=>void view({id:item.assetId,name:s('生成镜头','Generated shot')+' '+(index+1),kind:'video',role:'unverified'})}>
          {s('预览生成镜头','Preview generated shot')}{' '}{index+1}</button>)}
      </details>}
      {evidence?.shots?.length ? <details><summary>{s('查看参考片段与理解结果', 'Review reference scenes')}</summary>
        {evidence.shots.map(shot => <p key={shot.shotId}><b>{(shot.startMs / 1000).toFixed(1)}–{(shot.endMs / 1000).toFixed(1)}s</b> {shot.visualDesc || shot.onScreenText || s('暂无可确认的画面描述', 'No verified scene description')}</p>)}
      </details> : null}
    </section>}
    </div>
    {workActive && composer}
    {preview && <div className="living-preview" onClick={() => setPreview(null)}><section role="dialog" aria-modal="true" aria-label={preview.name}
      onClick={event => event.stopPropagation()}><header><strong>{preview.name}</strong><button onClick={() => setPreview(null)} aria-label={s('关闭预览', 'Close preview')}>×</button></header>
      {preview.type === 'image' ? <img src={preview.url} alt={preview.name} /> : preview.type === 'video' ? <video src={preview.url} controls /> :
        preview.type === 'audio' ? <audio src={preview.url} controls /> : <p>{preview.type === 'link' ? preview.url : s('文档已登记在当前项目。', 'Document is saved to this project.')}</p>}
    </section></div>}
  </div>;
}
