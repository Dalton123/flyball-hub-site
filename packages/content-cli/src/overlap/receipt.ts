import { randomUUID } from 'node:crypto';
import { existsSync, linkSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { draftHash } from '../receipt.js';
import type { Doc } from '../sanity.js';
import { decide, OverlapError, type Judgement } from './decisions.js';
import { contentDir } from './gsc.js';

export type OverlapReceipt = {
  version: 2;
  checkedAt: string;
  rivalFingerprint: string;
  contentHash: string;
  model: string;
  judgements: Judgement[];
  gsc: {file?: string; available: boolean};
};

const maxAgeMs = 7 * 24 * 60 * 60 * 1000;

export const receiptDir = () => join(contentDir(), 'pipeline/overlap-receipts');
export const overlapReceiptPath = (hash: string, dir = receiptDir()) => join(dir, `${hash}.json`);

function readJson(file: string): unknown {
  let text: string;
  try { text = readFileSync(file, 'utf8'); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw error;
  }
  try { return JSON.parse(text); }
  catch { throw new OverlapError('OVERLAP_RECEIPT_INVALID', `Overlap receipt is not valid JSON: ${file}`); }
}

function writeAtomically(file: string, value: unknown, replace = false) {
  mkdirSync(dirname(file), {recursive:true});
  const temp = `${file}.${randomUUID()}.tmp`;
  writeFileSync(temp, JSON.stringify(value, null, 2) + '\n', {flag:'wx',mode:0o600});
  try {
    if (replace) renameSync(temp, file);
    else linkSync(temp, file);
  } catch (error) {
    if (replace || (error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
  } finally {
    if (!replace || existsSync(temp)) unlinkSync(temp);
  }
}

function decidable(judgement: Judgement) {
  try { decide(judgement); return true; }
  catch { return false; }
}

export function loadOverlapReceipt(hash: string, dir?: string): OverlapReceipt | undefined {
  const receipt = readJson(overlapReceiptPath(hash,dir)) as (Omit<Partial<OverlapReceipt>,'version'> & {version?:number}) | undefined;
  if (receipt === undefined || receipt?.version === 1) return undefined;
  const checkedAt = typeof receipt?.checkedAt === 'string' ? Date.parse(receipt.checkedAt) : NaN;
  if (receipt?.version !== 2 || receipt.contentHash !== hash || typeof receipt.model !== 'string' ||
      !Number.isFinite(checkedAt) || typeof receipt.rivalFingerprint !== 'string' ||
      !/^[a-f0-9]{64}$/.test(receipt.rivalFingerprint) ||
      typeof receipt.gsc?.available !== 'boolean' || !Array.isArray(receipt.judgements) ||
      receipt.judgements.some(j => typeof j?.model !== 'string' || typeof j.rival?.id !== 'string' || !j.answers || !decidable(j as Judgement))) {
    throw new OverlapError('OVERLAP_RECEIPT_INVALID', `Invalid overlap receipt: ${overlapReceiptPath(hash,dir)}`);
  }
  const age = Date.now() - checkedAt;
  if (!receipt.gsc.available || age < 0 || age > maxAgeMs) return undefined;
  return receipt as OverlapReceipt;
}

export function saveOverlapReceipt(receipt: OverlapReceipt, dir?: string) {
  if (!receipt.gsc.available) throw new Error('Cannot save an overlap receipt without query/page evidence');
  writeAtomically(overlapReceiptPath(receipt.contentHash, dir), receipt, true);
}

export function invalidateOverlapReceipt(hash: string, stale: OverlapReceipt, dir?: string) {
  const current = loadOverlapReceipt(hash,dir);
  if (current?.rivalFingerprint !== stale.rivalFingerprint || current.checkedAt !== stale.checkedAt) return;
  removeOverlapReceipt(hash, dir);
}

export function removeOverlapReceipt(hash: string, dir?: string) {
  try { unlinkSync(overlapReceiptPath(hash,dir)); }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
}

// Used before an overlap run that has no query/page evidence, which can't write a receipt.
// A receipt that would let stage pass (clear, review-only or expired) is removed first, so
// the run can't leave an approval it hasn't confirmed. A receipt that blocks stage with
// INTENT_OVERLAP is kept, so the block can't become an overridable missing receipt. A
// corrupt receipt is kept too: stage reports it, and a run with evidence replaces it.
export function retireOverlapReceiptWithoutGsc(hash: string, dir?: string) {
  if (!existsSync(overlapReceiptPath(hash,dir))) return;
  let current: OverlapReceipt | undefined;
  try { current = loadOverlapReceipt(hash,dir); }
  catch (error) {
    if (error instanceof OverlapError && error.code === 'OVERLAP_RECEIPT_INVALID') return;
    throw error;
  }
  if (current?.judgements.some(judgement => decide(judgement)?.code === 'INTENT_OVERLAP')) return;
  removeOverlapReceipt(hash,dir);
}

export function requireOverlapReceipt(hash: string, dir?: string, allowMissing = false) {
  const receipt = loadOverlapReceipt(hash,dir);
  if (!receipt) {
    if (allowMissing) return undefined;
    throw new OverlapError('OVERLAP_RECEIPT_REQUIRED', 'No current overlap receipt matches the draft content');
  }
  for (const judgement of receipt.judgements) {
    const decision = decide(judgement);
    if (decision?.code === 'INTENT_OVERLAP') throw new OverlapError(decision.code, decision.message, decision.next);
  }
  return receipt;
}

// Bind the exact document sent to Sanity, including the generated Portable Text keys.
// Replaces an existing binding, so restaging repairs a corrupt one.
export function recordStagedOverlap(doc: Doc, contentHash: string, dir = receiptDir()) {
  writeAtomically(join(dir, 'staged', `${draftHash(doc)}.json`), {contentHash}, true);
}

export function requireStagedOverlap(doc: Doc, dir = receiptDir(), allowMissing = false) {
  const record = readJson(join(dir, 'staged', `${draftHash(doc)}.json`)) as {contentHash?:unknown} | undefined;
  if (typeof record?.contentHash !== 'string' || !/^[a-f0-9]{64}$/.test(record.contentHash)) {
    if (allowMissing && record === undefined) return;
    throw new OverlapError('OVERLAP_RECEIPT_REQUIRED', 'No overlap receipt matches the staged Sanity draft',
      'Run overlap <file> and stage <file> again using the same receipt directory.');
  }
  return requireOverlapReceipt(record.contentHash, dir);
}
