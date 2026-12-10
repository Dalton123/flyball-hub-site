import { readDraft } from '../content.js';
import { jev, jevModel, type Jev } from '../planning/jev.js';
import { overlapQuestions } from '../planning/questions.js';
import type { Sanity } from '../sanity.js';
import { decide, overlapFixes, OverlapError, type Judgement, type Notice } from './decisions.js';
import { loadQueryCache, siteUrls } from './gsc.js';
import { livePages, planSlots, retrieve, sitePairs, topic } from './retrieval.js';
import { loadOverlapReceipt, overlapReceiptPath, saveOverlapReceipt } from './receipt.js';

type Inputs = {file?:string; title?:string; query?:string; gsc?:string; plan?:string; receipt?:string; site?:boolean};

export async function overlap(input: Inputs, deps: {api?:Pick<Sanity,'query'>; ask?:Jev; readSite?:typeof siteUrls} = {}) {
  if (input.site) {
    if (input.file || input.title || input.query || input.plan || input.receipt) throw new Error('Invalid overlap arguments: --site accepts only --gsc');
    const gsc = loadQueryCache(input.gsc);
    if (!gsc.available) throw new OverlapError('OVERLAP_GSC_REQUIRED', 'The GSC cache has no query/page rows');
    const [pages, urls] = await Promise.all([livePages(deps.api),(deps.readSite ?? siteUrls)()]);
    return {data:{pairs:sitePairs(pages,gsc.rows,urls),gscFile:gsc.file}, notices:[]};
  }
  if (input.file ? input.title !== undefined || input.query !== undefined : !input.title?.trim() || !input.query?.trim()) {
    throw new Error('Invalid overlap arguments: supply a draft file or both --title and --query');
  }
  if (!input.file && input.receipt) throw new Error('Invalid overlap arguments: --receipt requires a draft');
  const draft = input.file ? readDraft(input.file) : undefined;
  const candidate = topic(draft?.data ?? {title:input.title}, {file:input.file, body:draft?.content, query:input.query?.trim()});
  const hash = draft?.contentHash;
  const cached = hash ? loadOverlapReceipt(hash,input.receipt) : undefined;
  let judgements: Judgement[];
  let gsc: {file?:string; available:boolean};
  if (cached) {
    ({judgements,gsc} = cached);
  } else {
    const cache = loadQueryCache(input.gsc);
    gsc = {file:cache.file, available:cache.available};
    const pages = await livePages(deps.api);
    const target = pages.find(page => page.id === candidate.targetId || page.path === candidate.targetPath);
    if (target && !draft?.data.title && !draft?.data.name) {
      candidate.title = target.title;
      candidate.query = draft?.data.primary_query || draft?.data.target_query || (draft?.data.keywords ? candidate.query : target.seoTitle ?? target.title);
      candidate.description ??= target.description;
      candidate.seoTitle ??= target.seoTitle;
    }
    const rivals = retrieve(candidate, pages, cache.rows, planSlots(input.plan));
    const excerpt = ({title,seoTitle,description,opening,h2s}: typeof candidate | typeof rivals[number]) =>
      ({title,seoTitle,description,opening,h2s});
    judgements = [];
    // Sequential calls share the existing Jev spend ledger and stop at its cap.
    for (const rival of rivals) {
      const result = await (deps.ask ?? jev)({
        candidate:excerpt(candidate), rival:excerpt(rival), target_query:candidate.query, shared_queries:rival.sharedQueries,
      }, overlapQuestions);
      const judgement = {rival,model:result.model,answers:result.answers};
      decide(judgement);
      judgements.push(judgement);
    }
    if (hash) {
      const model = judgements[0]?.model ?? jevModel;
      ({judgements, gsc} = saveOverlapReceipt({version:1,contentHash:hash,model,judgements,gsc},input.receipt));
    }
  }
  const notices = judgements.flatMap(judgement => decide(judgement) ?? []);
  if (!gsc.available) notices.push({
    code:'OVERLAP_GSC_REQUIRED', severity:'warning',
    message:'Query/page evidence was unavailable. The overlap check used the other sources.',
    next:overlapFixes.OVERLAP_GSC_REQUIRED,
  });
  return {data:{candidate,judgements,gsc,receipt:hash ? overlapReceiptPath(hash,input.receipt) : null,cached:Boolean(cached)},notices};
}

export function offlineOverlap(file: string, input: Inputs, draft = readDraft(file)): Notice[] {
  if (draft.data.sanity_id || draft.data.target_slug) return [];
  const receipt = loadOverlapReceipt(draft.contentHash, input.receipt);
  const candidate = topic(draft.data,{file,body:draft.content});
  const rivals = receipt
    ? receipt.judgements.map(judgement => judgement.rival)
    : retrieve(candidate, [], loadQueryCache(input.gsc).rows, planSlots(input.plan));
  return rivals.map(rival => ({
    code:'POSSIBLE_OVERLAP', severity:'warning', rival:rival.id,
    message:`Possible overlap with ${rival.path || rival.title}.`, next:overlapFixes.POSSIBLE_OVERLAP,
  }));
}
