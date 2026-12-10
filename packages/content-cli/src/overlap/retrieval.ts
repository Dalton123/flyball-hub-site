import { createHash } from 'node:crypto';
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { dirname, isAbsolute, normalize, resolve, sep } from 'node:path';
import { marked } from 'marked';
import { readDraft } from '../content.js';
import { client, type Sanity } from '../sanity.js';
import { normal, type QueryPageRow } from './gsc.js';

type Page = { title: string; seoTitle?: string; description?: string; slug?: string; opening?: string; h2s: string[] };
type Candidate = Page & { query: string; sourceFile?: string; slotDate?: string; draftField?: string; id?: string; targetId?: string; targetPath?: string };
type Revision = { _rev?: string; _updatedAt?: string };
type LivePage = Page & Revision & { id: string; path: string };
type Slot = Page & { id: string; date?: string; query?: string; draft?: string; draftField?: string; targetPath?: string };
type QueryEvidence = { query: string; impressions: number };
export type Rival = Page & Revision & {
  id: string; path?: string; date?: string;
  sources: ('sanity' | 'gsc' | 'plan')[];
  similarity: number; sharedTokens: string[]; sharedQueries: QueryEvidence[];
};

const stopWords = new Set('a an and are at best by for from how in is it of on or the to uk with your'.split(' '));
const text = (value: unknown) => typeof value === 'string' ? value.trim() || undefined : undefined;
const slotDate = (value: unknown) => value instanceof Date ? value.toISOString().slice(0,10) : text(value)?.slice(0,10);

function tokens(input: string) {
  return new Set((input.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [])
    .filter(word => !stopWords.has(word))
    .map(word => word.length > 4 ? word.replace(/ies$/, 'y').replace(/([^s])s$/, '$1') : word));
}

function similarity(left: Set<string>, right: Set<string>) {
  const shared = [...left].filter(word => right.has(word)).sort();
  return {shared, score:shared.length / (left.size + right.size - shared.length || 1)};
}

export function queryMatch(target: string, query: string) {
  if (target.trim().replace(/\s+/g, ' ').toLowerCase() === query) return true;
  const match = similarity(tokens(target), tokens(query));
  return match.shared.length >= 2 && match.score >= 2 / 3;
}

function markdownExcerpt(markdown: string) {
  const blocks = marked.lexer(markdown);
  return {
    opening:blocks.flatMap(token => token.type === 'paragraph' ? [token.text] : []).slice(0,2).join('\n\n').slice(0,1200) || undefined,
    h2s:blocks.flatMap(token => token.type === 'heading' && token.depth === 2 ? [token.text] : []),
  };
}

export const pathFor = (value: string | undefined, type: string | undefined) => {
  if (!value) return undefined;
  const prefixes: Record<string,string> = {blog:'/blog/', breed:'/breeds/', organisation:'/organisations/'};
  return normal(/^(\/|https?:\/\/)/.test(value) ? value : (prefixes[type ?? 'blog'] || '/') + value);
};

export function topic(data: Record<string, unknown>, options: {query?:string; body?:string; file?:string} = {}): Candidate {
  const slug = text(data.slug);
  const target = text(data.target_url) || text(data.target_slug) || (data.sanity_id ? slug : undefined);
  const title = text(data.title) || text(data.name) || text(data.seoTitle) || slug || target || text(data.sanity_id);
  const keywords = Array.isArray(data.keywords) ? text(data.keywords[0]) : text(data.keywords);
  if (!title) throw new Error('Missing draft title or target');
  return {
    title, slug, seoTitle:text(data.seoTitle), description:text(data.description) || text(data.seoDescription),
    query:options.query || text(data.primary_query) || text(data.target_query) || keywords || title,
    id:text(data.id), targetId:text(data.sanity_id)?.replace(/^drafts\./,''), targetPath:pathFor(target, text(data.type)),
    sourceFile:options.file && realpathSync(options.file),
    slotDate:slotDate(data.slot_date ?? data.date ?? data.publishedAt), draftField:text(data.draft) || options.file,
    ...markdownExcerpt(options.body ?? ''),
  };
}

type SanityExcerpt = Revision & {
  _id: string; _type: string; title?: string; name?: string; seoTitle?: string;
  description?: string; seoDescription?: string; metaDescription?: string; summary?: string; slug: string;
  headings?: (string[] | null)[]; paragraphs?: (string[] | null)[];
};

