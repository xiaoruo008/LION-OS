import type { WorksRepo } from './works-repo.ts';
import type { WorksDb } from './works-db.ts';
import { randomUUID } from 'node:crypto';

type Exclusion = { digest:string; fromMs:number; toMs:number; reason:string; state:string };
function record(x:unknown):Record<string,unknown>{
  return x && typeof x==='object' ? x as Record<string,unknown> : {};
}
const hash=(v:unknown)=>String(v??'').replace(/^sha256-/,'');
const session=(pid:string)=>'creation:'+pid;
// Rights are a project-specific decision, never a property of the file extension or a copied memory.
export function licensedClips(repo:WorksRepo,pid:string,sku:string|null){
  const workspace=repo.getProject(pid)?.workspaceId;
  const allowed=new Set<string>(),seen=new Set<string>();
  if(!sku||!workspace)return allowed;
  for(const c of repo.listCorrections(pid)){
    if(c.targetKind!=='MEDIA_LICENSE'||seen.has(c.targetId))continue;
    const body=record(c.after),m=record(body.__lionLearning);
    if(m.skuId!==sku||m.workspaceId!==workspace)continue;
    seen.add(c.targetId);
    const asset=repo.getAsset(c.targetId);
    if(m.source==='OWNER_DIRECTIVE'&&m.status==='CONFIRMED'&&body.use==='COMMERCIAL_EDIT_LOCAL'&&
       /^[0-9a-f]{64}$/.test(String(body.evidence))&&asset?.projectId===pid&&asset.skuId===sku&&
       asset.role==='MOTION_REFERENCE'&&asset.kind==='video'&&hash(asset.digest)===body.sha256)allowed.add(asset.assetId);
  }
  return allowed;
}
export function restrictions(repo:WorksRepo,pid:string,sku:string|null){
  const allowed=licensedClips(repo,pid,sku);
  const rules:Exclusion[]=[];
  const hold=(digest:unknown,reason:string,state:string,from=0,to=Number.MAX_SAFE_INTEGER)=>{
    if(/^[a-f0-9]{64}$/.test(hash(digest)))rules.push({digest:hash(digest),fromMs:from,toMs:to,state,reason});
  };
  for(const a of repo.listAssets(pid)){
    if(!allowed.has(a.assetId)&&['MOTION_REFERENCE','BENCHMARK'].includes(a.role??''))hold(a.digest,'仅供学习，不能剪入作品','REFERENCE');
    if(a.role==='AI_SHOT' && a.kind==='video' && repo.listGenerationRequests(pid).some(j=>j.state==='NEEDS_REVIEW'&&a.relPath===j.requestId+'.mp4'))hold(a.digest,'需单独审核动作与商品','REVIEW');
  }
  for(const c of repo.listCorrections(pid)){
    const a=record(c.after), m=record(a.__lionLearning);
    if(m.source==='TEST_SIMULATED'&&process.env.LION_TEST_FEEDBACK!=='1')continue;
    if((sku&&m.skuId&&sku!==m.skuId)||['REVOKED','INACTIVE','DISABLED'].includes(String(m.status)))continue;
    if(c.targetKind==='EXPORT_DECISION' && a.verdict==='REJECTED')hold(a.sha256,c.reason??'已否决','REJECTED');
    if(c.targetKind==='SHOT_REVIEW' && ['REVIEW','REJECTED'].includes(String(a.verdict))){
      const source=repo.getAsset(c.targetId);
      if(source?.projectId===pid && hash(source.digest)===hash(a.sha256))
        hold(a.sha256,c.reason??'需复核',String(a.verdict),Number(a.fromMs)||0,Number(a.toMs)||undefined);
    }
    if(c.targetKind==='PRODUCT_CONSTRAINT' && Array.isArray(a.affected))for(const item of a.affected){
      const b=record(item);
      if(b.status==='REJECTED'||b.status==='REVIEW')
        hold(b.sha256,String(b.why),b.status,Number(b.fromMs)||0,Number(b.toMs)||undefined);
    }
  }
  return rules.sort((a,b)=>Number(b.state==='REJECTED')-Number(a.state==='REJECTED'));
}
export function checkSelections(db:WorksDb,repo:WorksRepo,pid:string,sku:string|null,clips:readonly {sha256:string;inMs:number;durationMs:number}[]){
  const rules=restrictions(repo,pid,sku);
  if(!rules.length)return;
  for(const clip of clips){
    const digest=hash(clip.sha256);
    const stop=rules.find(r=>r.digest===digest && clip.inMs<r.toMs && clip.inMs+clip.durationMs>r.fromMs);
    if(stop)throw Error('请换镜头。'+stop.reason);
    const parents=db.raw.prepare("WITH RECURSIVE tree(id) AS (SELECT asset_id FROM asset WHERE project_id=? AND (digest=? OR digest=?) UNION SELECT l.parent_asset_id FROM asset_lineage l JOIN tree t ON t.id=l.child_asset_id JOIN asset a ON l.parent_asset_id=a.asset_id WHERE a.project_id=? AND a.kind='video') SELECT a.digest FROM tree JOIN asset a ON a.asset_id=tree.id WHERE a.project_id=?").all(pid,digest,'sha256-'+digest,pid,pid) as {digest:string}[];
    if(parents.some(p=>hash(p.digest)!==digest&&rules.some(r=>r.digest===hash(p.digest))))throw Error('派生片段含受限来源，请先复核原镜头。');
  }
}

