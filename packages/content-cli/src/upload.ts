// `images use`: attach a licensed Sanity image to the draft.
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import matter from 'gray-matter';
import { client, uploadImageAsset, type Sanity, type Upload } from './sanity.js';
import { imageSubject, inlinePlacement } from './image-layout.js';
import {
  ASSET_ID, PEXELS_PAGE, ImageSafetyError, HOST_CREDIT, LICENSED_CREDIT, UNKNOWN_LICENCE, UNCONFIRMED,
  assetTags, assertNotRetailer, licensedSource, permissionUnconfirmed, readLicensedAsset, requireLicensedSource, resolveImage, text, type Asset,
} from './image-source.js';
import { candidateMatches, checkBinds, imageDigest, type Candidate } from './image-candidate.js';

export { resolveImage } from './image-source.js';

export const imageUseWarnings = {
  IMAGE_HERO_UNCHECKED: 'During drafting, use images candidate add to check future hero image candidates.',
};

type ImageUseResult = {
  file: string; assetId: string | null; alt: string; credit: string; source?: string; wouldUpload?: boolean;
  after?: string; position?: ReturnType<typeof inlinePlacement>['position']; status?: 'planned' | 'already_present' | 'inserted';
  legacyHero?: boolean;
};

export async function useImage(file: string, source: string, opts: { alt: string; credit?: string; dryRun?: boolean; after?: string }, api?: Sanity, request: typeof fetch = fetch, upload: Upload = uploadImageAsset): Promise<ImageUseResult> {
  const alt = opts.alt.trim();
  const original = readFileSync(file, 'utf8');
  const draft = matter(original, {});
  const placement = opts.after === undefined ? undefined : inlinePlacement(draft.data, draft.content, opts.after);
  if (placement && !original.endsWith(draft.content)) throw new Error('Could not locate the draft body');
  if (!alt) throw new ImageSafetyError('Alt text is required');
  if (alt.toLowerCase() === text(draft.data.title).toLowerCase()) throw new ImageSafetyError('Alt text repeats the title; describe what the image shows');

  assertNotRetailer(source);
  const candidates: Candidate[] = Array.isArray(draft.data.image_candidates) ? draft.data.image_candidates : [];
  const matches = candidates.filter(candidate => candidateMatches(candidate, source, placement?.heading));
  // A checked entry always wins over an unchecked duplicate, so a legacy entry can't shadow a check.
  const checkedMatches = matches.filter(match => match.checked != null);
  if (checkedMatches.length > 1) {
    throw new ImageSafetyError('More than one checked candidate matches this source and placement; keep one', 'IMAGE_CANDIDATE_AMBIGUOUS');
  }
  const candidate = checkedMatches[0] ?? matches[0];
  for (const match of matches) for (const value of [match.url, match.imageUrl, match.path]) assertNotRetailer(text(value));
  if (placement || candidate) requireLicensedSource(source);
  if (placement && !candidate) {
    throw new ImageSafetyError('No recorded inline candidate matches this source and heading', 'IMAGE_CANDIDATE_REQUIRED');
  }
  // A hero with no candidate, or a legacy candidate without a check, is still allowed: it is reported as unchecked.
  const legacyHero = Boolean(!placement && candidate?.checked == null);
  if (candidate && !legacyHero) {
    if (text(candidate.alt) !== alt) throw new ImageSafetyError('Image needs an on-topic check for the recorded alt text', 'IMAGE_CHECK_REQUIRED');
    if (candidate.checked?.subject && candidate.checked.subject !== imageSubject(draft.data)) {
      throw new ImageSafetyError('The post subject changed since the image was checked', 'IMAGE_CANDIDATE_CHANGED');
    }
    if (!checkBinds(candidate, source, alt, placement?.heading, imageSubject(draft.data))) {
      throw new ImageSafetyError('The stored check was not made for this source, alt text and placement', 'IMAGE_CHECK_REQUIRED');
    }
  }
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
    const asset = await readLicensedAsset(api, assetRef);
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

  const image = await resolveImage(assetRef || source, request, undefined, true);
  if (candidate?.checked?.imageSha256 && image.bytes && imageDigest(image.bytes) !== candidate.checked.imageSha256) {
    throw new ImageSafetyError('Image bytes changed since the photo was checked', 'IMAGE_CANDIDATE_CHANGED');
  }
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
    file, source, alt, credit, after: placement.heading, position: placement.position, assetId: existing, status: 'already_present',
    ...(opts.dryRun && { wouldUpload: false }),
  };
  if (opts.dryRun) return {
    file, source, alt, credit, wouldUpload: !image.assetId, assetId: image.assetId || null,
    ...(placement && { after: placement.heading, position: placement.position, status: 'planned' }),
    ...(legacyHero && { legacyHero }),
  };
  if (placement && readFileSync(file, 'utf8') !== original) throw new ImageSafetyError('Draft changed while preparing the inline image', 'IMAGE_DRAFT_CHANGED');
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
    if (readFileSync(file, 'utf8') !== original) throw new ImageSafetyError('Draft changed while preparing the inline image', 'IMAGE_DRAFT_CHANGED');
    const block = {
      _type: 'image', _key: createHash('sha256').update(`${placement.heading}\0${assetId}`).digest('hex').slice(0, 12),
      asset: { _type: 'reference', _ref: assetId }, alt, caption: credit,
    };
    const offset = original.length - draft.content.length + placement.offset;
    const newline = draft.content.includes('\r\n') ? '\r\n' : '\n';
    const before = original.slice(0, offset);
    const after = original.slice(offset);
    const separator = after.startsWith(newline + newline) ? '' : after.startsWith(newline) ? newline : newline + newline;
    const json = JSON.stringify(block).replaceAll('-->', '--\\u003e')
      .replaceAll('\u2028', '\\u2028').replaceAll('\u2029', '\\u2029');
    writeFileSync(file, `${before}${newline}${newline}<!-- flyball:block ${json} -->${separator}${after}`);
    return { file, assetId, alt, credit, after: placement.heading, position: placement.position, status: 'inserted' };
  }
  draft.data.image = { asset: { _ref: assetId }, alt };
  draft.data.image_credit = credit;
  writeFileSync(file, matter.stringify(draft.content, draft.data));
  return { file, assetId, alt, credit, ...(legacyHero && { legacyHero }) };
}
