import { randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import type { HermesResearchStep } from '../../../packages/core/src/ipc/contract.ts';
import type { HermesAdapterDeps } from './hermes-adapter-service.ts';
import { inspectPublicPage, listenLocal, searchPublicWeb } from './hermes-public-research.ts';
import { VideoPlanConstraint } from './native-video-plan.ts';

interface ResearchOptions {
  capcutInventory?:()=>Record<string,unknown>;
  reference?: URL | null;
  previousPublicPages?: readonly string[];
  maxCalls?: number;
  product?: (args: Record<string, unknown>) => Promise<Record<string, unknown>>;
  review?: (draft: string) => Record<string, unknown>;
  production?: (tool: 'lion_work_inspect' | 'lion_product_photo_observe' | 'lion_product_reference_crop' | 'lion_video_frame_reference' | 'lion_review_draft_media' | 'lion_video_blueprint' | 'lion_video_revise_physics' | 'lion_video_prepare' | 'lion_video_submit' | 'lion_video_status' | 'lion_video_finish' | 'lion_scene_image_submit' | 'lion_scene_image_status', args: Record<string, unknown>) => Promise<Record<string, unknown>>;
  onTool?: (tool: string) => void;
  onResult?: (step: HermesResearchStep) => void;
}

export async function researchBridge(options: ResearchOptions) {
  const token = randomBytes(32).toString('hex');
  const piToken=randomBytes(32).toString("hex");
  const trace: HermesResearchStep[] = [];
  const pendingShots: unknown[] = [];
  const visited = new Set<string>();
  const links = new Set<string>();
  const words = (value: string) => value.toLowerCase().match(/[a-z][a-z0-9-]*/g) ?? [];
  const vocab = new Set(words([
    options.reference?.hostname, options.reference?.pathname.replaceAll('-', ' '),
    'official product website support reference video player how to use brand manufacturer demo guide original footage and',
  ].join(' ')));
  if (options.reference) links.add(options.reference.href);
  for (const url of options.previousPublicPages ?? []) links.add(url);
  const maxCalls = options.maxCalls ?? 12;
  const restrictedDiscovery = !!(options.product || options.previousPublicPages || options.production);
  let privatePhase = false;
  let pending = false;
  let active = true;
  const addLinks = (items: { title: string; url: string }[], title = '') => {
    for (const item of items) {
      links.add(item.url);
      for (const word of words(item.title)) vocab.add(word);
    }
    for (const word of words(title)) vocab.add(word);
  };
  const server = createServer(async (request, response) => {
    const restrictedPi=!!options.capcutInventory && request.headers.authorization==='Bearer '+piToken;
    if (!active || request.method !== 'POST' || request.url !== '/invoke' || (!restrictedPi && request.headers.authorization !== 'Bearer ' + token)) {
      response.writeHead(403).end();
      return;
    }
    if (pending) {
      response.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ ok: false, error: 'Tool limit or another call is in progress. Use the evidence already collected.' }));
      return;
    }
    pending = true;
    const startedAt = new Date().toISOString();
    const start = performance.now();
    let tool = 'invalid';
    let input: Record<string, unknown> = {};
    let result: Record<string, unknown>;
    try {
      request.setTimeout(3000, () => request.destroy());
      const chunks = [];
      let bytes = 0;
      for await (const chunk of request) {
        bytes += chunk.length;
        if (bytes > (options.production ? 65536 : 12000)) throw new Error('Tool request exceeds its size limit.');
        chunks.push(chunk);
      }
      request.setTimeout(0);
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      tool = String(body.name ?? '').slice(0, 60);
      if(restrictedPi && tool!=='lion_capcut_preflight')throw Error('Operator scope denied');
      if(bytes>12000 && tool!=='lion_video_blueprint') throw Error('Tool request exceeds its size limit.');
      const args = body.arguments ?? {};
      if (tool === '__readiness') {
        const sources = trace.filter(step => step.tool === 'lion_public_browser' && step.result.ok === true && typeof step.result.finalUrl === 'string')
          .map(step => ({ url: String(step.result.finalUrl), title: step.result.title }));
        const search = trace.filter(step => step.tool === 'lion_web_search' && step.result.ok === true);
        const reviews = trace.filter(step => step.tool === 'lion_review_plan');
        const review = reviews.findLast(step => step.result.ok === true) ??
          reviews.reduce<HermesResearchStep | undefined>((best, step) => Number(step.result.proposedShots ?? 0) >= Number(best?.result.proposedShots ?? 0) ? step : best, undefined);
        const product = trace.filter(step => step.tool === 'lion_product_vision' && step.result.ok === true);
        const ready = options.production ? trace.some(step => step.result.ok === true &&
          ['lion_work_inspect','lion_product_photo_observe','lion_review_draft_media'].includes(step.tool)) :
          options.product ? !!review?.result.ok && product.length > 0 :
          search.length > 0 && new Set(sources.map(source => new URL(source.url).hostname.replace(/^www\./, ''))).size >= 2;
        const network = trace.filter(step => step.tool === 'lion_public_browser' || step.tool === 'lion_web_search');
        let nextTools: string[] = [];
        if (options.product && trace.length < 10) {
          if (options.reference && network.length === 0 && !privatePhase) nextTools = ['lion_public_browser'];
          else if (options.reference && network.length < 4 && search.length && !privatePhase &&
              network.filter(step => step.tool === 'lion_public_browser').length < 2) nextTools = ['lion_public_browser'];
          else if (options.reference && network.length < 4 && !privatePhase &&
              (!network.some(step => step.tool === 'lion_web_search') || sources.length < 2)) {
            nextTools = ['lion_web_search', 'lion_public_browser'];
          } else if (product.length < 2 && trace.filter(step => step.tool === 'lion_product_vision').length < 3) {
            nextTools = ['lion_product_vision'];
          } else if (!review?.result.ok && reviews.length < 2) nextTools = ['lion_review_plan'];
        }
        response.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({
          ok: true, ready, used: trace.length, limit:maxCalls, sources, candidates: search.flatMap(step => step.result.links).slice(0, 8),
          privatePhase, reviewed: review?.result ?? null, productObservations: product.length, nextTools,
        }));
        return;
      }
      if (trace.length >= maxCalls) {
        response.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ ok: false, error: 'Tool limit reached. Use the evidence already collected.' }));
        return;
      }
      if(restrictedPi && Object.keys(args).length)throw Error('Arguments denied');
      input = tool === 'lion_review_plan' ? { draftCharacters: JSON.stringify(args.draft ?? '').length } : args;
      const key = JSON.stringify([tool, args]);
      if (visited.has(key) && tool !== 'lion_video_status' && tool !== 'lion_scene_image_status') throw new Error('Already tried this exact call. Use a different source or refine your approach.');
      visited.add(key);
      options.onTool?.(tool);
      if (tool==='lion_capcut_preflight' && options.capcutInventory) {
        privatePhase=true;
        result=options.capcutInventory();
      } else if (tool === 'lion_web_search') {
        if (privatePhase) throw new Error('Public research is closed after private evidence review begins.');
        let query = typeof args.query === 'string' ? args.query.trim() : '';
        if (!query || query.length > 180) throw new Error('Use a short public query.');
        if (restrictedDiscovery) {
          if (!options.reference) throw new Error('No public reference was provided for this project.');
          const approvedTerms = words(query).filter(word => vocab.has(word));
          const referenceTerms = words(options.reference.pathname.replaceAll('-', ' ')).filter(word => word.length > 2);
          query = (approvedTerms.length >= 2 ? approvedTerms : [...referenceTerms.slice(0, 7), 'official', 'video']).join(' ');
        }
        const page = await searchPublicWeb(query, args.engine === 'bing' ? 'bing' : 'duckduckgo');
        addLinks(page.links);
        result = { ...page, submittedQuery: query, ok: page.ok && page.links.length > 0 };
      } else if (tool === 'lion_public_browser') {
        if (privatePhase) throw new Error('Public research is closed after private evidence review begins.');
        if (typeof args.url !== 'string' || args.url.length > 1000 ||
            (restrictedDiscovery && !links.has(args.url))) throw new Error('Choose a link previously observed in public evidence.');
        const page = await inspectPublicPage(args.url);
        if (page.ok) {
          addLinks(page.links, page.title);
          for (const word of words(page.text)) vocab.add(word);
          for (const item of page.publicMedia) if (item.value.startsWith('https://')) links.add(item.value);
        }
        result = page;
      } else if (tool === 'lion_product_vision' && options.product) {
        privatePhase = true;
        result = await options.product(args);
      } else if (tool === 'lion_review_plan' && options.review && args.draft && typeof args.draft === 'object' && !Array.isArray(args.draft)) {
        privatePhase = true;
        result = options.review(JSON.stringify(args.draft));
      } else if ((tool === 'lion_work_inspect' || tool === 'lion_product_photo_observe' || tool === 'lion_product_reference_crop' || tool === 'lion_video_frame_reference' || tool === 'lion_review_draft_media' || tool === 'lion_video_blueprint' || tool === 'lion_video_revise_physics' || tool === 'lion_video_prepare' || tool === 'lion_video_submit' || tool === 'lion_video_status' || tool === 'lion_video_finish' || tool === 'lion_scene_image_submit' || tool === 'lion_scene_image_status') && options.production) {
        privatePhase = true;
        if (tool==='lion_video_blueprint' && (args.shotOffset!==undefined || pendingShots.length || args.moreShots!==undefined)) {
          const part=args.plan?.shots;
          if(args.shotOffset!==pendingShots.length || typeof args.moreShots!=='boolean' ||
             !Array.isArray(part) || !part.length || part.length>4 || pendingShots.length+part.length>40)
            throw Error('Invalid blueprint batch. Next shotOffset: '+pendingShots.length);
          if(args.moreShots) {
            pendingShots.push(...part);
            result={ok:true,stagedOnly:true,nextShotOffset:pendingShots.length};
          } else {
            const merged={...args.plan,shots:[...pendingShots,...part]};
            pendingShots.length=0;
            result=await options.production(tool,{plan:merged});
          }
        } else {
        const exhausted = tool === 'lion_video_finish' && trace.filter(step => step.tool === tool && step.result.validation).length >= 2;
        result = exhausted ? {ok:false,error:'Timeline repair limit reached. Keep the existing assets for review.'} : await options.production(tool, args);
        }
      } else {
        throw new Error('Tool unavailable in this session.');
      }
    } catch (error) {
      result = { ok: false, error: error instanceof Error ? error.message.slice(0, 220) : 'Tool failed.',
        ...(error instanceof VideoPlanConstraint ? {validation:{code:error.code,...error.facts}} : {}) };
    } finally {
      pending = false;
    }
    const step = { tool, startedAt, durationMs: Math.round(performance.now() - start), input, result };
    trace.push(step);
    options.onResult?.(step);
    response.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(result));
  });
  const port = await listenLocal(server);
  const env = {
    LION_RESEARCH_BRIDGE: 'http://127.0.0.1:' + port + '/invoke',
    LION_RESEARCH_TOKEN: token,
    LION_RESEARCH_PRODUCT: options.product ? '1' : '0',
    LION_NATIVE_VIDEO: options.production ? '1' : '0',
  };
  const piEnv=options.capcutInventory ? {LION_CAPCUT_URL:env.LION_RESEARCH_BRIDGE,LION_CAPCUT_TOKEN:piToken} : undefined;
  return { env, piEnv, trace, close: () => { active = false; server.closeAllConnections(); server.close(); } };
}
