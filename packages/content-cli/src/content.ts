import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import matter from 'gray-matter';
import { marked } from 'marked';
import { markdownToPortableText } from './portable.mjs';
import { buildNewDocument } from './publisher-contract.mjs';
import type { Doc, Sanity } from './sanity.js';
import { lintContent } from './lint.js';
import { affiliateLink, blockComment } from './image-layout.js';
import { PageInsertError, parsePageInserts } from './page-inserts.js';

// JSON comments preserve Studio-only blocks losslessly, including images and sponsors.
export function toBlocks(body: string): Doc[] {
  const result: Doc[] = []; let start = 0;
  const comments = [...body.matchAll(blockComment)];
  // Markdown reference links can cross an inline image or another Studio block.
  const links = comments.length ? marked.lexer(body).links : undefined;
  for (const match of comments) {
    const segment = body.slice(start, match.index);
    if (/!\[[^\]]*\]\(/.test(segment)) throw new Error('Markdown images need a Sanity asset reference: use a flyball:block image or add the image in Studio');
    result.push(...markdownToPortableText(segment, links));
    const block = JSON.parse(match[1]);
    if (!block || typeof block !== 'object' || typeof block._type !== 'string') throw new Error('Invalid flyball:block');
    result.push(block); start = match.index! + match[0].length;
  }
  const tail = body.slice(start);
  if (/!\[[^\]]*\]\(/.test(tail)) throw new Error('Markdown images need a Sanity asset reference: use a flyball:block image or add the image in Studio');
  result.push(...markdownToPortableText(tail, links));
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
export function readDraft(file: string) {
  const source = readFileSync(file);
  return {...matter(source.toString('utf8')), contentHash:createHash('sha256').update(source).digest('hex')};
}
export function makeDocument(data: Doc, body: string): Doc {
  const type = data.type || 'blog';
  return buildNewDocument(data, toBlocks(body), type, data.publishedAt || new Date().toISOString().slice(0,10));
}
export async function validate(data: Doc, body: string, api: Sanity) {
  const issues: {rule:string; message:string; severity:'ERROR'|'WARN'}[] = [];
  const error = (rule:string, message:string) => issues.push({rule, message, severity:'ERROR'});
  const warn = (rule:string, message:string) => issues.push({rule, message, severity:'WARN'});
  const targeted = Boolean(data.sanity_id || data.target_slug);
  let inserts: ReturnType<typeof parsePageInserts> = [];
  try {
    inserts = parsePageInserts(data.insert);
    if (inserts.length && !targeted) throw new PageInsertError('PAGE_INSERT_INVALID', 'insert requires sanity_id or target_slug');
  } catch (e) {
    if (!(e instanceof PageInsertError)) throw e;
    error(e.code, e.message);
  }
  const fields = targeted && (Array.isArray(data.fields) || data.insert !== undefined)
    ? (Array.isArray(data.fields) ? data.fields : [])
    : undefined;
  const checkBody = !fields || fields.includes('richText');
  const selectedBody = checkBody ? body : '';
  const prose = selectedBody.replace(/<!--[^]*?-->/g, ' ').trim();
  const wordCount = (text: string) => text.match(/[\p{L}\p{N}]+(?:['’-][\p{L}\p{N}]+)*/gu)?.length ?? 0;
  const words = wordCount(prose);
  let blocks: Doc[] = [];
  if (fields) {
    const allowed = new Set(['title', 'description', 'seoTitle', 'seoDescription', 'richText']);
    if (data.fields !== undefined && !Array.isArray(data.fields)) error('FIELDS', 'fields must be a list');
    if (!fields.length && !inserts.length) error('FIELDS', 'Select at least one field or insert');
    for (const field of fields) {
      if (typeof field !== 'string' || !allowed.has(field)) error('FIELDS', `Field not allowed: ${field}`);
      else if (field !== 'richText' && (typeof data[field] !== 'string' || !data[field].trim())) error('FIELDS', `Missing selected field: ${field}`);
    }
    if (checkBody) try { blocks = toBlocks(body); } catch (e) { error('SCHEMA', (e as Error).message); }
  } else {
    let doc: Doc | undefined;
    try { doc = makeDocument(data, body); } catch (e) { error('SCHEMA', (e as Error).message); }
    blocks = doc?.richText || [];
    if (data.type === undefined || data.type === 'blog') {
      if (!data.image?.asset?._ref || !data.image?.alt) error('IMAGE', 'Hero image asset reference and alt text required');
      if (!doc?.authors?.[0]?._ref) error('AUTHOR', 'An author reference is required');
    }
  }

  if (checkBody) {
    const slug = data.target_slug || data.slug;
    const title = data.title || (fields ? data.seoTitle || (typeof slug === 'string' ? slug.replaceAll('-', ' ') : '') : '');
    const guide = /complete guide|ultimate guide|full guide|everything you|the only guide/i.test(title);
    if (guide && words < 1500) error('WORD_COUNT', `${words} words; minimum 1500`);
    if (!guide && !fields && words < 600) warn('WORD_COUNT', `${words} words; minimum 600`);
    if (!blocks.some(block => block._type === 'block' && block.style === 'h2') && !/^##\s+\S/m.test(prose)) {
      error('HEADINGS', 'At least one H2 is required');
    }
  }

  const links: string[] = [];
  let annotatedAffiliate = false;
  marked.walkTokens(marked.lexer(selectedBody), token => {
    if (token.type === 'link') links.push(token.href);
    if (token.type === 'image' && !token.text?.trim()) error('IMAGE_ALT', 'Every image needs alt text');
  });
  for (const block of blocks) {
    if (block._type === 'image' && !block.alt?.trim()) error('IMAGE_ALT', 'Every image needs alt text');
    for (const mark of block.markDefs || []) {
      const href = mark.href || mark.customLink?.external;
      if (typeof href === 'string') links.push(href);
      if (mark.customLink?.isAffiliate) annotatedAffiliate = true;
    }
  }
  if (checkBody && (data.contains_affiliates || annotatedAffiliate || links.some(l => affiliateLink.test(l)))) {
    if (!/affiliate|commission/i.test(prose)) error('AFFILIATE_DISCLOSURE', 'Affiliate disclosure required');
    else if (!/affiliate links?|commission|amazon associate/i.test(prose.split(/\r?\n/).at(-1) || '')) error('AFFILIATE_DISCLOSURE_END', 'Affiliate posts must end with the disclosure line');
  }
  const lintData = fields ? {
    slug: data.slug || data.target_slug,
    type: data.type,
    contains_affiliates: data.contains_affiliates,
    seoTitle: fields.includes('seoTitle') ? data.seoTitle : undefined,
    seoDescription: fields.includes('seoDescription') ? data.seoDescription : undefined,
  } : data;
  lintContent(lintData, selectedBody, warn);
  for (const insert of inserts) {
    lintContent({ title: insert.title, type: 'page' }, insert.body, warn);
    marked.walkTokens(marked.lexer(insert.body), token => {
      if (token.type === 'link') links.push(token.href);
    });
  }
  const internal = new Set(links.filter(l => l.startsWith('/') && !l.startsWith('//')));
  if (internal.size) {
    const slugs = await api.query<string[]>('*[_type in ["blog","page","breed","organisation","blogIndex","breedIndex","organisationIndex"] && defined(slug.current)].slug.current');
    for (const link of internal) { const path = link.split(/[?#]/)[0].replace(/\/$/, '') || '/'; if (!slugs.some(s => (s.replace(/\/$/, '') || '/') === path)) error('LINK_BROKEN_INTERNAL', `No published document matches ${link}`); }
  }
  return {issues, wordCount: words + inserts.reduce((total, insert) => total + wordCount(insert.body), 0), valid: !issues.some(i => i.severity === 'ERROR')};
}
