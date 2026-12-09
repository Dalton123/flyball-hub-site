import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { client, type Doc, type Sanity } from './sanity.js';

function key(env: string, path: string): string | undefined {
  if (process.env[env]) return process.env[env];
  try { return readFileSync(join(homedir(), '.config', path), 'utf8').trim() || undefined; } catch { return undefined; }
}
export function chooseAsset(assets: Doc[], query: string, tags: string[]) {
  const words = query.toLowerCase().match(/[a-z]{4,}/g) || [];
  const ranked = assets.flatMap(asset => {
    const names: string[] = (asset.tags || []).filter((x: unknown): x is string => typeof x === 'string').map((x: string) => x.toLowerCase());
    if (names.includes('hold-child-face')) return [];
    const text = [asset.originalFilename, asset.altText, asset.title, ...names].join(' ').toLowerCase();
    const matchingTags = tags.filter(tag => names.includes(tag.toLowerCase())).length;
    const matchingWords = words.filter(word => text.includes(word)).length;
    if (tags.length ? matchingTags !== tags.length : !matchingWords) return [];
    return [{asset, score: matchingTags * 10 + matchingWords + (names.includes('flyball') ? 3 : 0)}];
  }).sort((a,b) => b.score - a.score);
  return ranked[0]?.asset;
}
export async function pickImages(query: string, tags: string[], api: Sanity = client(), request: typeof fetch = fetch, keys?: {unsplash?: string; pexels?: string}) {
  const assets = await api.query<Doc[]>('*[_type == "sanity.imageAsset"]{_id,url,originalFilename,altText,title,creditLine,source,"tags":opt.media.tags[]->name.current}');
  const asset = chooseAsset(assets, query, tags);
  if (asset) return {source:'sanity',assetRef:asset._id,url:asset.url,alt:asset.altText || null,credit:asset.creditLine || null,licence:asset.source?.license || 'unverified; confirm permission before use',tags:asset.tags || []};
  const status: string[] = [];
  const unsplash = keys ? keys.unsplash : key('UNSPLASH_ACCESS_KEY', 'unsplash/access-key');
  if (unsplash) {
    try {
      const url = new URL('https://api.unsplash.com/search/photos'); url.searchParams.set('query', query); url.searchParams.set('per_page','1');
      const res = await request(url, {headers:{Authorization:`Client-ID ${unsplash}`},signal:AbortSignal.timeout(15000)});
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json() as Doc; const photo = data.results?.[0];
      if (photo) return {source:'unsplash',url:photo.links?.html,imageUrl:photo.urls?.regular,alt:photo.alt_description || photo.description || null,credit:photo.user?.name || null,licence:'Unsplash License: https://unsplash.com/license',status};
      status.push('Unsplash: no results');
    } catch (e) { status.push(`Unsplash: ${(e as Error).message}`); }
  } else status.push('Unsplash: no key');
  const pexels = keys ? keys.pexels : key('PEXELS_API_KEY', 'pexels/api-key');
  if (pexels) {
    try {
      const url = new URL('https://api.pexels.com/v1/search'); url.searchParams.set('query',query); url.searchParams.set('per_page','1');
      const res = await request(url,{headers:{Authorization:pexels},signal:AbortSignal.timeout(15000)});
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json() as Doc; const photo = data.photos?.[0];
      if (photo) return {source:'pexels',url:photo.url,imageUrl:photo.src?.large,alt:photo.alt || null,credit:photo.photographer || null,licence:'Pexels License: https://www.pexels.com/license/',status};
      status.push('Pexels: no results');
    } catch(e) { status.push(`Pexels: ${(e as Error).message}`); }
  } else status.push('Pexels: no key');
  return {source:'cover',status,assetRef:null,url:null,alt:null,credit:null,licence:'Original artwork; manual generation required',instructions:'Use the vault cover generator as a starting point; its Pillow dependency, fixed text and machine-specific paths require editing.'};
}
