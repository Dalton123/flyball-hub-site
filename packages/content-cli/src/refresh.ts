import { isDeepStrictEqual } from 'node:util';
import { draftHash, receiptPath, saveReceipt, slugKey, type Receipt } from './receipt.js';
import { readDraft, toBlocks, toMarkdown } from './content.js';
import { ASSET_ID } from './image-source.js';
import { PageInsertError, parsePageInserts, planPageInserts } from './page-inserts.js';
import { client, findDocument, type Doc, type Sanity } from './sanity.js';

const allowed = new Set(['title', 'description', 'seoTitle', 'seoDescription']);
const controls = new Set(['sanity_id', 'target_slug', 'sanity_revision', 'fields', 'insert', 'slug', 'keywords', 'status', 'revision_type', 'contains_affiliates', 'image_candidates', 'sponsor_card', 'draft_review', 'sources', 'schema_markup']);

type AddedImage = { assetRef: string; after: { index: number; key?: string; type: string } | null };

const imageFields = new Set(['_type', '_key', 'asset', 'alt', 'caption']);
const visibleText = (text: string) => text.replace(/[\s\p{Cf}]/gu, '').length > 0;

function protectedBlock(block: Doc): boolean {
  // Tables are editable body content, like text.
  return (block._type !== 'block' && block._type !== 'table') ||
    (block.markDefs || []).some((mark: Doc) => mark.customLink?.isAffiliate || mark.customLink?.type === 'internal');
}

function references(blocks: Doc[], allowedAssets = new Set<object>()): Doc[] {
  const found: Doc[] = [];
  function visit(value: unknown) {
    if (!value || typeof value !== 'object') return;
    if (Array.isArray(value)) {
      value.forEach(visit);
      return;
    }
    const object = value as Doc;
    if ((object._ref || object._type === 'reference') && !allowedAssets.has(object)) found.push(object);
    // Preserve array order and ignore JSON property order. Check inside allowed assets too.
    for (const key of Object.keys(object).sort()) visit(object[key]);
  }
  visit(blocks);
  return found;
}

function checkRichText(live: Doc[], candidate: Doc[]): AddedImage[] {
  const protectedLive = live.filter(protectedBlock);
  const usedKeys = new Set(live.map(block => block._key));
  const keyCounts = new Map<unknown, number>();
  for (const block of candidate) keyCounts.set(block._key, (keyCounts.get(block._key) ?? 0) + 1);
  const allowedAssets = new Set<object>();
  const addedImages: AddedImage[] = [];
  const protectedError = 'Protected rich text blocks or annotations changed';
  let matched = 0;

  for (const [index, block] of candidate.entries()) {
    if (!protectedBlock(block)) continue;
    if (isDeepStrictEqual(block, protectedLive[matched])) {
      matched++;
      continue;
    }
    if (block._type !== 'image') throw new Error(protectedError);
    // A new image must be exactly the block `images use --after` writes: no extra fields can carry links or references.
    if (Object.keys(block).some(key => !imageFields.has(key))) throw new Error('New inline image has fields other than _type, _key, asset, alt and caption');
    // A live key means an existing block was edited, not added.
    if (usedKeys.has(block._key)) throw new Error(protectedError);
    if (typeof block._key !== 'string' || !block._key || (keyCounts.get(block._key) ?? 0) > 1) throw new Error('New inline image requires a unique _key');
    const asset = block.asset;
    const assetRef = asset?._ref;
    if (!asset || typeof asset !== 'object' || Object.keys(asset).length !== 2 || asset._type !== 'reference' || typeof assetRef !== 'string' || !ASSET_ID.test(assetRef)) {
      throw new Error('New inline image requires a Sanity image asset reference');
    }
    if (typeof block.alt !== 'string' || !visibleText(block.alt)) throw new Error('New inline image requires alt text');
    if ('caption' in block && typeof block.caption !== 'string') throw new Error('New inline image caption must be text');

    usedKeys.add(block._key);
    allowedAssets.add(block.asset);
    const previous = candidate[index - 1];
    addedImages.push({ assetRef, after: previous ? { index: index - 1, key: previous._key, type: previous._type } : null });
  }
  if (matched !== protectedLive.length) throw new Error(protectedError);
  if (!isDeepStrictEqual(references(live), references(candidate, allowedAssets))) throw new Error('Protected references changed');
  return addedImages;
}

