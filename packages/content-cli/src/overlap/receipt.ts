import { randomUUID } from 'node:crypto';
import { linkSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { draftHash } from '../receipt.js';
import type { Doc } from '../sanity.js';
import { decide, OverlapError, type Judgement } from './decisions.js';
import { contentDir } from './gsc.js';

export type OverlapReceipt = {
  version: 1;
  contentHash: string;
  model: string;
  judgements: Judgement[];
  gsc: {file?: string; available: boolean};
};

export const receiptDir = () => join(contentDir(), 'pipeline/overlap-receipts');
export const overlapReceiptPath = (hash: string, dir = receiptDir()) => join(dir, `${hash}.json`);

function readJson(file: string): unknown {
  try { return JSON.parse(readFileSync(file, 'utf8')); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw error;
  }
}

function writeOnce(file: string, value: unknown) {
  mkdirSync(dirname(file), {recursive:true});
  const temp = `${file}.${randomUUID()}.tmp`;
  writeFileSync(temp, JSON.stringify(value, null, 2) + '\n', {flag:'wx',mode:0o600});
  try {
    linkSync(temp, file);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
  } finally {
    unlinkSync(temp);
  }
}

export function loadOverlapReceipt(hash: string, dir?: string): OverlapReceipt | undefined {
  const receipt = readJson(overlapReceiptPath(hash,dir)) as Partial<OverlapReceipt> | undefined;
  if (receipt === undefined) return undefined;
  if (receipt?.version !== 1 || receipt.contentHash !== hash || typeof receipt.model !== 'string' ||
      typeof receipt.gsc?.available !== 'boolean' || !Array.isArray(receipt.judgements) ||
      receipt.judgements.some(j => typeof j?.model !== 'string' || typeof j.rival?.id !== 'string' || !j.answers)) {
    throw new Error('Invalid overlap receipt');
  }
  return receipt as OverlapReceipt;
}

export function saveOverlapReceipt(receipt: OverlapReceipt, dir?: string) {
  writeOnce(overlapReceiptPath(receipt.contentHash, dir), receipt);
  return loadOverlapReceipt(receipt.contentHash, dir)!;
}

export function requireOverlapReceipt(hash: string, dir?: string, allowMissing = false) {
  const receipt = loadOverlapReceipt(hash,dir);
  if (!receipt) {
    if (allowMissing) return undefined;
    throw new OverlapError('OVERLAP_RECEIPT_REQUIRED', 'No overlap receipt matches the current draft content');
  }
  for (const judgement of receipt.judgements) {
    const decision = decide(judgement);
    if (decision?.code === 'INTENT_OVERLAP') throw new OverlapError(decision.code, decision.message, decision.next);
  }
  return receipt;
}

// Bind the exact document sent to Sanity, including the generated Portable Text keys.
export function recordStagedOverlap(doc: Doc, contentHash: string, dir = receiptDir()) {
  writeOnce(join(dir, 'staged', `${draftHash(doc)}.json`), {contentHash});
}

export function requireStagedOverlap(doc: Doc, dir = receiptDir(), allowMissing = false) {
  const record = readJson(join(dir, 'staged', `${draftHash(doc)}.json`)) as {contentHash?:unknown} | undefined;
  if (typeof record?.contentHash !== 'string' || !/^[a-f0-9]{64}$/.test(record.contentHash)) {
    if (allowMissing && record === undefined) return;
    throw new OverlapError('OVERLAP_RECEIPT_REQUIRED', 'No overlap receipt matches the staged Sanity draft',
      'Run overlap <file> and stage <file> again using the same receipt directory.');
  }
  requireOverlapReceipt(record.contentHash, dir);
}