export function correctionKey(kind:string,id:string,after:Record<string,unknown>){
  const meta=record(after.__lionLearning);
  if(typeof meta.subject==='string'&&meta.subject!==kind)return meta.subject;
  if(kind==='PRODUCT_DETAIL')return kind+':'+hash(after.hash)+':'+String(after.angle??'');
  return kind==='PRODUCT_RULE'||kind==='PRODUCT_CONSTRAINT'?kind+':'+id:kind;
}

export function directorMemory(db:WorksDb,repo:WorksRepo,pid:string,sku:string){
  const ctx=creationReview(db,repo,pid,new Set(),sku);
  const rules=[...ctx.notes,...ctx.inherited].filter(n=>
    ['PRODUCT_RULE','PRODUCT_CONSTRAINT','PRODUCT_DETAIL','EXPORT_DECISION'].includes(n.kind)&&
    ['UI','CEO_EXTERNAL_CONVERSATION','OWNER_DIRECTIVE'].includes(n.from));
  return rules.flatMap(n=>{
    const row=db.raw.prepare('SELECT after_json FROM human_correction WHERE correction_id=?').get(n.id);
    if(!row)return [];
    const after=record(JSON.parse(String(row.after_json))),m=record(after.__lionLearning);
    if(n.from==='UI'?(!m.actorId||m.status!=='ACTIVE'):m.status!=='CONFIRMED')return [];
    if(n.kind==='EXPORT_DECISION'&&after.verdict!=='REJECTED')return [];
    return [{...n,subject:correctionKey(n.kind,n.id,after),text:(n.kind==='EXPORT_DECISION'?'Rejected output. Avoid: ':'')+n.text.slice(0,600)}];
  });
}