/** Field selection is explicit; omitted fields never acquire generated defaults. */
export function refreshCandidate(live: Doc, data: Doc, body: string) {
  if (!live._id || live._id.startsWith('drafts.') || !live._rev) throw new Error('Published ID and revision required');
  if ('slug' in data && (typeof data.slug !== 'string' || !data.slug || ![live.slug?.current, live.slug?.current?.split('/').pop()].includes(data.slug))) {
    throw new Error('Published slug does not match slug');
  }
  const inserts = parsePageInserts(data.insert);
  const selected = data.fields === undefined && inserts.length ? [] : data.fields;
  if (!Array.isArray(selected) || (!selected.length && !inserts.length)) throw new Error('frontmatter fields must explicitly list the fields to change');
  for (const field of selected) {
    if (typeof field !== 'string' || (!allowed.has(field) && field !== 'richText')) throw new Error(`Field not allowed: ${field}`);
    if (field !== 'richText' && !(field in data)) throw new Error(`Missing selected field: ${field}`);
  }
  for (const key of Object.keys(data)) if (!controls.has(key) && !selected.includes(key)) throw new Error(`Unselected frontmatter field: ${key}`);
  const set: Doc = {};
  let addedImages: AddedImage[] = [];
  for (const field of selected) {
    if (field === 'richText') {
      const blocks = toBlocks(body);
      const liveBlocks = live.richText || [];
      addedImages = checkRichText(liveBlocks, blocks);
      if (toMarkdown(liveBlocks).trim() !== body.trim()) set.richText = blocks;
    } else if (JSON.stringify(live[field]) !== JSON.stringify(data[field])) set[field] = data[field];
  }
  const pageInsertPlan = inserts.length ? planPageInserts(live, inserts) : undefined;
  if (pageInsertPlan?.changed) set.pageBuilder = pageInsertPlan.pageBuilder;
  const noChange = !Object.keys(set).length;
  if (!noChange && data.sanity_revision && data.sanity_revision !== live._rev) {
    if (inserts.length) throw new PageInsertError('PAGE_INSERT_REVISION_CONFLICT', 'Published revision has moved');
    throw new Error('Published revision has moved');
  }
  if (noChange && !pageInsertPlan) throw new Error('Refresh is a no-op');
  const fields = Object.entries(set).map(([field, after]) => ({field, before: live[field] ?? null, after}));
  const copy = Object.fromEntries(Object.entries(live).filter(([key]) => !key.startsWith('_')));
  const draft: Doc = {...copy, ...set, _type:live._type, _id:`drafts.${live._id}`};
  return {
    fields, mutation: noChange ? [] : [{create: draft}], publishedRevision: live._rev, atomicRevisionGuard: false,
    ...(addedImages.length && {addedImages}),
    ...(pageInsertPlan && {
      status: noChange ? 'already_applied' as const : 'planned' as const,
      pageBuilder: pageInsertPlan.report,
      publishRevisionGuard: {id:live._id, ifRevisionID:live._rev},
    }),
  };
}
export async function refresh(file: string, dry: boolean, api: Sanity = client()) {
  const {data, content} = readDraft(file);
  if (!data.sanity_id && !data.target_slug) throw new Error('Frontmatter requires sanity_id or target_slug');
  const live = await findDocument(api, data.sanity_id || data.target_slug);
  if (data.sanity_id && live._id !== data.sanity_id) throw new Error('Published ID does not match sanity_id');
  if (data.target_slug && ![live.slug?.current, live.slug?.current?.split('/').pop()].includes(data.target_slug)) throw new Error('Published slug does not match target_slug');
  const result = refreshCandidate(live, data, content);
  if (result.status === 'already_applied') return {dryRun:dry, id:live._id, ...result};
  const existing = await api.query<Doc | null>('*[_id == $id][0]', {id:`drafts.${live._id}`}, true);
  if (existing) throw new Error('Existing draft found; refusing to overwrite it');
  if (result.addedImages?.length) {
    const ids = [...new Set(result.addedImages.map(image => image.assetRef))];
    const found = await api.query<string[]>('*[_type == "sanity.imageAsset" && _id in $ids]._id', {ids}, true);
    const missing = ids.filter(id => !(found || []).includes(id));
    if (missing.length) throw new Error(`New inline image asset not found in Sanity: ${missing.join(', ')}`);
  }
  const slug = slugKey(live.slug?.current || data.target_slug || '');
  const receipt: Receipt = {version:1, id:live._id, slug, baseRevision:live._rev, fields:result.fields, draftHash:draftHash(result.mutation[0].create)};
  const path = receiptPath(slug);
  if (dry) return {dryRun:true, id:live._id, ...result, receiptPath:path, receipt};
  saveReceipt(receipt);
  try { return {dryRun:false, id:live._id, receiptPath:path, receipt, result:await api.mutate(result.mutation), ...(result.addedImages && {addedImages:result.addedImages}), ...(result.pageBuilder && {status:'staged',pageBuilder:result.pageBuilder})}; }
  catch (error) { throw new Error(`Draft creation failed or its outcome is unknown; receipt retained at ${path}. Inspect Sanity before removing it: ${(error as Error).message}`); }
}
