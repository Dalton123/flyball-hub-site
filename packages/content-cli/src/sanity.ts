import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

const base = 'https://5dgblz32.api.sanity.io/v2023-01-01/data';
export type Doc = Record<string, any>;
export interface Sanity { query<T>(groq: string, params?: Record<string, unknown>, drafts?: boolean): Promise<T>; mutate(mutations: unknown[]): Promise<unknown> }
export function client(): Sanity {
  const token = process.env.SANITY_API_WRITE_TOKEN || process.env.SANITY_API_READ_TOKEN || readFileSync(join(homedir(), '.config/sanity/token'), 'utf8').trim();
  const headers = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };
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
      if (!res.ok) throw new Error(`Sanity mutation failed: HTTP ${res.status}: ${await res.text()}`);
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
