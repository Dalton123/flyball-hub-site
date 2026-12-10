import { unlinkSync, readFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { draftHash, receiptForDocument, receiptPath, type Receipt } from './receipt.js';
import { JSDOM } from 'jsdom';
import { deployStatus, dispatchPublish } from './deploy.js';
export { deployStatus } from './deploy.js';
import { marked } from 'marked';
import { client, findDocument, SanityMutationError, type Doc, type Sanity } from './sanity.js';
import { OverlapError, type Notice } from './overlap/decisions.js';
import { recordStagedOverlap, requireOverlapReceipt, requireStagedOverlap } from './overlap/receipt.js';
import { pathFor } from './overlap/retrieval.js';
import { measurementFixes } from './measurement/errors.js';
import { registerOutcome } from './measurement/outcomes.js';
import { makeDocument, readDraft, toMarkdown, validate } from './content.js';
import { PageInsertError, parsePageInserts } from './page-inserts.js';
import { VerifyError, verifyPage } from './verify-page.js';

export function publishMutations(draft: Doc, published?: Doc, receipt?: Receipt): Doc[] {
  if (!draft._id?.startsWith('drafts.') || !draft._rev) throw new Error('Draft ID and revision required');
  const id = draft._id.slice(7);
  if (published && published._type !== draft._type) throw new Error('Published and draft types differ');
  const guardField = typeof draft.title === 'string' ? 'title' : typeof draft.name === 'string' ? 'name' : undefined;
  if (!guardField) throw new Error('Draft title or name required for revision guard');
  const fields = Object.fromEntries(Object.entries(draft).filter(([k]) => !k.startsWith('_')));
  const pageBuilderChange = receipt?.fields.find(change => change.field === 'pageBuilder');
  if (published && draft._type === 'page' && !pageBuilderChange && !isDeepStrictEqual(draft.pageBuilder, published.pageBuilder)) {
    throw new PageInsertError('PAGE_INSERT_RECEIPT_REQUIRED', 'Page builder changes need a matching refresh receipt');
  }
  if (receipt) {
    if (pageBuilderChange) {
      if (published?._rev !== receipt.baseRevision || draftHash(draft) !== receipt.draftHash) {
        throw new PageInsertError('PAGE_INSERT_REVISION_CONFLICT', 'The published page or staged refresh draft has changed');
      }
    }
    if (!published || receipt.id !== id || published._id !== id) throw new Error('Receipt does not match published document');
    const same = pageBuilderChange ? isDeepStrictEqual : (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
    const changedOutsideReceipt = Object.keys({...published, ...draft}).filter(k => !k.startsWith('_') && !receipt.fields.some(f => f.field === k) && !same(published[k],draft[k]));
    if (changedOutsideReceipt.length) throw new Error(`Draft has changes outside the refresh fields: ${changedOutsideReceipt.join(', ')}`);
    const set: Doc = {}; const unset: string[] = [];
    for (const {field} of receipt.fields) { if (field in draft) set[field] = draft[field]; else unset.push(field); }
    return [{patch:{id:draft._id, ifRevisionID:draft._rev, set:{[guardField]:draft[guardField]}}}, {patch:{id, ifRevisionID:receipt.baseRevision, set, unset}}, {delete:{id:draft._id}}];
  }
  const publishedMutation = published
    ? { patch: {id, ifRevisionID: published._rev, set: fields, unset: Object.keys(published).filter(k => !k.startsWith('_') && !(k in fields))} }
    : { create: { _id: id, _type: draft._type, ...fields } };
  if (published && !published._rev) throw new Error('Published revision required');
  return [{patch:{id:draft._id, ifRevisionID:draft._rev, set:{[guardField]:draft[guardField]}}}, publishedMutation, {delete:{id:draft._id}}];
}
export class StageSpecError extends Error { code = 'STAGE_REFRESH_SPEC'; next = 'Use refresh <file> for a draft with sanity_id, target_slug or fields.'; }
type OverlapOptions = { receipt?:string; noOverlapReceipt?:boolean; reason?:string };
function overlapOverride(options: OverlapOptions) {
  if (!options.noOverlapReceipt) return undefined;
  const reason = options.reason?.trim();
  if (process.env.FLYBALL_ALLOW_NO_OVERLAP !== '1' || !reason) {
    throw new OverlapError('OVERLAP_BYPASS_DENIED', 'An overlap receipt override requires FLYBALL_ALLOW_NO_OVERLAP=1 and a non-empty --reason');
  }
  return {reason};
}
export async function stage(file:string, dry:boolean, api?:Sanity, options:OverlapOptions = {}) {
  const {data, content, contentHash} = readDraft(file);
  // A refresh or change spec validates in partial mode, so it must never become a new document.
  if (data.sanity_id || data.target_slug || data.fields !== undefined || data.insert !== undefined) throw new StageSpecError('stage creates new posts only; this file is a refresh or change spec');
  const override = overlapOverride(options);
  const overlapReceipt = requireOverlapReceipt(contentHash,options.receipt,Boolean(override));
  const evidence = {overlapReceiptOverride:overlapReceipt ? undefined : override};
  const report = await validate(data, content, api || {query: (...args) => client().query(...args), mutate: (...args) => client().mutate(...args)});
  if (!report.valid) throw new Error(`Validation failed: ${report.issues.filter(i => i.severity === 'ERROR').map(i => i.message).join('; ')}`);
  const doc = makeDocument(data, content); doc._id = `drafts.${doc._id}`;
  if (dry) return {dryRun:true, document:doc,...evidence};
  api ||= client();
  const conflicts = await api.query<Doc[]>('*[(_id == $draft || _id == $published || (slug.current == $slug && _type == $type))]{...}', {draft:doc._id,published:doc._id.slice(7),slug:doc.slug.current,type:doc._type}, true);
  if (conflicts.some(d => d._id !== doc._id)) throw new Error('A document with this ID or slug already exists; use the approved targeted refresh workflow');
  const existing = conflicts.find(d => d._id === doc._id);
  if (existing && !existing._rev) throw new Error('Existing draft revision required');
  const mutation = existing ? {patch:{id:doc._id,ifRevisionID:existing._rev,set:Object.fromEntries(Object.entries(doc).filter(([k]) => !k.startsWith('_'))),unset:Object.keys(existing).filter(k => !k.startsWith('_') && !(k in doc))}} : {create:doc};
  if (overlapReceipt) recordStagedOverlap(doc,contentHash,options.receipt);
  return {dryRun:false, result:await api.mutate([mutation]),...evidence};
}
export async function publish(slug:string, dry:boolean, file?:string, api?:Sanity, options:OverlapOptions = {}) {
  const override = overlapOverride(options);
  if (file && !dry) throw new Error('--file is only supported with --dry-run');
  if (file) { const {data,content} = readDraft(file); const doc = makeDocument(data,content); if (![doc.slug.current, doc.slug.current.split('/').pop()].includes(slug)) throw new Error('Fixture slug does not match'); return {dryRun:true, document:doc, mutation:'Would promote a staged draft using its fetched revision; no draft was read or changed'}; }
  api ||= client(); const draft = await findDocument(api, slug, true);
  const published = await api.query<Doc | null>('*[_id == $id][0]', {id:draft._id.slice(7)});
  const receipt = receiptForDocument(draft._id.slice(7), draft.slug?.current || slug);
  const draftStatus = receipt ? (draftHash(draft) === receipt.draftHash ? 'matches receipt' : 'changed since receipt; review Studio edits') : 'no refresh receipt';
  const stagedOverlap = published ? undefined : requireStagedOverlap(draft,options.receipt,Boolean(override));
  const evidence = {overlapReceiptOverride:published || stagedOverlap ? undefined : override};
  const mutations = publishMutations(draft, published || undefined, receipt);
  if (dry) return {dryRun:true, draftStatus, mutations,...evidence};
  if (receipt) console.error(`Refresh draft: ${draftStatus}`);
  const pageBuilderChange = receipt?.fields.some(change => change.field === 'pageBuilder');
  let insertedKeys: Set<string> | undefined;
  if (pageBuilderChange) {
    const previousKeys = new Set((published?.pageBuilder ?? []).map((block: Doc) => block._key));
    insertedKeys = new Set(draft.pageBuilder.map((block: Doc) => block._key).filter((key: string) => !previousKeys.has(key)));
  }
  let result: unknown;
  try { result = await api.mutate(mutations); }
  catch (error) {
    if (pageBuilderChange && error instanceof SanityMutationError && error.status === 409) {
      throw new PageInsertError('PAGE_INSERT_REVISION_CONFLICT', 'Sanity rejected the publish transaction because a revision has changed');
    }
    throw error;
  }
  // Only after a successful write. A ledger failure is a warning: the publish already happened.
  let outcomeWarning: Notice | undefined;
  try {
    const path = pathFor(draft.slug?.current, draft._type);
    if (!path) throw new Error('Missing published path');
    await registerOutcome(path, new Date(), published ? 'refresh' : 'publish');
  } catch {
    outcomeWarning = {
      code:'OUTCOMES_REGISTRATION_FAILED', severity:'warning', next:measurementFixes.OUTCOMES_REGISTRATION_FAILED,
      message:'Sanity published successfully, but the publication could not be saved to the outcomes ledger.',
    };
    console.warn(`${outcomeWarning.code}: ${outcomeWarning.message}`);
  }
  if (receipt) {
    try { unlinkSync(receiptPath(receipt.slug)); }
    catch (error) { throw new Error(`Sanity publish succeeded, but receipt removal failed; inspect the published document before retrying: ${(error as Error).message}`); }
  }
  try {
    const publishId = dispatchPublish();
    const deploy = await deployStatus(true, 600, publishId);
    const verification = draft._type === 'page' ? await verifyPage(draft, fetch, insertedKeys) : await verify(slug, api);
    if (!verification.valid) {
      const detail = JSON.stringify(verification);
      if (draft._type === 'page') throw new VerifyError('VERIFY_PAGE_FAILED', `Sanity publish succeeded, but live page verification failed: ${detail}`);
      throw new Error(`Live verification failed: ${detail}`);
    }
    return {dryRun:false,result,draftStatus,deploy,verification,outcomeWarning,...evidence};
  } catch (error) {
    if (error instanceof VerifyError && error.code === 'VERIFY_PAGE_FAILED') throw error;
    throw new Error(`Sanity publish succeeded, but deploy or verification failed: ${(error as Error).message}`);
  }
}
export async function verify(slug:string, api:Sanity = client(), request:typeof fetch = fetch) {
  const doc = await findDocument(api,slug);
  if (doc._type === 'page') return verifyPage(doc, request);
  if (doc._type !== 'blog') throw new VerifyError('VERIFY_UNSUPPORTED_TYPE', `verify does not support Sanity type ${doc._type}`);
  const path = doc.slug?.current; if (typeof path !== 'string' || !path.startsWith('/blog/')) throw new Error('Invalid blog slug');
  const base = 'https://www.flyballhub.com';
  const urls = [base+path, base+'/blog', base+'/sitemap.xml'];
  const responses = await Promise.all(urls.map(async url => { const response=await request(url,{signal:AbortSignal.timeout(20000)}); return {url,status:response.status,body:await response.text()}; }));
  const page = new JSDOM(responses[0].body).window.document;
  const index = new JSDOM(responses[1].body).window.document;
  const checks = {page:responses[0].status === 200, title:(page.querySelector('h1')?.textContent || '').trim() === doc.title, index:responses[1].status === 200 && [...index.querySelectorAll('a[href]')].some(a => new URL(a.getAttribute('href')!,base).pathname.replace(/\/$/,'') === path.replace(/\/$/,'')), sitemap:responses[2].status === 200 && responses[2].body.includes(base+path)};
  return {valid:Object.values(checks).every(Boolean),checks,urls};
}
export function classifyLink(url:string,status:number,finalUrl=url) {
  const original = new URL(url); const u = new URL(finalUrl); const host = u.hostname.toLowerCase();
  const originalHost = original.hostname.toLowerCase();
  const amazon = /(^|\.)amazon\.[a-z.]+$/.test(host) || /(^|\.)(amzn\.to|amzn\.com)$/.test(host);
  const awin = /(^|\.)(awin1\.com|awin\.com)$/.test(originalHost);
  const issues:string[]=[];
  if (amazon && u.searchParams.get('tag') !== 'flyballhub-21') issues.push('Missing Amazon tag flyballhub-21');
  if (amazon && /^\/s\/?$/.test(u.pathname)) issues.push('Amazon search URL; use an exact product page');
  if (awin && !original.searchParams.get('awc') && !original.searchParams.get('awinaffid')) issues.push('Missing Awin ID');
  const state = issues.length ? 'fail' : amazon && status === 503 ? 'unverified' : status >= 200 && status < 400 ? 'pass' : 'fail';
  return {url,finalUrl,status,state,issues,stock: amazon || awin ? 'unverified' : 'not-applicable'};
}
export class EvidenceError extends Error {}
export const MAX_EVIDENCE_DAYS = 14;

type EvidenceEntry = {
  checked: number;
  in_stock?: boolean;
  opened_in_browser?: boolean;
};

const londonDate = new Intl.DateTimeFormat('en-CA', {timeZone:'Europe/London', year:'numeric', month:'2-digit', day:'2-digit'});
const dayMs = 86400000;

function parseDay(value: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return NaN;
  const day = Date.parse(`${value}T00:00:00Z`);
  return Number.isFinite(day) && new Date(day).toISOString().slice(0,10) === value ? day : NaN;
}

// Keep the URL literal, including its affiliate tag, apart from a trailing slash in the path.
const evidenceUrl = (url: string) => url.replace(/^([^?#]*?)\/(?=[?#]|$)/, '$1');

function loadEvidence(file: string | undefined, on: number, days: number) {
  let input: unknown = [];
  if (file !== undefined) {
    try { input = JSON.parse(readFileSync(file, 'utf8')); }
    catch (error) { throw new EvidenceError(`Cannot read evidence: ${(error as Error).message}`); }
  }
  if (!Array.isArray(input)) throw new EvidenceError('Evidence must be an array');

  const byUrl = new Map<string, EvidenceEntry[]>();
  for (const entry of input) {
    if (typeof entry?.url !== 'string' || typeof entry.checked_at !== 'string') continue;
    const match = /^(\d{4}-\d{2}-\d{2})T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/.exec(entry.checked_at);
    if (!match || !Number.isFinite(parseDay(match[1]))) continue;
    const checked = Date.parse(entry.checked_at);
    if (!Number.isFinite(checked)) continue;
    const day = parseDay(londonDate.format(checked));
    if (day > on || on - day > days * dayMs) continue;

    const url = evidenceUrl(entry.url);
    const entries = byUrl.get(url) ?? [];
    entries.push({checked, in_stock:entry.in_stock, opened_in_browser:entry.opened_in_browser});
    byUrl.set(url, entries);
  }
  for (const entries of byUrl.values()) entries.sort((a,b) => b.checked - a.checked);
  return byUrl;
}

function confirms(entries: EvidenceEntry[], field: 'in_stock' | 'opened_in_browser') {
  const latest = entries[0];
  return latest?.[field] === true && entries.every(entry =>
    entry[field] !== false && (entry.checked !== latest.checked || entry[field] === true));
}

export async function linksVerify(input:string, api?:Sanity, options: {evidence?:string; on?:string; days?:number; request?:typeof fetch} = {}) {
  const today = londonDate.format(new Date());
  const on = parseDay(options.on ?? today);
  const days = options.days ?? 7;
  if (!Number.isFinite(on) || !Number.isInteger(days) || days < 0 || days > MAX_EVIDENCE_DAYS) throw new EvidenceError(`Invalid evidence date or days (days must be 0-${MAX_EVIDENCE_DAYS})`);
  if (on < parseDay(today)) throw new EvidenceError('Evidence date cannot be earlier than today in Europe/London');
  const evidence = loadEvidence(options.evidence, on, days);
  const request = options.request || fetch;
  let body:string;
  if (input.endsWith('.md')) {
    const draft = readDraft(input);
    body = [draft.content, ...parsePageInserts(draft.data.insert).map(insert => insert.body)].join('\n\n');
  }
  else { api ||= client(); const doc=await findDocument(api,input); body=toMarkdown(doc.richText); }
  const links:string[]=[];
  marked.walkTokens(marked.lexer(body), token => {if (token.type === 'link' && /^https?:\/\//i.test(token.href)) links.push(token.href);});
  // Lossless block comments can contain affiliate annotations and Studio-only blocks.
  for (const match of body.matchAll(/^<!-- flyball:block (.+) -->$/gm)) {
    const block=JSON.parse(match[1]);
    for (const mark of block.markDefs || []) { const href=mark.href || mark.customLink?.external; if (typeof href === 'string' && /^https?:\/\//i.test(href)) links.push(href); }
  }
  const results = await Promise.all([...new Set(links)].map(async url => {
    try {
      let res = await request(url, {method:'HEAD', redirect:'follow', signal:AbortSignal.timeout(15000)});
      if ([403,405].includes(res.status)) res = await request(url, {redirect:'follow', signal:AbortSignal.timeout(15000)});
      const result = classifyLink(url, res.status, res.url || url);
      const entries = evidence.get(evidenceUrl(url)) ?? [];
      const cleared: string[] = [];
      if (result.stock === 'unverified' && confirms(entries, 'in_stock')) {
        result.stock = 'verified';
        cleared.push('stock');
      }
      if ([403,503].includes(result.status) && !result.issues.length && confirms(entries, 'opened_in_browser')) {
        result.state = 'pass';
        cleared.push('browser');
      }
      return {...result, evidenceCleared:cleared};
    } catch (e) { return {url,status:0,state:'fail',issues:[(e as Error).message],evidenceCleared:[] as string[]}; }
  }));
  return {valid:results.every(r=>r.state === 'pass' && (!('stock' in r) || r.stock !== 'unverified')),results};
}
export async function diff(file:string,api:Sanity = client()) {
  const {data,content}=readDraft(file); const local=makeDocument({...data,sanity_id:undefined,_rev:undefined},content);
  const live=await findDocument(api,data.sanity_id || local.slug.current);
  const keys=new Set([...Object.keys(local),...Object.keys(live)].filter(k=>!k.startsWith('_') && k !== 'richText'));
  const fields=[...keys].sort().filter(k=>JSON.stringify(local[k]??null)!==JSON.stringify(live[k]??null)).map(k=>({field:k,local:local[k]??null,live:live[k]??null}));
  const localBody=toMarkdown(local.richText), liveBody=toMarkdown(live.richText);
  return {id:live._id,fields,body:{changed:localBody!==liveBody,local:localBody,live:liveBody}};
}
export async function validateFile(file:string,api?:Sanity, draft = readDraft(file)) {
  return validate(draft.data,draft.content,api || {query:(...args) => client().query(...args),mutate:(...args) => client().mutate(...args)});
}
