import { marked } from 'marked';
import { JSDOM } from 'jsdom';
import { htmlToBlocks } from '@sanity/block-tools';
import { Schema } from '@sanity/schema';

const richTextField = {
  name: 'richText',
  type: 'array',
  of: [
    {
      type: 'block',
      styles: [
        { title: 'Normal', value: 'normal' },
        { title: 'H1', value: 'h1' },
        { title: 'H2', value: 'h2' },
        { title: 'H3', value: 'h3' },
        { title: 'H4', value: 'h4' },
      ],
      lists: [
        { title: 'Bullet', value: 'bullet' },
        { title: 'Numbered', value: 'number' },
      ],
      marks: {
        decorators: [
          { title: 'Bold', value: 'strong' },
          { title: 'Italic', value: 'em' },
          { title: 'Code', value: 'code' },
        ],
        annotations: [
          {
            name: 'link',
            type: 'object',
            fields: [{ name: 'href', type: 'string' }],
          },
        ],
      },
    },
  ],
};

// Define minimal schema for htmlToBlocks
const defaultSchema = Schema.compile({
  name: 'default',
  types: [
    {
      type: 'object',
      name: 'blog',
      fields: [richTextField],
    },
    {
      type: 'object',
      name: 'breed',
      fields: [richTextField],
    },
  ],
});

const blockContentType = defaultSchema
  .get('blog')
  .fields.find((field) => field.name === 'richText').type;

/**
 * Clean markdown body by removing:
 * - Meta description line
 * - Horizontal rules used as separators
 * - Image suggestions comment block
 * - Related posts section
 */
function cleanMarkdownBody(body) {
  let cleaned = body;

  // Remove the meta description line (often duplicates frontmatter)
  cleaned = cleaned.replace(/^\*\*Meta description:\*\*.*$/m, '');

  // Remove image suggestions comment block
  cleaned = cleaned.replace(/<!--\s*IMAGE SUGGESTIONS[\s\S]*?-->/gi, '');

  // Remove related posts section at the end
  cleaned = cleaned.replace(/---\s*\n\*\*Related posts:\*\*[\s\S]*$/i, '');

  // Remove standalone horizontal rules (often used as separators after meta description)
  // But keep them if they have content on both sides
  cleaned = cleaned.replace(/^\s*---\s*$/gm, '');

  // Clean up multiple blank lines
  cleaned = cleaned.replace(/\n{3,}/g, '\n\n');

  return cleaned.trim();
}

/**
 * Convert a Marked table cell token to the plain string expected by Sanity's
 * tableRow schema. Table cells cannot contain Portable Text marks, so preserve
 * the readable label while stripping Markdown/HTML decoration.
 */
function tableCellToText(cell) {
  const source = typeof cell === 'string' ? cell : (cell?.text || '');
  const html = marked.parseInline(source);
  return new JSDOM(`<!DOCTYPE html><body>${html}</body>`).window.document.body.textContent.trim();
}

function tableTokenToPortableText(token) {
  const rawRows = [token.header || [], ...(token.rows || [])];
  return {
    _key: crypto.randomUUID().slice(0, 12),
    _type: 'table',
    rows: rawRows.map((row) => ({
      _key: crypto.randomUUID().slice(0, 12),
      _type: 'tableRow',
      cells: row.map(tableCellToText),
    })),
  };
}

function htmlTokensToPortableText(tokens) {
  if (!tokens.length) return [];
  const html = marked.parser(tokens);
  return htmlToBlocks(html, blockContentType, {
    parseHtml: (value) => new JSDOM(value).window.document,
  });
}

/**
 * Convert markdown to Portable Text blocks.
 *
 * htmlToBlocks flattens HTML tables into one unreadable paragraph, even though
 * the Flyball Hub Sanity schema and frontend both support `_type: "table"`.
 * Split top-level Marked table tokens out and convert them to native Sanity
 * table/tableRow blocks while preserving their position among text blocks.
 * @param {string} markdown
 * @param {import('marked').Links} [links]
 */
