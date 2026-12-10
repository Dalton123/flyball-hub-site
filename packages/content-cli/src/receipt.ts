import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { Doc } from './sanity.js';

export const refreshFields = new Set(['title', 'description', 'seoTitle', 'seoDescription', 'richText', 'pageBuilder']);
export type Receipt = { version: 1; id: string; slug: string; baseRevision: string; fields: {field: string; before: unknown; after: unknown}[]; draftHash: string };
export function slugKey(value: string): string {
  const slug = value.replace(/\/$/, '').split('/').pop() || '';
  if (!/^[a-zA-Z0-9][a-zA-Z0-9_-]*$/.test(slug)) throw new Error('Invalid receipt slug');
  return slug;
}
export function receiptPath(slug: string) { return join(process.env.FLYBALL_CONTENT_DIR || join(homedir(), 'Documents/vaults/flyball-content'), 'pipeline/receipts', `${slugKey(slug)}.json`); }
function stable(value: any): any {
  if (Array.isArray(value)) return value.map(stable);
  if (value && typeof value === 'object') return Object.fromEntries(Object.keys(value).sort().map(k => [k, stable(value[k])]));
  return value;
}
export function draftHash(doc: Doc) {
  const content = Object.fromEntries(Object.entries(doc).filter(([k]) => !k.startsWith('_') || k === '_id' || k === '_type'));
  return createHash('sha256').update(JSON.stringify(stable(content))).digest('hex');
}
export function saveReceipt(receipt: Receipt) {
  const path = receiptPath(receipt.slug); mkdirSync(join(path, '..'), {recursive:true});
  // Write first and exclusively: an uncertain create must never leave an unguarded draft.
  writeFileSync(path, JSON.stringify(receipt, null, 2) + '\n', {flag:'wx', mode:0o600});
  return path;
}
export function loadReceipt(slug: string): Receipt | undefined {
  const path = receiptPath(slug); if (!existsSync(path)) return undefined;
  const r = JSON.parse(readFileSync(path, 'utf8')) as Receipt;
  if (r.version !== 1 || typeof r.id !== 'string' || typeof r.baseRevision !== 'string' || !r.baseRevision || typeof r.draftHash !== 'string' || slugKey(r.slug) !== slugKey(slug) || !Array.isArray(r.fields) || !r.fields.length || r.fields.some(f => !refreshFields.has(f.field))) throw new Error('Invalid refresh receipt');
  return r;
}

// Find by document identity as well as slug, so a Studio slug edit cannot bypass a receipt.
export function receiptForDocument(id: string, slug: string): Receipt | undefined {
  const direct = loadReceipt(slug);
  if (direct && direct.id !== id) throw new Error('Receipt slug belongs to another document');
  const dir = join(process.env.FLYBALL_CONTENT_DIR || join(homedir(), 'Documents/vaults/flyball-content'), 'pipeline/receipts');
  if (!existsSync(dir)) return direct;
  const matches: Receipt[] = [];
  for (const name of readdirSync(dir)) {
    if (!name.endsWith('.json')) continue;
    const candidate = loadReceipt(name.slice(0, -5));
    if (candidate?.id === id) matches.push(candidate);
  }
  if (matches.length > 1) throw new Error('Multiple refresh receipts for document');
  return direct || matches[0];
}
