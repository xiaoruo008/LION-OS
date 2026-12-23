/** A model reply is a transport result, not evidence of media production. */
export function isCapabilityRefusal(text: string | null): boolean {
  if (!text) return false;
  return /(?:cannot|can['’]?t|unable to|do not|does not|don['’]?t|not able to|not support|no (?:video|media|editing))[^\n.]{0,180}(?:video|media|edit|render|creat|produc|generat|audio)|(?:无法|不能|不支持|没有)[^\n。]{0,60}(?:视频|剪辑|制作|生成|渲染|音频)/i.test(text);
}

export function verifiedVideoFinish(trace: readonly {tool:string;result:Record<string,unknown>}[], hasAsset: (id:string)=>boolean): boolean {
  return trace.some(step => step.tool === 'lion_video_finish' && typeof step.result.assetId === 'string' &&
    typeof step.result.exportId === 'string' && !!step.result.exportId && hasAsset(step.result.assetId));
}
