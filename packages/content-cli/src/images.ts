import { generateCover } from './cover.js';
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { client, type Doc, type Sanity } from './sanity.js';

export function key(env: string, path: string): string | undefined {
  if (process.env[env]) return process.env[env];
  try { return readFileSync(join(homedir(), '.config', path), 'utf8').trim() || undefined; } catch { return undefined; }
}
export function chooseAsset(assets: Doc[], query: string, tags: string[]) {
  const words = query.toLowerCase().match(/[a-z]{4,}/g) || [];
  const ranked = assets.flatMap(asset => {
    const names: string[] = (asset.tags || []).filter((x: unknown): x is string => typeof x === 'string').map((x: string) => x.trim().toLowerCase());
    if (names.includes('hold-child-face') || names.includes('permission-unconfirmed')) return [];
    const text = [asset.originalFilename, asset.altText, asset.title, ...names].join(' ').toLowerCase();
    const matchingTags = tags.filter(tag => names.includes(tag.toLowerCase())).length;
    const matchingWords = words.filter(word => text.includes(word)).length;
    if (tags.length ? matchingTags !== tags.length : !matchingWords) return [];
    return [{asset, score: matchingTags * 10 + matchingWords + (names.includes('flyball') ? 3 : 0)}];
  }).sort((a,b) => b.score - a.score);
  return ranked[0]?.asset;
}
type StockCandidate = {
  source: string; url?: string; imageUrl?: string; alt: string | null; credit: string | null; licence: string;
};
type StockProvider = {
  name: string;
  search: (query: string, request: typeof fetch, keys?: {unsplash?: string; pexels?: string})
    => Promise<StockCandidate | 'no key' | undefined>;
};

const stockProviders: StockProvider[] = [
  {
    name: 'Unsplash',
    async search(query, request, keys) {
      const token = keys ? keys.unsplash : key('UNSPLASH_ACCESS_KEY', 'unsplash/access-key');
      if (!token) return 'no key';
      const url = new URL('https://api.unsplash.com/search/photos');
      url.searchParams.set('query', query);
      url.searchParams.set('per_page', '1');
      const res = await request(url, { headers: { Authorization: `Client-ID ${token}` }, signal: AbortSignal.timeout(15000) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json() as Doc;
      const photo = data.results?.[0];
      if (photo) return {
        source: 'unsplash', url: photo.links?.html, imageUrl: photo.urls?.regular,
        alt: photo.alt_description || photo.description || null, credit: photo.user?.name || null,
        licence: 'Unsplash License: https://unsplash.com/license',
      };
    },
  },
  {
    name: 'Pexels',
    async search(query, request, keys) {
      const token = keys ? keys.pexels : key('PEXELS_API_KEY', 'flyball-hub/.pexels-api-key');
      if (!token) return 'no key';
      const url = new URL('https://api.pexels.com/v1/search');
      url.searchParams.set('query', query);
      url.searchParams.set('per_page', '1');
      const res = await request(url, { headers: { Authorization: token }, signal: AbortSignal.timeout(15000) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json() as Doc;
      const photo = data.photos?.[0];
      if (photo) return {
        source: 'pexels', url: photo.url, imageUrl: photo.src?.large, alt: photo.alt || null,
        credit: photo.photographer || null, licence: 'Pexels License: https://www.pexels.com/license/',
      };
    },
  },
];

export async function pickImages(query: string, tags: string[], api: Sanity = client(), request: typeof fetch = fetch, keys?: {unsplash?: string; pexels?: string}) {
  const assets = await api.query<Doc[]>('*[_type == "sanity.imageAsset"]{_id,url,originalFilename,altText,title,creditLine,source,"tags":opt.media.tags[]->name.current}');
  const asset = chooseAsset(assets, query, tags);
  if (asset) return {source:'sanity',assetRef:asset._id,url:asset.url,alt:asset.altText || null,credit:asset.creditLine || null,licence:asset.source?.license || 'unverified; confirm permission before use',tags:asset.tags || []};
  const status: string[] = [];
  for (const provider of stockProviders) {
    try {
      const candidate = await provider.search(query, request, keys);
      if (candidate && candidate !== 'no key') return { ...candidate, status };
      status.push(`${provider.name}: ${candidate ?? 'no results'}`);
    } catch (error) {
      status.push(`${provider.name}: ${(error as Error).message}`);
    }
  }
  return {source:'cover',status,assetRef:null,path:await generateCover(query),alt:query,credit:'Flyball Hub',licence:'Original artwork'};
}
