import { useEffect, useState } from 'react';
import { call } from '../api.ts';
import { useApp } from '../ctx.tsx';
import type { CommercialBudgetView, CommercialProviderView, CommercialReferenceReview } from '../../../../packages/core/src/ipc/contract.ts';

export function CommercialOrderPanel({ projectId, hasExactVideo }: { projectId: string; hasExactVideo: boolean }) {
  const app = useApp();
  const [budget, setBudget] = useState<CommercialBudgetView | null>(null);
  const [provider, setProvider] = useState<CommercialProviderView | null>(null);
  const [reference,setReference]=useState<CommercialReferenceReview|null>(null);
  const [quote,setQuote]=useState({model:'',duration:5,resolution:'720P',aspectRatio:'9:16',maxCny:'',source:''});
  const [amount, setAmount] = useState('100.00');
  const [photos, setPhotos] = useState(false);
  const [original, setOriginal] = useState(false);
  const [pending, setPending] = useState(false);
  const [note, setNote] = useState('');
  const t = (cn:string, en:string) => app.lang === 'zh' ? cn : en;
  useEffect(() => {
    let current = true;
    setBudget(null);setProvider(null);setNote('');
    setQuote({model:'',duration:5,resolution:'720P',aspectRatio:'9:16',maxCny:'',source:''});
    const refresh = () => void call<CommercialBudgetView>('commercial:budget',{projectId})
      .then(value => { if (current) setBudget(value); }).catch(() => undefined);
    void call<CommercialBudgetView>('commercial:importExternalAuthorization',{projectId})
      .catch(() => undefined).finally(refresh);
    void call<CommercialReferenceReview|null>('commercial:readReference',{projectId}).then(value=>{if(current)setReference(value);}).catch(()=>undefined);
    const timer = setInterval(refresh,5000);
    return () => { current = false; clearInterval(timer); };
  }, [projectId]);
  const money = (value: number | null | undefined) => typeof value === 'number' ? '¥' + value.toFixed(2) : '—';
  async function checkProvider() {
    setPending(true);
    setNote('');
    try { setProvider(await call<CommercialProviderView>('commercial:checkProvider',{projectId})); }
    catch { setNote(t('未能检查服务，请稍后重试。','Service check failed. Please retry.')); }
    finally { setPending(false); }
  }
  async function recordQuote() {
    setPending(true);
    try {
      const result=await call<{saved:boolean;expiresAt:string|null}>('commercial:recordQuote',{projectId,...quote});
      setNote(result.saved&&result.expiresAt?t('已核实，报价有效至 ','Valid until ')+new Date(result.expiresAt).toLocaleTimeString():t('未保存报价','Not saved'));
    }catch{setNote(t('无法保存，请检查账户、型号、凭证编号和费用上限。','Check the account, model, reference and maximum charge.'));}
    finally{setPending(false);}
  }
  async function authorize() {
    setPending(true);
    setNote('');
    try {
      const result = await call<CommercialBudgetView>('commercial:authorize',{
        projectId, amountCny:amount, cloudProductPhotosAuthorized:photos, originalWithoutExactReferenceAuthorized:original,
      });
      if (result.approvedAt && result.approvedAt !== budget?.approvedAt) setNote(t('已记录订单预算。视频服务及价格需要通过检查后才能生成。','Order cap saved. Service and pricing checks still apply.'));
      setBudget(result);
    } catch (error) {
      const text = error instanceof Error ? error.message : '';
      setNote(/预算|结算/.test(text) && app.lang === 'zh' ? text.replace(/^.*Error: /, '') :
        t('请使用有权限的账户，输入有效的人民币预算。','Use an authorized account and enter a valid CNY cap.'));
    } finally { setPending(false); }
  }
  async function reviewReference() {
    setPending(true);setNote('');
    try {setReference(await call<CommercialReferenceReview>('commercial:reviewReference',{projectId}));}
    catch {setNote(t('当前订单没有可继续核对的公开参考。','No public reference is available for this order.'));}
    finally {setPending(false);}
  }
  return <section className="living-budget" aria-label={t('制作授权与费用','Production authorization and costs')}>
    <header><strong>{t('制作授权与费用','Production authorization and costs')}</strong>
      <span>{budget?.approvedAt ? t('已记录预算','Cap recorded') : t('等待预算确认','Budget confirmation needed')}</span></header>
    <dl>
      <div><dt>{t('已授权','Authorized')}</dt><dd>{money(budget?.authorizedCny)}</dd></div>
      <div><dt>{t('预留（含估算）','Reserved incl. estimates')}</dt><dd>{money(budget?.reservedCny)}</dd></div>
      <div><dt>{t('实际费用','Settled')}</dt><dd>{money(budget?.spentCny)}</dd></div>
      <div><dt>{t('可用余额','Remaining')}</dt><dd>{money(budget?.remainingCny)}</dd></div>
    </dl>
    <p>{provider?.blocker ?? t('制作前需核对视频服务和最高费用，当前可先查看方案。','Check the video service and maximum charge before production.')}</p>
    {provider?.authorized && provider.accountModels.length > 0 && <p>{provider.serviceLabel ? provider.serviceLabel + ' · ' : ''}{t('账户可见模型','Account models')}{' '}{provider.accountModels.join(' · ')}</p>}
    {provider?.authorized && provider.accountModels.length>0 && <details>
      <summary>{t('登记已核实的服务商报价','Record a verified provider quote')}</summary>
      <div className="living-budget-form">
        <p>{t('适用于单张原图输入，含生成音频。请按当前账户报价单填写，不能使用历史估算。','One image, including generated audio. Use a current account quote only.')}</p>
        <label>{t('视频模型','Model')} <select value={quote.model} onChange={e=>setQuote({...quote,model:e.target.value})}><option value="">—</option>{provider.accountModels.map(m=><option key={m}>{m}</option>)}</select></label>
        <label>{t('秒数','Seconds')} <input type="number" min="4" max="15" value={quote.duration} onChange={e=>setQuote({...quote,duration:Number(e.target.value)})}/></label>
        <label>{t('清晰度','Resolution')} <select value={quote.resolution} onChange={e=>setQuote({...quote,resolution:e.target.value})}>{['480P','720P','1080P'].map(r=><option key={r}>{r}</option>)}</select></label>
        <label>{t('画幅','Aspect ratio')} <select value={quote.aspectRatio} onChange={e=>setQuote({...quote,aspectRatio:e.target.value})}>{['9:16','16:9','1:1'].map(r=><option key={r}>{r}</option>)}</select></label>
        <label>{t('单次最高费用（元）','Maximum CNY per request')} <input inputMode="decimal" value={quote.maxCny} onChange={e=>setQuote({...quote,maxCny:e.target.value})}/></label>
        <label>{t('报价凭证编号（请勿输入密钥）','Quote ID, never an API key')} <input value={quote.source} maxLength={100} onChange={e=>setQuote({...quote,source:e.target.value})}/></label>
        <button type="button" disabled={pending||!quote.model||!quote.source||!quote.maxCny} onClick={()=>void recordQuote()}>{t('复核并登记','Review and record')}</button>
      </div>
    </details>}
    {budget?.unsettled && <p>{budget.pendingCount} · {budget.unbounded ? t('费用上限未核实，新增付费已暂停。预留不代表结算。','Unverified cost limit. Paid work paused. Reservations are not charges.') : t('已预留待结算费用，可用余额已扣除预留。','Pending charges are reserved against your balance.')}</p>}
    <div className="living-budget-actions">
      <button type="button" disabled={pending} onClick={() => void checkProvider()}>{t('检查视频服务','Check video service')}</button>
      <button type="button" onClick={() => app.goto('settings',{provider:'seedance',projectId})}>{t('连接视频服务','Connect video service')}</button>
      <button type="button" onClick={() => app.goto('products')}>{t('核对本品原图','Review product photos')}</button>
      {!hasExactVideo && <button type="button" disabled={pending||!!reference?.sources.length}
        onClick={()=>void reviewReference()}>{t('补查官方播放器和品牌来源','Check the public player and brand sources')}</button>}
    </div>
    {!!reference?.sources.length && <details><summary>{t('公开参考补查记录','Public reference checks')}{' · '}{reference.sources.length}</summary>
      {reference.sources.map((item,index)=><p key={index}>{item.title || item.url}{' · '}
        {item.hasMediaMetadata?t('有播放器线索','Player metadata found'):t('网页访问记录','Page access recorded')}</p>)}
      <p>{t('此记录仅供参考。实际视频内容和使用授权仍待确认。','This records public sources. Video content and usage rights remain unconfirmed.')}</p>
    </details>}
    <details>
      <summary>{budget?.approvedAt ? t('查看或调整预算','Review or change budget') : t('确认订单预算','Confirm the order budget')}</summary>
      <div className="living-budget-form">
        <label>{t('预算上限（人民币）','Budget cap (CNY)')} <input aria-label={t('预算上限（人民币）','Budget cap (CNY)')} inputMode="decimal" maxLength={10} value={amount} onChange={event=>setAmount(event.target.value)} /></label>
        <label><input type="checkbox" checked={photos} onChange={event=>setPhotos(event.target.checked)} /> {t('我有权让该视频服务处理本品原图','I authorize this video service to process the product originals')}</label>
        {!hasExactVideo && <label><input type="checkbox" checked={original} onChange={event=>setOriginal(event.target.checked)} /> {t('缺少指定原片时，允许基于本品图和公开参考原创','Allow original production based on product photos and public references if the exact original is unavailable')}</label>}
        <button type="button" disabled={pending || !budget || budget.unsettled} onClick={() => void authorize()}>{t('审核金额和授权范围','Review amount and permissions')}</button>
      </div>
    </details>
    {note && <p role="status">{note}</p>}
  </section>;
}