export function markdownToPortableText(markdown, links) {
  const lexer = new marked.Lexer();
  Object.assign(lexer.tokens.links, links);
  const tokens = lexer.lex(markdown);
  const blocks = [];
  let htmlTokens = [];

  const flushHtmlTokens = () => {
    blocks.push(...htmlTokensToPortableText(htmlTokens));
    htmlTokens = [];
  };

  for (const token of tokens) {
    if (token.type === 'table') {
      flushHtmlTokens();
      blocks.push(tableTokenToPortableText(token));
    } else {
      htmlTokens.push(token);
    }
  }
  flushHtmlTokens();

  // Post-process: fix structural issues (text arrays, null children, etc.)
  let normalized = normalizePortableText(blocks);

  // Transform link markDefs to customLink/customUrl format
  normalized = transformMarkDefs(normalized);

  // Final validation: fail fast with clear error if anything is still wrong
  validatePortableText(normalized, 'markdown input');

  return normalized;
}

/**
 * Normalize Portable Text blocks to fix structural issues before sending to Sanity.
 *
 * Fixes:
 * 1. span.text must be a string, not an array or null/undefined
 * 2. Remove any children that are not valid span blocks
 * 3. Ensure every block has valid children array
 */
function normalizePortableText(blocks) {
  return blocks
    .map((block) => {
      if (!block) return null;

      // Skip non-block types (images, etc.) — leave as-is
      if (block._type !== 'block') return block;

      // Ensure children exists and is an array
      let children = Array.isArray(block.children) ? block.children : [];

      children = children
        .map((child) => {
          if (!child || child._type !== 'span') return null;

          let text = child.text;
          if (Array.isArray(text)) {
            text = text.join('');
          }
          if (text === undefined || text === null) {
            text = '';
          }

          return { ...child, text };
        })
        .filter(Boolean);

      // If block has no valid children after cleanup, drop it entirely
      if (children.length === 0) {
        return null;
      }

      return { ...block, children };
    })
    .filter(Boolean);
}

/**
 * Validate that all Portable Text blocks are structurally sound.
 * Throws an error with context if any span has invalid text.
 */
function validatePortableText(blocks, fileName) {
  for (const block of blocks) {
    if (block._type !== 'block' || !Array.isArray(block.children)) continue;
    for (const child of block.children) {
      if (child._type === 'span') {
        if (typeof child.text !== 'string') {
          throw new Error(
            `Invalid Portable Text in ${fileName}: span text is ${typeof child.text} (key: ${child._key || 'none'}). ` +
            `Expected string, got: ${JSON.stringify(child.text).slice(0, 100)}`
          );
        }
      }
    }
  }
}

/**
 * Transform plain link markDefs to the customLink/customUrl format
 * expected by the Sanity richText schema.
 *
 * Input (from htmlToBlocks):
 *   { _type: "link", href: "https://..." }
 *
 * Output (for Sanity):
 *   { _type: "customLink", customLink: { _type: "customUrl", type: "external",
 *     external: "https://...", href: "#", openInNewTab: true } }
 */
function transformMarkDefs(blocks) {
  return blocks.map((block) => {
    if (!block || !block.markDefs) return block;

    const newMarkDefs = block.markDefs.map((md) => {
      // Only transform plain "link" type markDefs
      if (md._type === 'link' && md.href) {
        const href = md.href;
        const isExternal = href.startsWith('http://') || href.startsWith('https://');

        if (isExternal) {
          return {
            _key: md._key,
            _type: 'customLink',
            customLink: {
              _type: 'customUrl',
              type: 'external',
              external: href,
              href: '#',
              openInNewTab: true,
            },
          };
        }
        return { _key: md._key, _type: 'customLink', customLink: { _type: 'customUrl', type: 'external', external: href, openInNewTab: false } };
      }
      // Already a customLink or other type — leave as-is
      return md;
    });

    return { ...block, markDefs: newMarkDefs };
  });
}
