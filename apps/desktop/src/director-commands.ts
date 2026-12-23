// Only normalize a complete dictation. The customer can edit it before sending.
export function directorDictation(phrase:string){
  return phrase.replace(/^(\s*(?:帮我)?交给)建硬([。！]?\s*)$/u,'$1剪映$2');
}
export function directorCommand(phrase:string){
  const s=phrase.trim().replace(/[。！]$/u,'');
  if(/^(?:帮我)?交给(?:剪映|CapCut)$/i.test(s))return 'draft';
  if(s==='撤销')return 'previous';
  if(s==='继续刚才的工作'||s==='打开上一次的广告')return 'latest';
  if(s==='记住这个商品结构')return 'evidence';
  return undefined;
}
export function selectedFilm(versions:readonly number[],selected:number,older=false){
  const i=versions.indexOf(selected);
  return versions[(i<0?0:i)+(older?1:0)];
}
