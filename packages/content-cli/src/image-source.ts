import { readFileSync } from 'node:fs';
import { basename, extname } from 'node:path';
import { key } from './images.js';
import type { Sanity } from './sanity.js';

export const ASSET_ID = /^image-[a-f0-9]{40}-\d+x\d+-[a-z0-9]+$/;
export const PEXELS_PAGE = /^https:\/\/(?:www\.)?pexels\.com\/photo\/(?:[^/]*-)?(\d+)\/?$/;
const LICENSED_HOSTS = new Set(['pexels.com', 'www.pexels.com', 'images.pexels.com', 'unsplash.com', 'www.unsplash.com', 'images.unsplash.com']);
export const UNCONFIRMED = /\b(?:unverified|unlicensed|unconfirmed|no (?:licen[cs]e|permission)|(?:licen[cs]e|permission) (?:pending|required|unknown|needed|not (?:confirmed|granted))|confirm permission)\b/i;
export const UNKNOWN_LICENCE = /^(?:none|unknown|pending|tbd|n\/?a|[-?])$/i;
export const HOST_CREDIT = /\b(?:Pexels|Unsplash)\b/i;
export const LICENSED_CREDIT = /\b(?:licensed (?:by|from|under)|licen[cs]e(?::\s*|\s+)(?:https?:|granted)|CC[ -](?:BY|SA|NC|ND)\b|CC0|creative commons|public domain|(?:used )?with (?:written )?permission|permission (?:confirmed|granted))\b/i;
const TYPES: Record<string, string> = { '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp' };

export const imageSafetyFixes = {
  IMAGE_UNSAFE: 'Choose a permission-cleared candidate with alt text and credit.',
  IMAGE_RETAILER_SOURCE: 'Choose a permission-cleared Sanity asset or a photo from Pexels or Unsplash.',
  IMAGE_SOURCE_NOT_ALLOWED: 'Choose a permission-cleared Sanity asset or a Pexels or Unsplash image.',
  IMAGE_CANDIDATE_REQUIRED: 'During drafting, record a checked candidate for this source and heading using images candidate add.',
  IMAGE_CANDIDATE_AMBIGUOUS: 'Remove the duplicate image_candidates entries for this source and placement, then run images candidate add again.',
  IMAGE_CHECK_REQUIRED: 'During drafting, run images candidate add again with the intended photo and alt text.',
  IMAGE_CANDIDATE_CHANGED: 'During drafting, run images candidate add to check the updated image or post subject.',
  IMAGE_DRAFT_CHANGED: 'Read the current draft and retry with its current heading and candidate.',
};

export class ImageSafetyError extends Error {
  constructor(message: string, public code: keyof typeof imageSafetyFixes = 'IMAGE_UNSAFE') { super(message); }
  get next() { return imageSafetyFixes[this.code]; }
}

type Download = {bytes: Uint8Array; contentType: string; filename: string};
type Resolved = Partial<Download> & { assetId?: string; credit?: string; sourceUrl?: string };

function urlFor(source: string) {
  try { return new URL(source); } catch { return undefined; }
}

export function assertNotRetailer(source: string) {
  const segments = urlFor(source)?.hostname.toLowerCase().split('.') ?? [];
  if (segments.some(part => /^(?:amazon|amzn|media-amazon|images-amazon|ssl-images-amazon|awin1?|ebayimg)$/.test(part))) {
    throw new ImageSafetyError('Retailer image sources are blocked', 'IMAGE_RETAILER_SOURCE');
  }
}

export function licensedSource(source: string) {
  const url = urlFor(source);
  return Boolean(url && url.protocol === 'https:' && !url.username && !url.password && !url.port && LICENSED_HOSTS.has(url.hostname));
}

export function requireLicensedSource(source: string) {
  assertNotRetailer(source);
  if (!ASSET_ID.test(source) && !licensedSource(source)) {
    throw new ImageSafetyError('Image source is outside Sanity, Pexels and Unsplash', 'IMAGE_SOURCE_NOT_ALLOWED');
  }
}

export function providerLicence(source: string) {
  if (!licensedSource(source)) return '';
  return new URL(source).hostname.endsWith('pexels.com')
    ? 'Pexels License: https://www.pexels.com/license/'
    : 'Unsplash License: https://unsplash.com/license';
}

export function permissionUnconfirmed(tags: unknown) {
  return Array.isArray(tags) && tags.some(tag => typeof tag === 'string' && tag.trim().toLowerCase() === 'permission-unconfirmed');
}

export const text = (value: unknown) => typeof value === 'string' ? value.trim() : '';
export type Asset = {tags?: string[]; creditLine?: string; url?: string; source?: {url?: string; license?: string}};
export const assetTags = '"tags":opt.media.tags[]->name.current';

export async function readLicensedAsset(api: Sanity, assetId: string) {
  const asset = await api.query<Asset | null>(`*[_type == "sanity.imageAsset" && _id == $id][0]{${assetTags},creditLine,source,url}`, {id:assetId});
  if (!asset || permissionUnconfirmed(asset.tags) || UNCONFIRMED.test(text(asset.creditLine))) {
    throw new ImageSafetyError('Sanity asset permission is unconfirmed');
  }
  assertNotRetailer(asset.source?.url || '');
  return asset;
}

export async function downloadImage(source: string, request: typeof fetch, allowed?: (url: string) => boolean): Promise<Download> {
  const signal = AbortSignal.timeout(60000);
  const check = (url: string) => {
    assertNotRetailer(url);
    if (allowed && !allowed(url)) throw new ImageSafetyError('Image download is outside the licensed source', 'IMAGE_SOURCE_NOT_ALLOWED');
  };
  let url = source;
  for (let redirects = 0; redirects <= 5; redirects++) {
    check(url);
    const res = await request(url, { signal, redirect: 'manual' });
    if (res.url) check(res.url);
    const location = res.headers.get('location');
    if (res.status >= 300 && res.status < 400 && location) {
      await res.body?.cancel();
      url = new URL(location, url).href;
      continue;
    }
    const contentType = (res.headers.get('content-type') || '').split(';')[0];
    if (!res.ok || !contentType.startsWith('image/')) throw new Error(`Not an image (HTTP ${res.status}, ${contentType || 'no type'})`);
    return { bytes: new Uint8Array(await res.arrayBuffer()), contentType, filename: basename(new URL(url).pathname) || 'image' };
  }
  throw new ImageSafetyError('Image source redirected too many times');
}

export function downloadSanityImage(source: string, request: typeof fetch) {
  return downloadImage(source, request, value => {
    const url = urlFor(value);
    return Boolean(url && url.protocol === 'https:' && url.hostname === 'cdn.sanity.io' &&
      !url.username && !url.password && !url.port && url.pathname.startsWith('/images/'));
  });
}

export async function resolveImage(source: string, request: typeof fetch = fetch, pexelsKey = key('PEXELS_API_KEY', 'flyball-hub/.pexels-api-key'), licensedOnly = false): Promise<Resolved> {
  assertNotRetailer(source);
  if (licensedOnly) requireLicensedSource(source);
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
  if (urlFor(url)?.protocol === 'https:') {
    return { ...await downloadImage(url, request, licensedOnly ? licensedSource : undefined), credit, sourceUrl: source };
  }
  assertNotRetailer(url);
  if (licensedOnly) requireLicensedSource(url);
  const contentType = TYPES[extname(url).toLowerCase()];
  if (!contentType) throw new Error(`Unsupported image file: ${url}`);
  return { bytes: readFileSync(url), contentType, filename: basename(url) };
}
