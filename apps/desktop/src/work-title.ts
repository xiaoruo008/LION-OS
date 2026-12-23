export function workTitle(name: string, lang: 'zh'|'en') {
  const line = name.trim().split(/[。\r\n!?！？]/,1)[0]?.trim() ?? '';
  if (lang==='zh') {
    const short = line.replace(/^(?:这是|请|帮我|我想要?)(?:一个|一项|一条)?(?:真实)?(?:客户的)?/, '')
      .replace(/(?:制作|订单|任务)$/,'').trim();
    return (short || line || '当前工作').slice(0,24);
  }
  return (line.replace(/^(?:please\s+|i would like\s+|this is\s+)/i,'') || 'Current work').slice(0,65);
}
