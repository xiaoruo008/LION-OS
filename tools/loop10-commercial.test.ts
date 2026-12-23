import assert from 'node:assert/strict';
import test from 'node:test';
import type { AnalysisRow, ProductTruthRow } from '../packages/core/src/ipc/contract.ts';
import type { WorksRepo } from '../apps/desktop/electron/works-repo.ts';
import { blueprintShotPrompt, saveCommercialBlueprint, verifyCreativeFidelity, wantsReferenceReplication } from '../apps/desktop/electron/commercial-blueprint.ts';
import { commercialCaption, commercialSubtitleStyle } from '../apps/desktop/electron/native-video-finalize.ts';
import { compileFinalPrompt } from '../apps/desktop/electron/generation-gate.ts';
import type { JudgeResult, MemoryBundle, ShotContract } from '../apps/desktop/electron/product-intelligence.ts';

test('the product blueprint ties each shot to the selected reference and retains approved direction in the provider prompt', () => {
  const truth = {projectId:'order',skuId:'sku',name:'Product',verified:true,
    attributes:{visual_reference_asset_ids:'["photo"]',physical_logo_status:'CONFIRMED_ABSENT',visual_structure_summary:'Four dark panels.'},forbiddenClaims:[]} as ProductTruthRow;
  const reference = {analysisId:'analysis-1',refId:'ref',shots:[{shotId:'reference-a'},{shotId:'reference-b'},{shotId:'reference-c'}].map((s,i)=>({...s,startMs:i*1000,endMs:(i+1)*1000}))} as AnalysisRow;
  let stored: Parameters<WorksRepo['saveCreativeBrief']>[0] | undefined;
  const repo = {getAsset(){return {kind:'image',projectId:'order',role:'workbench_attachment',skuId:'sku'};},saveCreativeBrief(input: Parameters<WorksRepo['saveCreativeBrief']>[0]) { stored = input; }} as WorksRepo;
  const shot = {subjectAction:'Show the edge of the product',character:'Unbranded sleeve',environment:'Garage',
    cameraAngle:'Low angle',cameraMovement:'Slow track right',lens:'Normal perspective',
    lighting:'Broad side light',composition:'Leave room for captions',voiceover:'See the panels',
    caption:'See the panels',soundEffects:'Natural room tone',negativeConstraints:'No extra panels',
    acceptanceCriteria:'The edge and all panels remain visible',durationSec:7};
  const plan = {audience:'Shoppers',hook:'Close view',painPoint:'Scale is unclear',value:'Shows appearance',
    emotionalArc:'Curiosity to clarity',cta:'See product details',audioPlan:'Natural room tone',costAndRisk:'Quote required',
    keep:['Sequence'],borrow:['Angle'],replace:['Customer product'],forbid:['Competitor branding'],
    shots:reference.shots.map((source,i)=>({...shot,productAction:['Turn edge','Reveal detail','Hold steady'][i],directorPrompt:'Show the edge clearly',startState:'out of frame',endState:'full view',referenceImageId:'photo',referenceShotId:source.shotId,purpose:'Purpose '+i}))};
  assert.ok(wantsReferenceReplication('按对标视频复刻'));
  assert.throws(()=>saveCommercialBlueprint(repo,truth,'Order',reference,{...plan,
    shots:plan.shots.map(item=>({...item,referenceShotId:'wrong-reference'}))}),/对标证据/);
  assert.throws(()=>saveCommercialBlueprint(repo,truth,'Order',reference,{...plan,shots:plan.shots.map(s=>({...s,directorPrompt:''}))}),/directorPrompt/);
  assert.throws(()=>saveCommercialBlueprint(repo,truth,'Order',reference,{...plan,shots:plan.shots.map(s=>({...s,productAction:'repeat'}))}),/重复/);
  const blueprint = saveCommercialBlueprint(repo,truth,'Order',reference,plan);
  assert.equal(stored?.refAnalysisId,'analysis-1');
  const prompt = blueprintShotPrompt(blueprint.shots[0]!,truth,plan.forbid);
  const approved = compileFinalPrompt({decision:'PASS',reason:'OK',replacementShot:'',blockedBy:[]} as unknown as JudgeResult,prompt,'Base guidance',
    { facts:[],defectRules:[] } as unknown as MemoryBundle,true);
  assert.match(approved,/Slow track right/);
  assert.match(approved,/PRODUCT IDENTITY LOCK/);
  assert.match(approved,/Unbranded sleeve/);
});

test('commercial captions keep whole words, preserve two lines and scale to the media', () => {
  assert.equal(commercialCaption('Look at the gray ramp panels'),'Look at the gray ramp\npanels');
  assert.throws(()=>commercialCaption('A long caption that needs to be broken up into more than two readable short lines'),/两行/);
  assert.ok(commercialSubtitleStyle(1080,1920).fontSize > commercialSubtitleStyle(720,1280).fontSize);
});

test('creative fidelity rejects reordered footage and stays pending visual review even with verified lineage', () => {
  const brief = {briefId:'b',projectId:'p',skuId:'sku',refAnalysisId:'analysis',promptVariables:{shots:[
    {shotId:'opening',referenceShotId:'reference-1',purpose:'open'},
    {shotId:'demonstration',referenceShotId:'reference-2',purpose:'demonstrate'},
  ]}};
  const contracts = new Map(brief.promptVariables.shots.map((shot,index) => ['asset-'+index,
    { contractId:'contract-'+index,productId:'p',variantId:'sku',
      lineage:{briefId:'b',briefShotId:shot.shotId,benchmarkId:shot.referenceShotId} } as ShotContract,
  ]));
  const clips = [0,1].map(index=>({assetId:'asset-'+index,durationMs:5000}));
  const input = {projectId:'p',skuId:'sku',clips};
  const lookup = (id:string) => contracts.get(id) ?? null;
  const result = verifyCreativeFidelity(brief,input,lookup);
  assert.equal(result.status,'NEEDS_HUMAN_REVIEW');
  assert.equal(result.provenanceAndSequenceVerified,true);
  assert.throws(() => verifyCreativeFidelity(brief,{...input,clips:[...clips].reverse()},lookup),/镜头顺序或对标证据/);
  assert.throws(() => verifyCreativeFidelity(brief,{...input,projectId:'elsewhere'},lookup),/制作方案不属于/);
  const shared = [{assetId:'asset-0',inMs:0,durationMs:2000},{assetId:'asset-0',inMs:2000,durationMs:2000}];
  const reused = verifyCreativeFidelity(brief,{...input,clips:shared},lookup);
  assert.equal(reused.status,'NEEDS_HUMAN_REVIEW');
  assert.equal(reused.referenceActionVerified,false);
  assert.equal(reused.shots[1]?.continuation,true);
  assert.throws(()=>verifyCreativeFidelity(brief,{...input,clips:[shared[0]!,{...shared[1]!,inMs:1500}]},lookup),/镜头顺序或对标证据/);
  const revised={...brief,briefId:'revision'};
  assert.equal(verifyCreativeFidelity(revised,input,lookup,id=>id==='b'?brief:null).status,'NEEDS_HUMAN_REVIEW');
  const changed={...revised,promptVariables:{shots:revised.promptVariables.shots.map((s,i)=>i===0?{...s,purpose:'different'}:s)}};
  assert.throws(()=>verifyCreativeFidelity(changed,input,lookup,id=>id==='b'?brief:null),/镜头顺序或对标证据/);
  assert.throws(()=>verifyCreativeFidelity(revised,input,lookup,id=>id==='b'?{...brief,skuId:'other'}:null),/镜头顺序或对标证据/);
});
