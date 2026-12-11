// `images use`: attach a licensed Sanity image to the draft.
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { basename, extname } from 'node:path';
import matter from 'gray-matter';
import { client, uploadImageAsset, type Sanity, type Upload } from './sanity.js';
import { key } from './images.js';
import { inlinePlacement } from './image-layout.js';

const ASSET_ID = /^image-[a-f0-9]{40}-\d+x\d+-[a-z0-9]+$/;
const PEXELS_PAGE = /^https:\/\/(?:www\.)?pexels\.com\/photo\/(?:[^/]*-)?(\d+)\/?$/;
const LICENSED_HOSTS = new Set(['pexels.com', 'www.pexels.com', 'images.pexels.com', 'unsplash.com', 'www.unsplash.com', 'images.unsplash.com']);
const UNCONFIRMED = /\b(?:unverified|unlicensed|unconfirmed|no (?:licen[cs]e|permission)|(?:licen[cs]e|permission) (?:pending|required|unknown|needed|not (?:confirmed|granted))|confirm permission)\b/i;
const UNKNOWN_LICENCE = /^(?:none|unknown|pending|tbd|n\/?a|[-?])$/i;
const HOST_CREDIT = /\b(?:Pexels|Unsplash)\b/i;
const LICENSED_CREDIT = /\b(?:licensed (?:by|from|under)|licen[cs]e(?::\s*|\s+)(?:https?:|granted)|CC[ -](?:BY|SA|NC|ND)\b|CC0|creative commons|public domain|(?:used )?with (?:written )?permission|permission (?:confirmed|granted))\b/i;
const TYPES: Record<string, string> = { '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp' };

export class ImageSafetyError extends Error { code = 'IMAGE_UNSAFE'; next = 'Choose a permission-cleared candidate with alt text and credit.'; }

type Resolved = { assetId?: string; bytes?: Uint8Array; contentType?: string; filename?: string; credit?: string; sourceUrl?: string };

function licensedSource(source: string) {
  if (!source.startsWith('https://')) return false;
  try {
    const url = new URL(source);
    return !url.username && !url.password && !url.port && LICENSED_HOSTS.has(url.hostname);
  } catch { return false; }
}

function permissionUnconfirmed(tags: unknown) {
  return Array.isArray(tags) && tags.some(tag => typeof tag === 'string' && tag.trim().toLowerCase() === 'permission-unconfirmed');
}

const text = (value: unknown) => typeof value === 'string' ? value.trim() : '';

type Asset = {tags?: string[]; creditLine?: string; source?: {url?: string}};
const assetTags = '"tags":opt.media.tags[]->name.current';

export async function resolveImage(source: string, request: typeof fetch = fetch, pexelsKey = key('PEXELS_API_KEY', 'flyball-hub/.pexels-api-key'), licensedOnly = false): Promise<Resolved> {
  if (ASSET_ID.test(source)) return { assetId: source };
  let url = source; let credit: string | undefined;
  const pexels = PEXELS_PAGE.exec(source);
  if (pexels) {
    if (!pexelsKey) throw new Error('A Pexels page needs a Pexels API key');
    const res = await request(`https://api.pexels.com/v1/photos/${pexels[1]}`, { headers: { Authorization: pexelsKey }, signal: AbortSignal.timeout(15000) });
    if (!res.ok) throw new Error(`Pexels photo ${pexels[1]}: HTTP ${res.status}`);
    const photo = await res.json() as { src: { large2x: string }; photographer: string };
    url = photo.src.large2x; credit = `${photo.photographer} / Pexels, Pexels licence`;
  }
  if (/^https:\/\//.test(url)) {
    if (licensedOnly && !licensedSource(url)) throw new ImageSafetyError('Image download is outside the licensed source');
    const res = await request(url, { signal: AbortSignal.timeout(60000) });
    if (licensedOnly && res.url && !licensedSource(res.url)) throw new ImageSafetyError('Image download redirected outside the licensed source');
    const contentType = (res.headers.get('content-type') || '').split(';')[0];
    if (!res.ok || !contentType.startsWith('image/')) throw new Error(`Not an image: ${url} (HTTP ${res.status}, ${contentType || 'no type'})`);
    return { bytes: new Uint8Array(await res.arrayBuffer()), contentType, filename: basename(new URL(url).pathname) || 'image', credit, sourceUrl: source };
  }
  const contentType = TYPES[extname(url).toLowerCase()];
  if (!contentType) throw new Error(`Unsupported image file: ${url}`);
  return { bytes: readFileSync(url), contentType, filename: basename(url) };
}

