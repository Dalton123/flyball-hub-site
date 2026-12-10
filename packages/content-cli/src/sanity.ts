import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

const base = 'https://5dgblz32.api.sanity.io/v2023-01-01/data';
export type Doc = Record<string, any>;
export interface Sanity { query<T>(groq: string, params?: Record<string, unknown>, drafts?: boolean): Promise<T>; mutate(mutations: unknown[]): Promise<unknown> }
export class SanityMutationError extends Error {
  constructor(public status: number, detail: string) { super(`Sanity mutation failed: HTTP ${status}: ${detail}`); }
}
const token = () => process.env.SANITY_API_WRITE_TOKEN || process.env.SANITY_API_READ_TOKEN || readFileSync(join(homedir(), '.config/sanity/token'), 'utf8').trim();
export type Upload = (bytes: Uint8Array, contentType: string, filename: string) => Promise<string>;
// Uploads an image to the Sanity asset store and returns its asset ID. Identical bytes return the existing asset.
export const uploadImageAsset: Upload = async (bytes, contentType, filename) => {
  const res = await fetch(`${base.replace('/data', '')}/assets/images/production?filename=${encodeURIComponent(filename)}`, { method: 'POST', headers: { Authorization: `Bearer ${token()}`, 'Content-Type': contentType }, body: new Uint8Array(bytes), signal: AbortSignal.timeout(60000) });
  if (!res.ok) throw new Error(`Sanity image upload failed: HTTP ${res.status}: ${await res.text()}`);
  return ((await res.json()) as {document:{_id:string}}).document._id;
};
export function client(): Sanity {
  const tokenValue = token();
  const headers = { Authorization: `Bearer ${tokenValue}`, 'Content-Type': 'application/json' };
  return {
    async query<T>(groq: string, params: Record<string, unknown> = {}, drafts = false): Promise<T> {
      const url = new URL(`${base}/query/production`);
      url.searchParams.set('query', groq);
      url.searchParams.set('perspective', drafts ? 'raw' : 'published');
      for (const [key, value] of Object.entries(params)) url.searchParams.set(`$${key}`, JSON.stringify(value));
      const res = await fetch(url, { headers, signal: AbortSignal.timeout(20000) });
      if (!res.ok) throw new Error(`Sanity query failed: HTTP ${res.status}`);
      return (await res.json() as {result:T}).result;
    },
    async mutate(mutations) {
      const res = await fetch(`${base}/mutate/production?returnDocuments=true`, { method: 'POST', headers, body: JSON.stringify({mutations}), signal: AbortSignal.timeout(20000) });
      if (!res.ok) throw new SanityMutationError(res.status, await res.text());
      return res.json();
    },
  };
}
export const bySlug = '*[_type in ["blog","breed","page","organisation"] && (_id == $id || slug.current == $id || slug.current in $paths)]';
export async function findDocument(api: Sanity, id: string, drafts = false): Promise<Doc> {
  const paths = id.startsWith('/') ? [id] : ['/blog/', '/breeds/', '/organisations/', '/'].map(p => p + id);
  const docs = await api.query<Doc[]>(`${bySlug}{...}`, {id, paths}, drafts);
  const filtered = drafts ? docs.filter(d => d._id.startsWith('drafts.')) : docs;
  if (filtered.length !== 1) throw new Error(filtered.length ? `Ambiguous document: ${id}` : `Document not found: ${id}`);
  return filtered[0];
}
