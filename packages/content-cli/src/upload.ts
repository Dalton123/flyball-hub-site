// `images use`: put a reviewed image into Sanity and make it the draft's hero.
import { readFileSync, writeFileSync } from 'node:fs';
import { basename, extname } from 'node:path';
import matter from 'gray-matter';
import { client, uploadImageAsset, type Sanity, type Upload } from './sanity.js';
import { key } from './images.js';

const ASSET_ID = /^image-[a-f0-9]{40}-\d+x\d+-[a-z0-9]+$/;
const PEXELS_PAGE = /^https:\/\/(?:www\.)?pexels\.com\/photo\/(?:[^/]*-)?(\d+)\/?$/;
const TYPES: Record<string, string> = { '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp' };

type Resolved = { assetId?: string; bytes?: Uint8Array; contentType?: string; filename?: string; credit?: string; sourceUrl?: string };

export async function resolveImage(source: string, request: typeof fetch = fetch, pexelsKey = key('PEXELS_API_KEY', 'flyball-hub/.pexels-api-key')): Promise<Resolved> {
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
    const res = await request(url, { signal: AbortSignal.timeout(60000) });
    const contentType = (res.headers.get('content-type') || '').split(';')[0];
    if (!res.ok || !contentType.startsWith('image/')) throw new Error(`Not an image: ${url} (HTTP ${res.status}, ${contentType || 'no type'})`);
    return { bytes: new Uint8Array(await res.arrayBuffer()), contentType, filename: basename(new URL(url).pathname) || 'image', credit, sourceUrl: source };
  }
  const contentType = TYPES[extname(url).toLowerCase()];
  if (!contentType) throw new Error(`Unsupported image file: ${url}`);
  return { bytes: readFileSync(url), contentType, filename: basename(url) };
}

export async function useImage(file: string, source: string, opts: { alt: string; credit?: string; dryRun?: boolean }, api: Sanity = client(), request: typeof fetch = fetch, upload: Upload = uploadImageAsset) {
  const alt = opts.alt.trim();
  const draft = matter(readFileSync(file, 'utf8'));
  if (!alt) throw new Error('Alt text is required');
  if (alt.toLowerCase() === String(draft.data.title || '').trim().toLowerCase()) throw new Error('Alt text repeats the title; describe what the image shows');
  const image = await resolveImage(source, request);
  const credit = opts.credit || image.credit;
  if (!credit && !image.assetId) throw new Error('Give --credit for an image from outside the Sanity library');
  if (opts.dryRun) return { file, source, alt, credit: credit || null, wouldUpload: !image.assetId, assetId: image.assetId || null };
  const assetId = image.assetId || await upload(image.bytes!, image.contentType!, image.filename!);
  const set: Record<string, unknown> = { altText: alt };
  if (credit) set.creditLine = credit;
  if (image.sourceUrl) set.source = { name: new URL(image.sourceUrl).hostname.replace(/^www\./, ''), url: image.sourceUrl };
  await api.mutate([{ patch: { id: assetId, set } }]);
  draft.data.image = { asset: { _ref: assetId }, alt };
  if (credit) draft.data.image_credit = credit;
  writeFileSync(file, matter.stringify(draft.content, draft.data));
  return { file, assetId, alt, credit: credit || null };
}