type ImageUseResult = {
  file: string; assetId: string | null; alt: string; credit: string; source?: string; wouldUpload?: boolean;
  after?: string; status?: 'planned' | 'already_present' | 'inserted';
};

export async function useImage(file: string, source: string, opts: { alt: string; credit?: string; dryRun?: boolean; after?: string }, api?: Sanity, request: typeof fetch = fetch, upload: Upload = uploadImageAsset): Promise<ImageUseResult> {
  const alt = opts.alt.trim();
  const original = readFileSync(file, 'utf8');
  const draft = matter(original);
  const placement = opts.after === undefined ? undefined : inlinePlacement(draft.data, draft.content, opts.after);
  if (placement && !original.endsWith(draft.content)) throw new Error('Could not locate the draft body');
  if (!alt) throw new ImageSafetyError('Alt text is required');
  if (alt.toLowerCase() === text(draft.data.title).toLowerCase()) throw new ImageSafetyError('Alt text repeats the title; describe what the image shows');

  const candidates = draft.data.image_candidates;
  const matches = Array.isArray(candidates) ? candidates.filter(c =>
    c && [c.asset, c.assetRef, c.url, c.imageUrl, c.path].includes(source)) : [];
  const candidate = matches[0];
  const candidateCredit = text(candidate?.credit);
  const requestedCredit = text(opts.credit);
  let credit = requestedCredit || candidateCredit;
  // Set when a Pexels or Unsplash credit is the only licence evidence: then the image actually fetched must come from that host.
  let needsLicensedHost = false;
  if (candidate) {
    if (matches.some(c => permissionUnconfirmed(c.tags) || UNCONFIRMED.test([c.licence, c.credit, c.note].join(' ')))) {
      throw new ImageSafetyError('Candidate permission is unconfirmed');
    }
    const licence = text(candidate.licence);
    const licenceGiven = Boolean(licence) && !UNKNOWN_LICENCE.test(licence);
    if (!licenceGiven && !LICENSED_CREDIT.test(candidateCredit)) {
      if (!HOST_CREDIT.test(candidateCredit)) throw new ImageSafetyError('Candidate needs a licence or confirmed permission');
      needsLicensedHost = true;
    }
    if (!text(candidate.alt) || !candidateCredit) throw new ImageSafetyError('Candidate needs alt text and credit');
    if (requestedCredit && requestedCredit !== candidateCredit) throw new ImageSafetyError('--credit must match the candidate credit');
  }
  if (UNCONFIRMED.test(credit)) throw new ImageSafetyError('Image credit indicates unconfirmed permission');

  const candidateAsset = candidate?.url === source
    ? [candidate.asset, candidate.assetRef].find(value => ASSET_ID.test(text(value)))
    : undefined;
  const assetRef = ASSET_ID.test(source) ? source : candidateAsset;
  let storedCredit = '';
  if (assetRef) {
    api ??= client();
    const asset = await api.query<Asset | null>(`*[_type == "sanity.imageAsset" && _id == $id][0]{${assetTags},creditLine,source}`, {id:assetRef});
    if (!asset || permissionUnconfirmed(asset.tags) || UNCONFIRMED.test(text(asset.creditLine))) throw new ImageSafetyError('Sanity asset permission is unconfirmed');
    if (!candidate && !licensedSource(asset.source?.url || '')) throw new ImageSafetyError('Choose a draft image candidate or an image from a licensed source');
    if (needsLicensedHost && !licensedSource(asset.source?.url || '')) throw new ImageSafetyError('Candidate needs a licence or confirmed permission: a Pexels or Unsplash credit only counts for an image from that site');
    storedCredit = text(asset.creditLine);
  } else {
    if (!candidate && !licensedSource(source)) throw new ImageSafetyError('Choose a draft image candidate or an image from a licensed source');
    if (needsLicensedHost && !licensedSource(source)) throw new ImageSafetyError('Candidate needs a licence or confirmed permission: a Pexels or Unsplash credit only counts for an image from that site');
  }
  // An existing asset keeps its stored credit; nothing here may overwrite it.
  const keepStored = () => {
    if (!storedCredit) return;
    if (requestedCredit && requestedCredit !== storedCredit) throw new ImageSafetyError('--credit must match the asset\'s stored credit');
    credit = storedCredit;
  };
  keepStored();
  if (!credit && !PEXELS_PAGE.test(source)) throw new ImageSafetyError('Give --credit for the image');

  const image = await resolveImage(assetRef || source, request, undefined, !candidate || needsLicensedHost);
  credit ||= text(image.credit);
  if (!credit || UNCONFIRMED.test(credit)) throw new ImageSafetyError('Give a credit confirming the image can be used');
  api ??= client();
  const sha1 = image.bytes && createHash('sha1').update(image.bytes).digest('hex');
  if (sha1) {
    // Sanity deduplicates uploads. Check the existing asset before sending matching bytes.
    const assets = await api.query<Asset[]>(`*[_type == "sanity.imageAsset" && sha1hash == $sha1]{${assetTags},creditLine}`, {sha1});
    if (assets.some(asset => permissionUnconfirmed(asset.tags) || UNCONFIRMED.test(text(asset.creditLine)))) throw new ImageSafetyError('Matching Sanity asset permission is unconfirmed');
    storedCredit = assets.map(asset => text(asset.creditLine)).find(Boolean) || storedCredit;
    keepStored();
  }
  const existing = placement?.assets.find(id => image.assetId ? id === image.assetId : id.startsWith(`image-${sha1}-`));
  if (placement && existing) return {
    file, source, alt, credit, after: placement.heading, assetId: existing, status: 'already_present',
    ...(opts.dryRun && { wouldUpload: false }),
  };
  if (opts.dryRun) return {
    file, source, alt, credit, wouldUpload: !image.assetId, assetId: image.assetId || null,
    ...(placement && { after: placement.heading, status: 'planned' }),
  };
  if (placement && readFileSync(file, 'utf8') !== original) throw new Error('Draft changed while preparing the inline image; retry with the current draft');
  const assetId = image.assetId || await upload(image.bytes!, image.contentType!, image.filename!);
  const set: Record<string, unknown> = { altText: alt };
  if (image.sourceUrl) set.source = { name: new URL(image.sourceUrl).hostname.replace(/^www\./, ''), url: image.sourceUrl };
  // setIfMissing: a credit stored by anyone, even after the lookup above, is never overwritten.
  await api.mutate([{ patch: { id: assetId, set, setIfMissing: { creditLine: credit } } }]);
  const saved = text((await api.query<Asset | null>(`*[_type == "sanity.imageAsset" && _id == $id][0]{creditLine}`, {id:assetId}))?.creditLine);
  if (saved && saved !== credit) {
    if (requestedCredit && requestedCredit !== saved) throw new ImageSafetyError('--credit must match the asset\'s stored credit');
    credit = saved;
  }
  if (placement) {
    if (readFileSync(file, 'utf8') !== original) throw new Error('Draft changed while preparing the inline image; retry with the current draft');
    const block = {
      _type: 'image', _key: createHash('sha256').update(`${placement.heading}\0${assetId}`).digest('hex').slice(0, 12),
      asset: { _type: 'reference', _ref: assetId }, alt, caption: credit,
    };
    const offset = original.length - draft.content.length + placement.offset;
    const newline = draft.content.includes('\r\n') ? '\r\n' : '\n';
    const before = original.slice(0, offset);
    const after = original.slice(offset);
    const separator = after.startsWith(newline + newline) ? '' : after.startsWith(newline) ? newline : newline + newline;
    const json = JSON.stringify(block).replaceAll('-->', '--\\u003e');
    writeFileSync(file, `${before}${newline}${newline}<!-- flyball:block ${json} -->${separator}${after}`);
    return { file, assetId, alt, credit, after: placement.heading, status: 'inserted' };
  }
  draft.data.image = { asset: { _ref: assetId }, alt };
  draft.data.image_credit = credit;
  writeFileSync(file, matter.stringify(draft.content, draft.data));
  return { file, assetId, alt, credit };
}