export function creationReview(db:WorksDb,repo:WorksRepo,pid:string,visited=new Set<string>(),requestedSku?:string):CreationContext{
  const project=repo.getProject(pid);
  if(!project)throw Error('找不到项目');
  const product=requestedSku?repo.getProductTruthBySku(pid,requestedSku):repo.getProductTruth(pid);
  const rules=restrictions(repo,pid,product?.skuId??null);
  const drafts=db.raw.prepare("SELECT x.asset_id id,x.export_id exportId,x.timeline_id timelineId,t.version_no version,x.digest,t.tracks_json tracks FROM final_export x JOIN timeline_version t ON x.timeline_id=t.timeline_id AND x.project_id=t.project_id JOIN asset a ON a.asset_id=x.asset_id AND a.digest=x.digest AND a.project_id=x.project_id WHERE x.project_id=? AND a.sku_id=? ORDER BY t.version_no DESC,x.export_id").all(pid,product?.skuId??null) as {id:string;exportId:string;timelineId:string;version:number;digest:string;tracks:string}[];
  const versions=drafts.map(({tracks,...v})=>({...v,clips:(JSON.parse(tracks) as {assetId:string;trackKind:string;startMs:number;inMs:number;durationMs:number}[]).filter(c=>c.trackKind==='video').map(c=>({...c,digest:repo.getAsset(c.assetId)?.digest}))}));
  const turns=db.raw.prepare("SELECT role,content FROM conversation_message WHERE project_id=? AND workspace_id=? AND session_id=? AND role IN ('assistant','user') ORDER BY rowid DESC LIMIT 80").all(pid,project.workspaceId,session(pid)).reverse();
  const subjects=new Set<string>();
  const notes=repo.listCorrections(pid).flatMap(c=>{
    const after=record(c.after),meta=record(after.__lionLearning);
    const test=meta.source==='TEST_SIMULATED'&&process.env.LION_TEST_FEEDBACK==='1'&&meta.status==='TEST_ONLY';
    if(!product || (meta.customerId??null)!==(project.customerId??null) || meta.workspaceId!==project.workspaceId || meta.skuId!==product.skuId)return [];
    // A later edit is authoritative for one view of one verified source only.
    if(c.targetKind==='PRODUCT_DETAIL'){
      const photo=repo.getAsset(c.targetId);
      if(!photo||photo.kind!=='image'||photo.role!=='PRODUCT_REFERENCE'||photo.projectId!==pid||photo.skuId!==product.skuId||after.assetId!==photo.assetId||
        hash(after.hash)!==hash(photo.digest)||after.fact!==c.reason)return [];
    }
    if(meta.source==='UI'&&meta.actorId&&['ACTIVE','REVOKED','SUPERSEDED','ARCHIVED'].includes(String(meta.status))){
      const subject=correctionKey(c.targetKind,c.correctionId,after);
      if(subjects.has(subject))return [];
      subjects.add(subject);
    }
    if((meta.expiresAt&&!(Date.parse(String(meta.expiresAt))>Date.now()))||(meta.workspaceId&&meta.workspaceId!==project.workspaceId)||!c.reason||meta.skuId!==product?.skuId||!test&&!['ACTIVE','CONFIRMED'].includes(String(meta.status)))return [];
    return [{id:c.correctionId,text:c.reason,kind:c.targetKind,at:c.createdAt,from:String(meta.source),
      ...(c.targetKind==='PRODUCT_DETAIL'&&typeof after.angle==='string'?{detail:{hash:hash(after.hash),angle:after.angle}}:{})}];
  });
  const inherited:typeof notes=[];
  visited.add(pid);
  const origin=record(product?.attributes.memoryOrigin);
  if(typeof origin.source==='string'&&!visited.has(origin.source)&&visited.size<=8&&Array.isArray(origin.notes)){
    const p=repo.getProject(origin.source);
    const trusted=repo.listCorrections(pid).some(c=>{
      const body=record(c.after),m=record(body.__lionLearning);
      return c.targetKind==='PRODUCT_CONSTRAINT'&&m.source==='INHERITED'&&m.status==='CONFIRMED'&&m.workspaceId===project.workspaceId&&
        (m.customerId??null)===(project.customerId??null)&&m.skuId===product?.skuId&&body.origin===origin.source;
    });
    const original=typeof origin.sku==='string'&&trusted&&p?.workspaceId===project.workspaceId&&p.customerId===project.customerId
      ?repo.getProductTruthBySku(origin.source,origin.sku):null;
    if(original&&product&&(original.skuCode??'').trim()===(product.skuCode??'').trim()&&trusted&&p?.workspaceId===project.workspaceId&&p.customerId===project.customerId&&p.status==='ACTIVE'&&
       typeof origin.sku==='string'){
      const parent=creationReview(db,repo,origin.source,visited,origin.sku);
      const ids=new Set(origin.notes.map(n=>record(n).id));
      inherited.push(...[...parent.notes,...parent.inherited].filter(n=>ids.has(n.id)&&n.from!=='INHERITED'&&
        (!n.detail||(!subjects.has('PRODUCT_DETAIL:'+n.detail.hash+':'+n.detail.angle)&&
          repo.listAssets(pid).some(a=>a.role==='PRODUCT_REFERENCE'&&a.skuId===product!.skuId&&hash(a.digest)===n.detail?.hash)))&&
        ['PRODUCT_RULE','PRODUCT_CONSTRAINT','PRODUCT_DETAIL'].includes(n.kind)));
    }
  }
  return {rules,versions,turns,notes,inherited,licensed:[...licensedClips(repo,pid,product?.skuId??null)]};
}
type CreationContext={rules:Exclusion[];versions:unknown[];turns:unknown[];notes:{id:string;text:string;kind:string;at:string;from:string;detail?:{hash:string;angle:string}}[];inherited:{id:string;text:string;kind:string;at:string;from:string;detail?:{hash:string;angle:string}}[];licensed:string[]};
export function rememberTurn(db:WorksDb,repo:WorksRepo,pid:string,input:string,answer:string){
  const project=repo.getProject(pid);
  if(!project||typeof input!=='string'||typeof answer!=='string'||!input.trim())throw Error('无有效对话。');
  const add=db.raw.prepare("INSERT INTO conversation_message(message_id,session_id,workspace_id,project_id,role,content,created_at) VALUES(?,?,?,?,?,?,?)");
  db.raw.exec('SAVEPOINT creation_turn');
  try{
    for(const [role,text] of [['user',input],['assistant',answer]] as const)if(text.trim())
      add.run(randomUUID(),session(pid),project.workspaceId,pid,role,text.slice(0,4000).replace(/\bsk-[\w-]{10,}/gi,'[已隐藏]').replace(/(https?:\/\/[^?\s]+)\?\S+/g,'$1'),db.now());
    db.raw.exec('RELEASE creation_turn');
  }catch(err){db.raw.exec('ROLLBACK TO creation_turn; RELEASE creation_turn');throw err}
  return {ok:true} as const;
}
