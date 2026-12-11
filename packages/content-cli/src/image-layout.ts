import { marked, type Token } from 'marked';
import type { Doc } from './sanity.js';

export const blockComment = /^<!-- flyball:block (.+) -->(?=\r?$)/gm;
export const affiliateLink = /amazon\.|amzn\.|awin1?\.com/i;

type Chunk = {
  text: string;
  words: number;
  paragraphEnd?: number;
  affiliate?: boolean;
  image?: string;
};
type Section = { heading: string | null; level: number; chunks: Chunk[] };
export type Layout = { sections: Section[]; hero: boolean; affiliates: boolean; wordCount: number };

const words = (text: string) => text.match(/[\p{L}\p{N}]+(?:['’\-][\p{L}\p{N}]+)*/gu) ?? [];

function markdownText(token: Token) {
  const parts: string[] = [];
  marked.walkTokens([token], child => {
    if (child.type === 'codespan' || child.type === 'code' || (child.type === 'text' && !child.tokens?.length)) {
      parts.push(child.text);
    }
  });
  return parts.join(' ').replace(/&(?:amp|nbsp|quot|apos|lt|gt|#\w+);/g, ' ').trim();
}

function headingText(tokens: Token[]): string {
  return tokens.map(token => {
    if (token.type === 'html') return '';
    if (token.type === 'br') return ' ';
    if ('tokens' in token && Array.isArray(token.tokens)) return headingText(token.tokens);
    return 'text' in token && typeof token.text === 'string' ? token.text : '';
  }).join('');
}

export function imageLayout(data: Doc, body: string): Layout {
  const source = body.replace(/\r\n?/g, '\n');
  let section: Section = { heading: null, level: 0, chunks: [] };
  const sections = [section];
  let cursor = 0;

  function heading(text: string, level: number) {
    section = { heading: text, level, chunks: [] };
    sections.push(section);
  }

  for (const token of marked.lexer(source)) {
    // Marked may omit link definitions from the token stream, so locate each raw span in order.
    const start = source.indexOf(token.raw, cursor);
    if (start >= 0) cursor = start + token.raw.length;
    if (token.type === 'heading') {
      heading(headingText(token.tokens ?? []).trim().replace(/\s+/g, ' '), token.depth);
      continue;
    }
    if (token.type === 'space' || token.type === 'hr' || token.type === 'def') continue;
    if (token.type === 'html') {
      for (const match of token.raw.matchAll(blockComment)) {
        let block: Doc;
        try { block = JSON.parse(match[1]); } catch { continue; } // Schema validation reports malformed blocks.
        if (block?._type === 'image' && typeof block.asset?._ref === 'string' && block.asset._ref) {
          section.chunks.push({ text: '', words: 0, image: block.asset._ref });
        } else if (block?._type === 'block') {
          const text = Array.isArray(block.children) ? block.children.map((child: Doc) => child?.text ?? '').join('') : '';
          const style = /^h([1-6])$/.exec(block.style);
          if (style) heading(text.trim().replace(/\s+/g, ' '), Number(style[1]));
          else {
            const affiliate = Array.isArray(block.markDefs) && block.markDefs.some((mark: Doc) =>
              mark?.customLink?.isAffiliate === true || affiliateLink.test(mark?.customLink?.external ?? mark?.href ?? ''));
            const paragraphEnd = start >= 0 && (!block.style || block.style === 'normal') && !block.listItem
              ? start + match.index + match[0].length : undefined;
            section.chunks.push({ text, words: words(text).length, affiliate, paragraphEnd });
          }
        } else if (block?._type === 'table' && Array.isArray(block.rows)) {
          const text = block.rows.flatMap((row: Doc) => row?.cells ?? []).join(' ');
          section.chunks.push({ text, words: words(text).length });
        }
      }
      continue;
    }
    let affiliate = false;
    marked.walkTokens([token], child => {
      if (child.type === 'link' && affiliateLink.test(child.href)) affiliate = true;
    });
    const text = markdownText(token);
    const paragraphEnd = token.type === 'paragraph' && start >= 0 ? start + token.raw.trimEnd().length : undefined;
    section.chunks.push({ text, words: words(text).length, affiliate, paragraphEnd });
  }

  return {
    sections, hero: Boolean(data.image?.asset?._ref), affiliates: data.contains_affiliates === true,
    wordCount: sections.reduce((total, item) => total + sectionWords(item), 0),
  };
}

const sectionWords = (section: Section) => section.chunks.reduce((total, chunk) => total + chunk.words, 0);
const sectionName = (section: Section) => section.heading || 'Introduction';
const firstParagraph = (section: Section) => section.chunks.find(chunk => chunk.paragraphEnd !== undefined);

type Part = { section: Section; chunk: Chunk };
type Stretch = { parts: Part[]; first: Section; last: Section; wordCount: number; productCount: number };

export function spacingStretches(layout: Layout, limit: number): Stretch[] {
  const stretches: Stretch[] = [];
  let parts: Part[] = [];
  let wordCount = 0;
  function finish() {
    if (wordCount > limit) stretches.push({ parts, first: parts[0].section, last: parts.at(-1)!.section, wordCount, productCount: 0 });
    parts = [];
    wordCount = 0;
  }
  for (const section of layout.sections) {
    for (const chunk of section.chunks) {
      if (chunk.image) finish();
      else if (chunk.words) {
        parts.push({ section, chunk });
        wordCount += chunk.words;
      }
    }
  }
  finish();
  return stretches;
}

function productGroups(layout: Layout) {
  const groups: { heading: Section; sections: Section[]; product: boolean; image: boolean }[] = [];
  let current: Section[] | undefined;
  for (const section of layout.sections) {
    if (section.level <= 3) {
      current = undefined;
      if (section.level === 3) {
        current = [];
        groups.push({ heading: section, sections: current, product: false, image: false });
      }
    }
    current?.push(section);
  }
  for (const group of groups) {
    const chunks = group.sections.flatMap(section => section.chunks);
    group.product = layout.affiliates && chunks.some(chunk => chunk.affiliate);
    group.image = chunks.some(chunk => chunk.image);
  }
  return groups;
}

export function productStretches(layout: Layout, minimum: number): Stretch[] {
  const stretches: Stretch[] = [];
  let run: ReturnType<typeof productGroups> = [];
  function finish() {
    if (run.length >= minimum) {
      const parts = run.flatMap(group => group.sections.flatMap(section => section.chunks.map(chunk => ({ section, chunk }))));
      stretches.push({
        parts, first: run[0].heading, last: run.at(-1)!.heading,
        wordCount: parts.reduce((total, { chunk }) => total + chunk.words, 0),
        productCount: run.length,
      });
    }
    run = [];
  }
  const groups = new Map(productGroups(layout).map(group => [group.heading, group]));
  for (const section of layout.sections) {
    if (section.level < 3) finish();
    const group = groups.get(section);
    if (!group) continue;
    if (group.product && !group.image) run.push(group);
    else finish();
  }
  finish();
  return stretches;
}

const queryStop = new Set('a an and are at be been but by can for from good have how if in is it its may of on or our out per so than that the their them then there these they this to too under use was we what when where which who will with you your before after check choose know'.split(' '));

export function describeGap(layout: Layout, stretch: Stretch) {
  let position = 0;
  let nearest: Part | undefined;
  let bestDistance = Infinity;
  const headingCounts = new Map<string, number>();
  for (const { heading } of layout.sections) {
    if (heading) headingCounts.set(heading, (headingCounts.get(heading) ?? 0) + 1);
  }
  for (const part of stretch.parts) {
    const { section, chunk } = part;
    position += chunk.words;
    if (!stretch.productCount && position === stretch.wordCount) continue;
    if (!section.heading || headingCounts.get(section.heading) !== 1 || firstParagraph(section) !== chunk) continue;
    const distance = Math.abs(position - stretch.wordCount / 2);
    if (distance < bestDistance) {
      nearest = part;
      bestDistance = distance;
    }
  }
  const terms = (text: string) => words(text.toLowerCase()).filter(word => /\p{L}/u.test(word) && !queryStop.has(word));
  const headingTerms = terms((nearest?.section ?? stretch.first).heading ?? '').slice(0, 6);
  const counts = new Map<string, number>();
  for (const word of terms((nearest ?? stretch.parts[0]).chunk.text)) {
    if (!headingTerms.includes(word)) counts.set(word, (counts.get(word) ?? 0) + 1);
  }
  const context = [...counts].sort((a, b) => b[1] - a[1]).slice(0, 4).map(([word]) => word);
  return {
    after: nearest?.section.heading ?? null,
    startHeading: sectionName(stretch.first),
    endHeading: sectionName(stretch.last),
    wordCount: stretch.wordCount,
    productRun: stretch.productCount > 0,
    productCount: stretch.productCount,
    query: [...new Set([...headingTerms, ...context])].join(' '),
  };
}

export function imageOutline(layout: Layout) {
  const productSections = new Set(productGroups(layout).filter(group => group.product).map(group => group.heading));
  return {
    hero: layout.hero,
    sections: layout.sections.filter(section => section.heading !== null || section.chunks.length).map((section, index) => {
      let wordCount = 0;
      const imagesAfterWords: number[] = [];
      for (const chunk of section.chunks) {
        wordCount += chunk.words;
        if (chunk.image) imagesAfterWords.push(wordCount);
      }
      return {
        heading: section.level ? `Heading ${index + 1}` : 'Introduction',
        level: section.level, wordCount, imagesAfterWords, product: productSections.has(section),
      };
    }),
  };
}

export const headingFixes = {
  IMAGE_HEADING_NOT_FOUND: 'Use the exact heading text from the draft, or run images gaps for a suggested heading.',
  IMAGE_HEADING_AMBIGUOUS: 'Give the intended heading unique text, then retry with that heading.',
  IMAGE_HEADING_NO_PARAGRAPH: 'Add a paragraph directly under the heading or pick another heading.',
};

export class ImageHeadingError extends Error {
  constructor(public code: keyof typeof headingFixes, message: string) { super(message); }
  get next() { return headingFixes[this.code]; }
}

export function inlinePlacement(data: Doc, body: string, after: string) {
  const label = after.trim().replace(/\s+/g, ' ');
  const matches = imageLayout(data, body).sections.filter(section => section.heading === label);
  if (!matches.length) throw new ImageHeadingError('IMAGE_HEADING_NOT_FOUND', `No heading matches "${label}"`);
  if (matches.length > 1) throw new ImageHeadingError('IMAGE_HEADING_AMBIGUOUS', `More than one heading matches "${label}"`);
  const section = matches[0];
  const paragraphEnd = firstParagraph(section)?.paragraphEnd;
  if (paragraphEnd === undefined) {
    throw new ImageHeadingError('IMAGE_HEADING_NO_PARAGRAPH', `No paragraph under "${label}"`);
  }
  let offset = paragraphEnd;
  for (const match of body.matchAll(/\r\n/g)) {
    if (match.index >= offset) break;
    offset++;
  }
  return { heading: label, offset, assets: section.chunks.flatMap(chunk => chunk.image ? [chunk.image] : []) };
}
