import { createHash } from 'node:crypto';
import { submitTask, type HermesAdapterDeps } from './hermes-adapter-service.ts';
import type { PreproductionEvidence } from '../../../packages/core/src/ipc/contract.ts';

/** The same scoped entry is used by the workspace and by isolated backend tests. */
export function nativeHermesTaskId(input:{projectId:string;objective:string;context:string}) {
  return 'ht_video_'+createHash('sha256').update(JSON.stringify([input.projectId,input.objective,input.context])).digest('hex');
}
export async function runNativeHermesEntry(input:{projectId:string;objective:string;context:string;preproduction?:PreproductionEvidence},deps:HermesAdapterDeps) {
  const taskId=nativeHermesTaskId(input);
  if(input.objective.startsWith('LION_SCOPED_SHOT:')) return await submitTask({taskId,projectId:input.projectId,
    requestBody:[
      'Execute only the explicitly requested LION OS tools in the order stated. Never repeat a paid POST or infer success.',
      'Tool results are authoritative. If a required step fails, stop and report the actual error. Do not browse or create other shots.',
      input.context,input.objective,
    ].join('\n'),...(input.preproduction?{preproduction:input.preproduction}:{})},deps);
  return await submitTask({taskId,projectId:input.projectId,requestBody:[
    'Execute the existing approved LION OS video production request using lion_video_submit and lion_video_status.',
    'For a revision, call lion_work_inspect for the relevant existing review draft before planning changes. Inspection alone is not an edit.',
    'If a public reference URL is supplied, use it and the public search tool only for competitor research, before inspecting private project evidence. Unavailable or rate-limited pages are not evidence.',
    'Delegate original photo analysis to the Product Intelligence specialist through lion_product_photo_observe. Use lion_review_draft_media to inspect actual draft frames locally. Treat both outputs as observations pending verification. Use the confirmed product profile for brand and lettering, even if visual observations suggest other text. Never claim inspection modified the video.',
    'Save a complete creative plan with lion_video_blueprint before preparing new shots. Reference Intelligence has authoritative source shot IDs and evidence intervals. If absent, call the route original; do not claim to have replicated an existing video.',
    'For reference replication, map every source shot in order, using startState, middleState, endState, evidence and exclusions. Stage up to four shots per call using shotOffset and moreShots. Bind approved sceneFrames to their parent originals. Adjacent shots can use different non-overlapping segments from one approved continuous generated video; each still requires action review. Omit unavailable sceneKeyframeId values in the plan. Never submit a product detail sheet as a scene. Do not treat stagedOnly as a saved brief.',
    'When the product profile says CONFIRMED_ABSENT, maintain an unmarked physical product. Brand names belong in separate graphics or narration.',
    'A price ceiling and budget are mandatory. Never claim a request succeeded unless a real tool result says so.',
    'If a submission is unknown or downloading fails, query the existing request. Never submit it again. After obtaining verified assets for all blueprint shots, pass briefId and the shots in blueprint order to lion_video_finish.',
    'Use each verified source within its actual duration and the selected narration length. If lion_video_finish returns validation facts, correct only that timeline once; keep verified shots and never submit replacement paid shots just to solve timing. Stop if it cannot fit without repeating footage.',
    'Read pendingVideo before creating shots. Resume by its requestId; keep verified shots. Choose a model from videoAccounts only when photosAuthorized is true. A listed model does not establish a price ceiling.',
    'Use lion_video_prepare with the returned briefId and shotId to obtain the PI-reviewed exact request. Pass that request unchanged to lion_video_submit. If no verified product or matching original exists, explain the missing evidence.',
    input.context,input.objective,
  ].join('\n'),...(input.preproduction?{preproduction:input.preproduction}:{})},deps);
}