export async function livePages(api: Pick<Sanity,'query'> = client()): Promise<LivePage[]> {
  const docs = await api.query<SanityExcerpt[]>(`*[defined(slug.current) && !(_id in path("drafts.**"))]{
    _id,_rev,_updatedAt,_type,title,name,seoTitle,description,seoDescription,metaDescription,summary,"slug":slug.current,
    "headings":richText[_type == "block" && style == "h2"]{"text":children[_type == "span"].text}.text,
    "paragraphs":richText[_type == "block" && (!defined(style) || style == "normal") && !defined(listItem)][0...2]{"text":children[_type == "span"].text}.text
  }`);
  return docs.filter(doc => !doc._id.startsWith('drafts.')).map(doc => ({
    id:doc._id, _rev:doc._rev, _updatedAt:doc._updatedAt, path:pathFor(doc.slug, doc._type) ?? '/', slug:doc.slug,
    title:doc.title || doc.name || doc.seoTitle || doc.slug,
    seoTitle:doc.seoTitle, description:doc.description || doc.seoDescription || doc.metaDescription || doc.summary,
    opening:doc.paragraphs?.map(spans => spans?.join('') ?? '').join('\n\n').slice(0,1200) || undefined,
    h2s:doc.headings?.flatMap(spans => spans?.length ? [spans.join('')] : []) ?? [],
  }));
}

type PlanItem = { id?: string; candidate_id?: string; date?:string; status?:string; title?:string; draft?:string; target_url?:string; primary_query?:string; angle?:string };
type Plan = {candidates?:PlanItem[]; weeks?:{slots:PlanItem[]}[]; slots?:PlanItem[]};

export function planSlots(file?: string): Slot[] {
  if (!file) return [];
  const plan: Plan = JSON.parse(readFileSync(file, 'utf8'));
  const candidates = new Map(plan.candidates?.map(item => [item.id, item]));
  return (plan.weeks?.flatMap(week => week.slots) ?? plan.slots ?? []).flatMap(slot => {
    if (!slot.title || ['published','dropped','cancelled','skipped'].includes(slot.status ?? '')) return [];
    const candidate = candidates.get(slot.candidate_id ?? slot.id);
    const dir = dirname(realpathSync(file));
    const draft = slot.draft && [resolve(dir,slot.draft), resolve(dir,'..',slot.draft)].find(path => existsSync(path));
    const markdown = draft ? readDraft(draft) : undefined;
    const page = topic({...markdown?.data, title:slot.title, target_url:slot.target_url || candidate?.target_url || markdown?.data.target_url}, {body:markdown?.content});
    return [{
      ...page, id:slot.id || slot.candidate_id || slot.date || slot.title, date:slot.date,
      draft:draft ? realpathSync(draft) : undefined, draftField:slot.draft, query:slot.primary_query || candidate?.primary_query || text(markdown?.data.primary_query),
      description:page.description || candidate?.angle,
    }];
  });
}

function sameDraftField(left: string, right: string) {
  const a = normalize(left);
  const b = normalize(right);
  return a === b || (!isAbsolute(b) && a.endsWith(sep + b)) || (!isAbsolute(a) && b.endsWith(sep + a));
}

function searchTokens(page: Page, query?: string) {
  return tokens([page.title, page.seoTitle, page.description, page.slug, ...page.h2s, query].join(' '));
}

