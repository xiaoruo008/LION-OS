import type {WorksRepo} from './works-repo.ts';
export function capcutPreflight(repo:WorksRepo,project:string,sku:string,expectedShots:number) {
  const rows=repo.listGenerationRequests(project).filter(r=>r.state==='SUCCEEDED'&&r.providerTaskId&&
    ['IMAGE_GENERATION','VIDEO_SHOT_GENERATION'].includes(r.kind)).map(r=>JSON.parse(r.paramsJson)).filter(p=>p.skuId===sku);
  const frames=new Set<string>(),videos=new Set<string>();
  for(const p of rows){
    if(!p.outputAssetId||p.qaVerdict!=='PASS'||p.lineageVerified!==true)continue;
    const a=repo.getAsset(p.outputAssetId);
    if(a?.kind==='image'&&a.role==='AI_IMAGE'&&a.projectId===project&&a.skuId===sku)frames.add(a.assetId);
  }
  for(const p of rows){
    if(!p.assetId||!frames.has(p.imageAssetId)||p.identityStatus!=='IDENTITY_VERIFIED')continue;
    const a=repo.getAsset(p.assetId);
    if(a?.kind==='video'&&a.projectId===project&&a.skuId===sku&&a.durationMs)videos.add(a.digest);
  }
  return {ok:true,operation:'CAPCUT_SOURCE_INVENTORY',expectedShots,sceneFrames:frames.size,
    distinctCandidateVideos:videos.size,editAuthorized:false,
    state:!expectedShots?'REFERENCE_REQUIRED':!frames.size?'KEYFRAMES_REQUIRED':!videos.size?'DYNAMIC_MEDIA_REQUIRED':'ACTION_REVIEW_REQUIRED'};
}
