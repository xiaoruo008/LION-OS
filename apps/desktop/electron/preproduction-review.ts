import type { PreproductionEvidence } from '../../../packages/core/src/ipc/contract.ts';

const unsupportedClaim = /\d\s*(?:["″%°]|厘米|毫米|米宽|米长|公斤|度|元|块钱|英尺|英寸|千克|cm\b|mm\b|inches\b|lbs?\b|kg\b|degrees?\b|\$)|[¥￥＄$]|承重|额定|全地形|零风险|无滑动|防撞|黑色塑料|铝合金|防滑|确保稳固|(?:[一二三四五六\d]|两)\s*(?:折叠段|段折叠|段式|折)|老年犬友好|全犬种|床边|沙发|防水|保证安全|稳定性|无需[^。]{0,24}授权|无需[^。]{0,24}采购|可直接使用竞品|guarantee|rated for|all[- ]terrain|non[- ]slip|made of|no license/i;

const unsupportedRightsClaim = /无需[^。]{0,24}素材|无(?:版权|隐私)风险|无版权或隐私风险|no copyright risk/i;
const unsupportedPhysicalClaim = /金属(?:面板|框架|踏面|支架)|(?:车辆|汽车|货车|车轮)[^。]{0,18}(?:驶上|开上|压在)[^。]{0,24}(?:坡道|梯|产品)|(?:坡道|爬梯|产品)[^。]{0,20}(?:承载|支撑)[^。]{0,8}(?:汽车|车辆)/i;

export function reviewPreproduction(text:string, evidence:PreproductionEvidence) {
  let proposal: Record<string,unknown> = {};
  try {
    const candidate:unknown=JSON.parse(text.trim().replace(/^```(?:json)?\s*|\s*```$/g,''));
    if(candidate && typeof candidate==='object' && !Array.isArray(candidate)) proposal=candidate as Record<string,unknown>;
  } catch { /* Keep the original receipt in Works. */ }
  let excluded=0;
  const collect=(value:unknown,max:number) => {
    const entries=Array.isArray(value)?value:(typeof value==='string'?value.split(/(?<=[。！？])|\n/):[]);
    return entries.flatMap(line=>{
      if(typeof line!=='string'||!line.trim())return [];
      if(unsupportedClaim.test(line) || unsupportedRightsClaim.test(line) || unsupportedPhysicalClaim.test(line) ||
        (!evidence.referenceMediaAnalyzed && /参考(?:片|视频|镜头).*(?:一致|采用|复用|照搬|比对|结构|节奏)/.test(line))){excluded++;return [];}
      return [line.trim().slice(0,500)];
    }).slice(0,max);
  };
  const cleaned={
    productFacts:`已观察 ${evidence.productImages.filter(photo=>photo.observation).length} 张客户原图。逐图证据可在「我的商品」核对。`,
    unconfirmed:'折叠段数、首尾接触结构、材质、尺寸、承重及使用条件待按本品原图和文件核对。图片上的营销标注不作为已验证参数。',
    referenceFinding:evidence.referenceMediaAnalyzed?'已取得实际视频分析记录。':'参考片的镜头、动作、字幕、口播、音乐和节奏均待分析。',
    creative:collect(proposal.creative,5).join(''), shots:collect(proposal.shots,12),
    salesLogic:collect(proposal.salesLogic,4).join(' '),
    script:collect(proposal.script,6).join(' '),
    assetPlan:collect(proposal.assetPlan,4).join(' ') || '需要本品实拍素材及声音方案。参考片仅用于研究。',
    qualityChecks:collect(proposal.qualityChecks,8),
    budget:'外部制作费用待报价。可以先评估经授权的实拍素材与本地剪辑路线；正式制作需要确认范围及预算。',
    nextDecision:'先核对本品事实，补齐参考视频，再决定方案与预算。',
  };
  return { text:JSON.stringify(cleaned), review:{proposedShots:cleaned.shots.length,excludedUnconfirmedEntries:excluded,referencePending:!evidence.referenceMediaAnalyzed} };
}