export function retrieve(candidate: Candidate, pages: LivePage[], rows: QueryPageRow[], slots: Slot[] = []): Rival[] {
  const targetPath = candidate.targetPath ?? pages.find(page => page.id === candidate.targetId)?.path;
  const inputTokens = searchTokens(candidate, candidate.query);
  const matchingQueries = new Map<string, Map<string,number>>();
  for (const row of rows) {
    if (!queryMatch(candidate.query, row.query)) continue;
    const queries = matchingQueries.get(row.path) ?? new Map<string,number>();
    queries.set(row.query, (queries.get(row.query) ?? 0) + row.impressions);
    matchingQueries.set(row.path, queries);
  }
  const selfSlots = slots.filter(slot => (candidate.id && slot.id === candidate.id) ||
    (candidate.sourceFile && slot.draft === candidate.sourceFile) ||
    (candidate.slotDate && candidate.slotDate === slot.date && candidate.draftField && slot.draftField &&
      sameDraftField(candidate.draftField, slot.draftField)));
  if (!selfSlots.length) {
    const matches = slots.filter(slot => slot.title.toLowerCase() === candidate.title.toLowerCase());
    if (matches.length === 1 && (!candidate.sourceFile || !matches[0].draftField)) selfSlots.push(matches[0]);
  }
  const rivals: Rival[] = [];
  const livePaths = new Set(pages.map(page => page.path));
  const gscOnly = [...matchingQueries.keys()].filter(path => !livePaths.has(path)).map(path => ({
    id:path, path, title:path === '/' ? 'Flyball Hub home page' : path.split('/').at(-1)!.replaceAll('-',' '), h2s:[],
  }));
  for (const page of [...pages, ...gscOnly]) {
    if (page.id === candidate.targetId || page.path === targetPath) continue;
    const match = similarity(inputTokens,searchTokens(page));
    const sharedQueries = [...(matchingQueries.get(page.path) ?? [])]
      .map(([query,impressions]) => ({query, impressions}))
      .sort((a,b) => b.impressions - a.impressions || a.query.localeCompare(b.query));
    const similar = livePaths.has(page.path) && ((match.shared.length >= 2 && match.score >= 0.12) || (match.shared.length === 1 && match.score >= 0.5));
    if (similar || sharedQueries.length) {
      rivals.push({...page, sources:[...(similar ? ['sanity' as const] : []), ...(sharedQueries.length ? ['gsc' as const] : [])],
        similarity:match.score, sharedTokens:match.shared, sharedQueries});
    }
  }
  for (const slot of slots) {
    if (selfSlots.includes(slot) || (targetPath && slot.targetPath === targetPath)) continue;
    const match = similarity(inputTokens,searchTokens(slot,slot.query));
    if ((slot.query && queryMatch(candidate.query,slot.query.toLowerCase())) || (match.shared.length >= 2 && match.score >= 0.12)) {
      const {id,date,title,description,opening,h2s,seoTitle,slug} = slot;
      rivals.push({id,date,title,description,opening,h2s,seoTitle,slug,sources:['plan'], similarity:match.score, sharedTokens:match.shared, sharedQueries:[]});
    }
  }
  // Query impressions are direct evidence. Weight them without burying a close editorial match.
  const rank = (rival: Rival) => rival.similarity + (rival.sharedQueries.length
    ? 0.25 + Math.min(0.2,Math.log10(1 + rival.sharedQueries[0].impressions) / 20) : 0);
  return rivals.sort((a,b) => rank(b) - rank(a) ||
    (a.path ?? a.date ?? a.id).localeCompare(b.path ?? b.date ?? b.id)).slice(0,5);
}


export function jevExcerpt({title,seoTitle,description,opening,h2s}: Page) {
  return {title,seoTitle,description:description?.slice(0,300),opening,
    h2s:h2s.slice(0,20).map(heading => heading.slice(0,120))};
}

export function jevSharedQueries(rival: Rival) {
  return rival.sharedQueries.slice(0,20);
}

export function fingerprintRivals(rivals: Rival[]) {
  const evidence = rivals.map(rival => JSON.stringify({
    id:rival.id,path:rival.path,date:rival.date,_rev:rival._rev,_updatedAt:rival._updatedAt,
    title:rival.title,seoTitle:rival.seoTitle,description:rival.description,opening:rival.opening,h2s:rival.h2s,
    sharedQueries:rival.sharedQueries,
  })).sort();
  return createHash('sha256').update(JSON.stringify(evidence)).digest('hex');
}

type Pair = {
  paths: [string, string]; titles: [string,string]; sharedImpressions: number;
  queries: {query:string; impressions:[number,number]}[];
};

export function sitePairs(pages: LivePage[], rows: QueryPageRow[], urls: string[]) {
  const catalogue = new Map(pages.map(page => [page.path,page.title]));
  const titles = new Map(urls.map(normal).map(path => [path,catalogue.get(path) || path]));
  const byQuery = new Map<string,Map<string,number>>();
  for (const row of rows) {
    if (!titles.has(row.path)) continue;
    const paths = byQuery.get(row.query) ?? new Map<string,number>();
    paths.set(row.path,(paths.get(row.path) ?? 0) + row.impressions);
    byQuery.set(row.query,paths);
  }
  const pairs = new Map<string,Pair>();
  for (const [query, hits] of byQuery) {
    const paths = [...hits.keys()].sort();
    for (const [index, first] of paths.entries()) {
      for (const second of paths.slice(index + 1)) {
        const key = JSON.stringify([first,second]);
        const pair = pairs.get(key) ?? {paths:[first,second],titles:[titles.get(first)!,titles.get(second)!],sharedImpressions:0,queries:[]};
        const impressions: [number,number] = [hits.get(first)!, hits.get(second)!];
        pair.sharedImpressions += Math.min(...impressions);
        pair.queries.push({query,impressions});
        pairs.set(key,pair);
      }
    }
  }
  for (const pair of pairs.values()) {
    pair.queries.sort((a,b) => Math.min(...b.impressions) - Math.min(...a.impressions) || a.query.localeCompare(b.query));
  }
  return [...pairs.values()].sort((a,b) => b.sharedImpressions - a.sharedImpressions || a.paths.join(' ').localeCompare(b.paths.join(' ')));
}
