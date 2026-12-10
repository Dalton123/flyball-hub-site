import { readFileSync } from 'node:fs';
import matter from 'gray-matter';
import { marked } from 'marked';
import { markdownToPortableText } from './portable.mjs';
import { buildNewDocument } from './publisher-contract.mjs';
import type { Doc, Sanity } from './sanity.js';
import { lintContent } from './lint.js';

// JSON comments preserve Studio-only blocks losslessly, including images and sponsors.
const special = /^<!-- flyball:block (.+) -->$/gm;
export function toBlocks(body: string): Doc[] {
  const result: Doc[] = []; let start = 0;
  for (const match of body.matchAll(special)) {
    const segment = body.slice(start, match.index);
    if (/!\[[^\]]*\]\(/.test(segment)) throw new Error('Markdown images need a Sanity asset reference: use a flyball:block image or add the image in Studio');
    result.push(...markdownToPortableText(segment));
    const block = JSON.parse(match[1]);
    if (!block || typeof block !== 'object' || typeof block._type !== 'string') throw new Error('Invalid flyball:block');
    result.push(block); start = match.index! + match[0].length;
  }
  const tail = body.slice(start);
  if (/!\[[^\]]*\]\(/.test(tail)) throw new Error('Markdown images need a Sanity asset reference: use a flyball:block image or add the image in Studio');
  result.push(...markdownToPortableText(tail));
  return result;
}
export function toMarkdown(blocks: Doc[] = []): string {
  return blocks.map(block => {
    if (block._type === 'table') {
      const rows = (block.rows || []).map((r: Doc) => (r.cells || []).map((c: string) => String(c).replaceAll('|', '\\|')));
      if (!rows.length) return `<!-- flyball:block ${JSON.stringify(block)} -->`;
      return [rows[0], rows[0].map(() => '---'), ...rows.slice(1)].map((r: string[]) => `| ${r.join(' | ')} |`).join('\n');
    }
    if (block._type !== 'block') return `<!-- flyball:block ${JSON.stringify(block)} -->`;
    // Keep Studio annotations and inline objects that Markdown cannot represent.
    if ((block.children || []).some((c: Doc) => c._type !== 'span') || (block.markDefs || []).some((m: Doc) => m._type === 'customLink' && (m.customLink?.type === 'internal' || m.customLink?.isAffiliate))) return `<!-- flyball:block ${JSON.stringify(block)} -->`;
    const defs = new Map<string, Doc>((block.markDefs || []).map((m: Doc) => [m._key, m]));
    const text = (block.children || []).map((s: Doc) => {
      if (s._type !== 'span') return `<!-- flyball:inline ${JSON.stringify(s)} -->`;
      let value = s.text || '';
      for (const mark of s.marks || []) {
        const def = defs.get(mark); const href = def?.href || def?.customLink?.external || def?.customLink?.href;
        if (href) value = `[${value}](${href})`;
        else if (mark === 'strong') value = `**${value}**`;
        else if (mark === 'em') value = `*${value}*`;
        else if (mark === 'code') value = `\`${value}\``;
        else if (mark === 'strike-through') value = `~~${value}~~`;
        else if (def) value += `<!-- flyball:mark ${JSON.stringify(def)} -->`;
      }
      return value;
    }).join('');
    const h = /^h([1-6])$/.exec(block.style || '');
    return `${h ? '#'.repeat(Number(h[1])) + ' ' : block.listItem ? (block.listItem === 'number' ? '1. ' : '- ') : block.style === 'blockquote' ? '> ' : ''}${text}`;
  }).join('\n\n');
}
export function readDraft(file: string) { return matter(readFileSync(file, 'utf8')); }
export function makeDocument(data: Doc, body: string): Doc {
  const type = data.type || 'blog';
  return buildNewDocument(data, toBlocks(body), type, data.publishedAt || new Date().toISOString().slice(0,10));
}
export async function validate(data: Doc, body: string, api: Sanity) {
  const issues: {rule:string; message:string; severity:'ERROR'|'WARN'}[] = [];
  const error = (rule:string, message:string) => issues.push({rule, message, severity:'ERROR'});
  const warn = (rule:string, message:string) => issues.push({rule, message, severity:'WARN'});
  let doc: Doc | undefined;
  try { doc = makeDocument(data, body); } catch (e) { error('SCHEMA', (e as Error).message); }
  const words = body.replace(/<!--[^]*?-->/g, ' ').match(/[\p{L}\p{N}]+(?:['’-][\p{L}\p{N}]+)*/gu)?.length || 0;
  const guide = /complete guide|ultimate guide|full guide|everything you|the only guide/i.test(data.title || '');
  if (words < (guide ? 1500 : 600)) (guide ? error : warn)('WORD_COUNT', `${words} words; minimum ${guide ? 1500 : 600}`);
  if (!/^##\s+\S/m.test(body)) error('HEADINGS', 'At least one H2 is required');
  if (data.type === undefined || data.type === 'blog') {
    if (!data.image?.asset?._ref || !data.image?.alt) error('IMAGE', 'Hero image asset reference and alt text required');
    if (!doc?.authors?.[0]?._ref) error('AUTHOR', 'An author reference is required');
  }
  const tokens = marked.lexer(body); const links: string[] = []; const images: {text?:string}[] = [];
  marked.walkTokens(tokens, token => { if (token.type === 'link') links.push(token.href); if (token.type === 'image') images.push(token as {text?:string}); });
  for (const block of doc?.richText || []) for (const mark of block.markDefs || []) { const href = mark.href || mark.customLink?.external; if (typeof href === 'string') links.push(href); }
  if (images.some(i => !i.text?.trim())) error('IMAGE_ALT', 'Every image needs alt text');
  for (const b of doc?.richText || []) if (b._type === 'image' && !b.alt?.trim()) error('IMAGE_ALT', 'Every image needs alt text');
  if (data.contains_affiliates || links.some(l => /amazon\.|amzn\.|awin1\.com/i.test(l))) {
    if (!/affiliate|commission/i.test(body)) error('AFFILIATE_DISCLOSURE', 'Affiliate disclosure required');
    else if (!/affiliate links?|commission|amazon associate/i.test(body.replace(/<!--[^]*?-->/g, '').trimEnd().slice(-600))) error('AFFILIATE_DISCLOSURE_END', 'Affiliate posts must end with the disclosure line');
  }
  lintContent(data, body, warn);
  const internal = links.filter(l => l.startsWith('/') && !l.startsWith('//'));
  if (internal.length) {
    const slugs = await api.query<string[]>('*[_type in ["blog","page","breed","organisation","blogIndex","breedIndex","organisationIndex"] && defined(slug.current)].slug.current');
    for (const link of internal) { const path = link.split(/[?#]/)[0].replace(/\/$/, '') || '/'; if (!slugs.some(s => (s.replace(/\/$/, '') || '/') === path)) error('LINK_BROKEN_INTERNAL', `No published document matches ${link}`); }
  }
  return {issues, wordCount: words, valid: !issues.some(i => i.severity === 'ERROR')};
}
