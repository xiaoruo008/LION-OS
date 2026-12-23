import { useEffect, useRef, useState } from 'react';
import { call } from '../api.ts';
import { useApp } from '../ctx.tsx';
import { useLocalDictation } from '../use-local-dictation.ts';
import { Badge, Btn, Card, Empty } from '../ui.tsx';
import { FrameAnnotator } from '../components/FrameAnnotator.tsx';
import type { ReviewDecision, ReviewDecisionKind, ReviewItem, ReviewQueue, ReviewStatus } from '../../../../packages/core/src/loop28/contracts.ts';
import type { IpcMap } from '../../../../packages/core/src/ipc/contract.ts';

declare const __LION_REVIEW_DEV__: boolean;
const tabs: Record<ReviewStatus, string> = {
  PENDING: '待审核', APPROVED: '已采用', REJECTED: '已驳回', REVISION_REQUESTED: '待修改',
};
const actions: Record<ReviewDecisionKind, string> = { REQUEST_REVISION: '要求修改', APPROVE: '采用', REJECT: '驳回' };

export function ReviewCenter({ focusAssetId }: { focusAssetId?: string } = {}) {
  const app = useApp();
  const projectId = app.projectId;
  const [tab, setTab] = useState<ReviewStatus | 'all'>('all');
  const [items, setItems] = useState<readonly ReviewItem[]>([]);
  const [thumbs, setThumbs] = useState<Record<string,string>>({});
  const [products, setProducts] = useState<IpcMap['works:listProductSkus']['res']>([]);
  const [selected, setSelected] = useState(focusAssetId ?? '');
  const [decision, setDecision] = useState<ReviewDecisionKind | null>(null);
  const [message, setMessage] = useState('');
  const [reuse, setReuse] = useState(false);
  const [instructions, setInstructions] = useState(new Map<string, string[]>());
  const grid = useRef<HTMLDivElement>(null);
  const [inspection,setInspection] = useState<{version:string;text:string}|null>(null);
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const [productChecked, checkProduct] = useState(false);
  const [motionChecked, checkMotion] = useState(false);
  const [tick, refresh] = useState(0);
  const [annotate, setAnnotate] = useState(false);
  const player = useRef<HTMLVideoElement>(null);
  const resume = useRef<{assetId:string; version:string; time:number} | null>(null);
  const submission = useRef<{body:string; requestId:string} | null>(null);
  const [atMs,setAtMs] = useState<number|null>(null);
  const voice = useLocalDictation(app.lang, text => setMessage(previous => [previous,text].filter(Boolean).join(' ').slice(0,2000)),
    () => setNotice('这次没有听清，请直接输入修改要求。'));

  useEffect(() => {
    if (!projectId) return;
    let current = true;
    void Promise.all([call<ReviewQueue>('review:list', { projectId, deliveryOnly: true }),
      call<IpcMap['works:listProductSkus']['res']>('works:listProductSkus', { projectId }),
      call<IpcMap['works:listCorrections']['res']>('works:listCorrections', { projectId })]).then(([queue, skus, corrections]) => {
      if (!current) return;
      setItems(queue.items);
      setProducts(skus);
      const found = new Map<string, string[]>();
      const versions = new Map(queue.items.map(work => [work.assetId,work.reviewVersion]));
      for (const correction of corrections) {
        if (correction.targetKind !== 'WORK_REVISION' || !correction.reason || correction.projectId !== projectId) continue;
        const evidence = correction.before as {reviewVersion?:string; atMs?:number} | null;
        if (!evidence?.reviewVersion || evidence.reviewVersion !== versions.get(correction.targetId)) continue;
        const lines = found.get(correction.targetId) ?? [];
        const at = evidence.atMs;
        const marker = typeof at === 'number' && Number.isSafeInteger(at) && at >= 0 ? `[${at / 1000} 秒] ` : '';
        lines.push(marker + correction.reason);
        found.set(correction.targetId, lines);
      }
      // Works returns the newest feedback first. Preserve each distinct decision.
      for (const lines of found.values()) lines.reverse();
      setInstructions(found);
      setThumbs({});
    }).catch(() => { if (current) setNotice('暂时无法读取作品。'); });
    return () => { current = false; };
  }, [projectId, tick]);

  useEffect(() => { setItems([]); setThumbs({}); setDecision(null); setMessage(''); setAtMs(null); }, [projectId]);
  useEffect(() => { if (focusAssetId) { setSelected(focusAssetId); setTab('all'); } }, [focusAssetId]);

  const item = items.find(value => value.assetId === selected);
  const lines = item && instructions.get(item.assetId);
  // Resolve media only for visible cards and the selected detail. A tab change
  // or queue refresh invalidates late replies from the previous view.
  useEffect(() => {
    const element = grid.current;
    if (!element || !items.length) return;
    let current = true;
    const requested = new Set<string>();
    function load(id: string) {
      if (requested.has(id) || Object.hasOwn(thumbs,id)) return;
      requested.add(id);
      void call<{absPath:string}>('asset:abs', {assetId:id}).then(({absPath}) => {
        if (!current) return;
        const url = new URL('file:///');
        url.pathname = absPath.replace(/\\/g,'/').replace(/%/g,'%25');
        setThumbs(previous => ({...previous, [id]:url.href}));
      }).catch(() => { requested.delete(id); });
    }
    if (item && item.projectId === projectId) load(item.assetId);
    const observer = new IntersectionObserver(entries => {
      if (!current) return;
      for (const entry of entries) {
        const id = (entry.target as HTMLElement).dataset.workAsset;
        if (entry.isIntersecting && id) {
          observer.unobserve(entry.target);
          load(id);
        }
      }
    }, {rootMargin:'160px'});
    element.querySelectorAll('[data-work-asset]').forEach(card => observer.observe(card));
    return () => { current = false; observer.disconnect(); };
  }, [items, item, tab, projectId]);

  const knownSku = products.find(sku => sku.skuId === item?.productId);
  const source = item && thumbs[item.assetId];
  const video = item?.assetType.toLowerCase() === 'video';
  const manual = decision === 'APPROVE' && item?.localReviewDigest;
  useEffect(() => { checkProduct(false); checkMotion(false); }, [decision, selected, item?.localReviewDigest, item?.reviewVersion]);

  useEffect(() => {
    resume.current = null;
    submission.current = null;
    setDecision(null); setMessage(''); setAtMs(null); setReuse(false);
  }, [selected, item?.reviewVersion]);

  async function saveDecision() {
    if (!item || !item.reviewVersion || !decision || (item.reviewStatus !== 'PENDING' &&
      !(item.reviewStatus === 'REVISION_REQUESTED' && decision === 'REQUEST_REVISION')) || (decision === 'APPROVE' && item.identityBlocked) || !message.trim() || busy || (manual && (!productChecked || !motionChecked))) return;
    setBusy(true);
    const submittedPlayer = player.current;
    const instruction = message.trim();
    try {
      const input: ReviewDecision = { reviewId:item.reviewId, assetId:item.assetId, decision, reason:instruction,
        ...(item.reviewVersion ? {reviewVersion:item.reviewVersion} : {}),
        ...(manual ? {localReview:{digest:manual,productChecked,motionChecked}} : {}),
        correction: decision === 'REQUEST_REVISION' ? instruction : null, actorId:'', createdAt: new Date().toISOString(),
        reuseForSku: decision === 'REQUEST_REVISION' && reuse, ...(atMs !== null && decision === 'REQUEST_REVISION' ? {atMs} : {}) };
      const body = JSON.stringify({...input,createdAt:undefined});
      if (submission.current?.body !== body) submission.current = {body, requestId:crypto.randomUUID()};
      const result = await call<IpcMap['review:decide']['res']>('review:decide',
        {...input,requestId:submission.current.requestId});
      if (!result.ok) { setNotice(result.error ?? '审核没有保存。'); return; }
      submission.current = null;
      setNotice(`${actions[decision]}已记录。`);
      setDecision(null); setMessage(''); setReuse(false);
      // Wait for Works to return the committed feedback before allowing handoff.
      setInstructions(new Map());
      const media = player.current;
      if (media && media === submittedPlayer && decision === 'REQUEST_REVISION') {
        resume.current = {assetId:item.assetId, version:item.reviewVersion, time:media.currentTime};
      }
      refresh(value => value+1);
    } catch (error) { setNotice(error instanceof Error && error.message.includes('商品一致性') ? '商品一致性审核未通过，请先修改。' : '暂时无法保存此决定。请核对商品档案及当前权限。'); }
    finally { setBusy(false); }
  }

  function open(assetId: string) { setSelected(assetId); setDecision(null); setMessage(''); setReuse(false); setAnnotate(false); setNotice(''); }

  if (!projectId) return <Card title="作品库"><Empty>先打开一项工作，再查看它关联的作品。</Empty><Btn onClick={() => app.goto('projects')}>打开我的工作</Btn></Card>;
  return <div className="page-stack loop05-works">
    <Card title="作品库" right={<Btn onClick={() => refresh(value => value+1)}>刷新</Btn>}>
      <div className="rv-tabs" role="tablist" aria-label="作品状态">
        <button role="tab" aria-selected={tab === 'all'} className={`rv-tab ${tab === 'all' ? 'active' : ''}`} onClick={() => setTab('all')}>全部</button>
        {Object.entries(tabs).map(([key,label]) => <button key={key} role="tab" aria-selected={tab === key} className={`rv-tab ${tab === key ? 'active' : ''}`} onClick={() => setTab(key as ReviewStatus)}>{label}</button>)}
      </div>
      {!items.some(work => tab === 'all' || work.reviewStatus === tab) && <Empty>当前工作没有符合该状态的作品。</Empty>}
      <div ref={grid} className="loop05-work-grid">{items.filter(work => tab === 'all' || work.reviewStatus === tab).map(work => <button type="button" key={work.assetId}
        data-work-asset={work.assetId} aria-pressed={selected === work.assetId} onClick={() => open(work.assetId)}>
        {thumbs[work.assetId] ? (work.assetType === 'video' ? <video src={`${thumbs[work.assetId]}#t=0.12`} muted preload="metadata" /> : <img src={thumbs[work.assetId]} loading="lazy" alt="" />) : <span className="loop05-image-empty">预览待加载</span>}
        <strong>{work.label} · {products.find(sku => sku.skuId === work.productId)?.name ?? '本项目'}</strong>
        <small>{work.version ? '时间线 ' + work.version + ' · ' : ''}{tabs[work.reviewStatus]} · {new Date(work.createdAt).toLocaleDateString()}</small>
        {work.identityBlocked && work.reviewStatus === 'PENDING' && <small>需复核，暂不可采用</small>}
      </button>)}</div>
    </Card>
    {item && <Card title={knownSku ? `${knownSku.name} · ${item.label}` : item.label} right={<Badge kind="info">{tabs[item.reviewStatus]}</Badge>}>
      <div className="loop05-review-detail">
        <div className="loop05-review-preview">{source ? video ? <video ref={player} key={source + item.reviewVersion} src={source} controls preload="metadata"
          onLoadedMetadata={event => {
            const saved = resume.current;
            resume.current = null;
            if (saved && saved.assetId === item.assetId && saved.version === item.reviewVersion) {
              event.currentTarget.currentTime = saved.time;
            }
          }}
          onError={() => setNotice('找不到可播放的成片，请恢复本版文件或退回修改。')} /> : <img src={source} alt={knownSku?.name ?? item.label} /> : <Empty>预览文件暂不可用。</Empty>}</div>
        <div>
          <dl className="loop05-facts"><dt>关联商品</dt><dd>{knownSku?.name ?? '尚未确认'}</dd>
            <dt>版本</dt><dd>{item.version ? `版本 ${item.version} · ` : ''}{new Date(item.createdAt).toLocaleString()}</dd>
            <dt>实际费用</dt><dd>{item.costCny == null ? '暂无可核实的费用' : `¥${item.costCny.toFixed(2)}`}</dd>
            <dt>质量提醒</dt><dd>{item.qualityIssue || '查看预览并核对商品外观、文字及画面。商业导出另需通过交付检查。'}</dd>
            {item.fidelity && <>
              <dt>剧情动作</dt><dd>{item.fidelity.creativeStatus==='FAIL' ? '未通过，缺少动作 '+(item.fidelity.missingActions??[]).join('、') : item.fidelity.creativeStatus==='PASS'?'已核对实际动作':item.fidelity.creativeProvenanceVerified ? '来源与顺序已核对，实际动作待审' : '待核对'}</dd>
              <dt>技术质量</dt><dd>{item.fidelity.technicalStatus==='PASS'?'技术检查通过':item.fidelity.technicalStatus==='FAIL'?'未通过':'待复核'}</dd>
              <dt>人工决定</dt><dd>{item.reviewStatus === 'REVISION_REQUESTED' ? '已要求修改' : item.fidelity.humanStatus==='REJECT'?'已退回，需返工':item.fidelity.humanStatus==='APPROVE'?'用户已认可':'待确认'}</dd>
              <dt>商品一致性</dt><dd>{item.fidelity.productStatus === 'IDENTITY_VERIFIED' ? '已核对' :
                item.fidelity.productStatus === 'PRODUCT_IDENTITY_FAIL' ? '未通过' : '待核对'}</dd>
            </>}
          </dl>
          <div className="row">
            {(Object.keys(actions) as ReviewDecisionKind[]).filter(kind => item.reviewStatus === 'PENDING' ||
              (item.reviewStatus === 'REVISION_REQUESTED' && kind === 'REQUEST_REVISION')).map(kind => <Btn key={kind} disabled={busy || (kind === 'APPROVE' && !!item.identityBlocked)}
              onClick={() => { submission.current = null; setDecision(kind); setMessage(''); setReuse(false); setAtMs(player.current && player.current.currentTime > 0 ? Math.round(player.current.currentTime*1000) : null); }}>{actions[kind]}</Btn>)}
            {video && !item.identityBlocked && !item.localReviewDigest && item.reviewStatus === 'APPROVED' && <Btn onClick={() => app.goto('qa', {assetId:item.assetId})}>导出</Btn>}
            {typeof __LION_REVIEW_DEV__!=='undefined' && __LION_REVIEW_DEV__ && item.localReviewDigest && item.reviewVersion && !item.identityBlocked &&
              <Btn disabled={busy} onClick={async () => {
                const version=item.reviewVersion!;
                setBusy(true);
                setInspection({version,text:'正在核对本版文件和素材来源…'});
                try {
                  const result=await call<IpcMap['review:inspectCut']['res']>('review:inspectCut',
                    {projectId:item.projectId,assetId:item.assetId,reviewVersion:version});
                  setInspection({version,text:result.summary+' · 预估 $'+result.estimatedUsd.toFixed(6)});
                } catch {
                  setInspection({version,text:'未取得完整回执，请检查授权和任务记录。未切换模型。'});
                } finally { setBusy(false); }
              }}>Astra 复核审片参数</Btn>}
            {inspection && inspection.version===item.reviewVersion && <p role="status">{inspection.text}</p>}
            <Btn onClick={() => app.goto(video ? 'timeline' : 'visual', {assetId:item.assetId})}>专业编辑</Btn>
            {app.studioMode && source && <Btn onClick={() => setAnnotate(value => !value)}>{annotate ? '关闭镜头标记' : '标记镜头问题'}</Btn>}
          </div>
          {item.reviewStatus === 'REVISION_REQUESTED' && lines && <>
            <details open={lines.length <= 3}>
              <summary>本版修改要求（{lines.length} 条）</summary>
              <ol>{lines.map((line,index) => <li key={index} style={{overflowWrap:'anywhere',whiteSpace:'pre-wrap'}}>{line}</li>)}</ol>
            </details>
            <Btn kind="primary" disabled={busy || !!decision} onClick={() => app.prepareWork(
              `本次作品需要修改：\n${lines.map((line,index) => `${index + 1}. ${line}`).join('\n')}\n保留未受影响的合格素材。`
            )}>带修改要求返回工作台</Btn>
          </>}
          {decision && <form className="loop05-feedback" onSubmit={event => { event.preventDefault(); void saveDecision(); }}>
            {manual && <>
              <label className="checkline"><input type="checkbox" checked={productChecked} onChange={e=>checkProduct(e.target.checked)} />已对照实物核对商品外观、结构和部件数量</label>
              <label className="checkline"><input type="checkbox" checked={motionChecked} onChange={e=>checkMotion(e.target.checked)} />已完整观看，确认动作、接触和镜头衔接正确</label>
            </>}
            <label>{decision === 'REQUEST_REVISION' ? '希望改哪里？' : '请说明你的决定'}<textarea aria-label="作品意见" value={message} maxLength={2000} rows={3} onChange={event => setMessage(event.target.value)} /></label>
            {decision === 'REQUEST_REVISION' && atMs !== null && <label className="checkline"><input type="checkbox" checked onChange={()=>setAtMs(null)} />关联播放位置 {(atMs/1000).toFixed(1)} 秒</label>}
            {decision === 'REQUEST_REVISION' && knownSku?.verified && <label className="checkline"><input type="checkbox" checked={reuse} onChange={event => setReuse(event.target.checked)} />保存为该商品以后使用的规则</label>}
            <div className="row">
              {decision === 'REQUEST_REVISION' && <button type="button" className="btn" disabled={voice.state === 'opening' || voice.state === 'transcribing'} onClick={() => void voice.record()}>{voice.state === 'recording' ? '结束录音' : '用语音填写'}</button>}
              <button type="submit" className="btn primary" disabled={busy || !message.trim() || (!!manual && (!productChecked || !motionChecked))}>{`确认${actions[decision]}`}</button>
              <button type="button" className="btn ghost" onClick={() => { voice.cancel(); setDecision(null); }}>取消</button>
            </div>
          </form>}
        </div>
      </div>
      {annotate && source && <FrameAnnotator projectId={projectId} assetId={item.assetId} previewUrl={source} isVideo={video} />}
    </Card>}
    {notice && <p role="status">{notice}</p>}
  </div>;
}
