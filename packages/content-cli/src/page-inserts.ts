import { randomUUID } from 'node:crypto';
import { markdownToPortableText } from './portable.mjs';
import type { Doc } from './sanity.js';

export const pageInsertFixes = {
  PAGE_INSERT_INVALID: 'Use a page target and a non-empty insert list with distinct after and before keys, type textBlock, a title and a Markdown body.',
  PAGE_INSERT_ANCHORS: 'Read the published page builder, confirm the intended adjacent anchor keys and rerun refresh --dry-run.',
  PAGE_INSERT_REVISION_CONFLICT: 'Inspect the published page and its staged draft. Resolve the competing edits before restaging and publishing.',
  PAGE_INSERT_RECEIPT_REQUIRED: 'Use the matching refresh receipt on this machine, or review the staged draft and recreate it via refresh.',
};

export class PageInsertError extends Error {
  constructor(public code: keyof typeof pageInsertFixes, message: string) { super(message); }
  get next() { return pageInsertFixes[this.code]; }
}

type Insert = { after: string; before: string; type: 'textBlock'; title: string; body: string; richText: Doc[] };
const keys = ['after', 'before', 'type', 'title', 'body'] as const;

export function parsePageInserts(value: unknown): Insert[] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || !value.length) throw new PageInsertError('PAGE_INSERT_INVALID', 'insert must be a non-empty list');
  const positions = new Set<string>();
  return value.map((entry, index) => {
    const invalid = (reason: string) => new PageInsertError('PAGE_INSERT_INVALID', `insert[${index}]: ${reason}`);
    if (!entry || typeof entry !== 'object' || Object.keys(entry).length !== keys.length ||
        keys.some(key => typeof entry[key] !== 'string' || !entry[key].trim())) {
      throw invalid('Expected after, before, type, title and body');
    }
    const { after, before, type, title, body } = entry;
    if (type !== 'textBlock') throw invalid('Only textBlock is supported');
    const position = JSON.stringify([after, before]);
    if (after === before || positions.has(position)) throw invalid('Each insert requires its own pair of distinct anchors');
    positions.add(position);
    if (/!\[[^\]]*\]\(|<!--\s*flyball:block\b/i.test(body)) throw invalid('Use Markdown text without images or raw Sanity blocks');
    let richText: Doc[];
    try { richText = markdownToPortableText(body); }
    catch (error) { throw invalid((error as Error).message); }
    if (!richText.length) throw invalid('The Markdown body must produce rich text');
    return { after, before, type, title: title.trim(), body, richText };
  });
}

// Text-level signature of rich text: style, list and visible text, ignoring _key and mark ids.
const richTextSignature = (blocks: unknown) => JSON.stringify((Array.isArray(blocks) ? blocks : []).map((block: Doc) => [
  block?.style ?? 'normal', block?.listItem ?? null, block?.level ?? null,
  (Array.isArray(block?.children) ? block.children : []).map((span: Doc) => span?.text ?? '').join(''),
]));

export function planPageInserts(live: Doc, inserts: Insert[]) {
  if (live._type !== 'page') throw new PageInsertError('PAGE_INSERT_INVALID', 'insert targets must be page documents');
  const original: Doc[] = live.pageBuilder ?? [];
  if (!Array.isArray(original)) throw new PageInsertError('PAGE_INSERT_ANCHORS', 'Published pageBuilder must be an array');
  const beforeKeys = original.map(block => block?._key);
  const usedKeys = new Set(beforeKeys);
  if (beforeKeys.some(key => typeof key !== 'string' || !key) || usedKeys.size !== beforeKeys.length) {
    throw new PageInsertError('PAGE_INSERT_ANCHORS', 'Published pageBuilder must have unique block keys');
  }
  const pageBuilder = [...original];
  const changes = inserts.map(({ after, before, type, title, richText }) => {
    const left = pageBuilder.findIndex(block => block._key === after);
    const right = pageBuilder.findIndex(block => block._key === before);
    if (left >= 0 && right === left + 2) {
      const block = pageBuilder[left + 1];
      if (block._type === type && block.title === title) {
        if (richTextSignature(block.richText) !== richTextSignature(richText)) {
          throw new PageInsertError('PAGE_INSERT_ANCHORS', `The block between ${after} and ${before} has the title "${title}" but different content`);
        }
        return { status: 'already_applied' as const, after, before, block };
      }
    }
    if (left < 0 || right !== left + 1) {
      throw new PageInsertError('PAGE_INSERT_ANCHORS', `Expected adjacent anchors ${after} and ${before} in that order`);
    }
    let key: string;
    do { key = randomUUID().replaceAll('-', ''); } while (usedKeys.has(key));
    usedKeys.add(key);
    const block = { _type: type, _key: key, title, richText, alignment: 'left' };
    pageBuilder.splice(right, 0, block);
    return { status: 'inserted' as const, after, before, block };
  });
  const inserted = new Set(changes.filter(change => change.status === 'inserted').map(change => change.block._key));
  return {
    pageBuilder,
    changed: inserted.size > 0,
    report: {
      inserts: changes,
      beforeKeys,
      afterKeys: pageBuilder.map(block => block._key),
    },
  };
}
