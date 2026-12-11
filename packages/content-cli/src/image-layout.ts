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
type Section = { heading: string | null; level: number; start?: number; chunks: Chunk[] };
export type Layout = { sections: Section[]; subject: string; hero: boolean; affiliates: boolean; wordCount: number };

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

export function imageSubject(data: Doc) {
  return [data.primary_query, data.primary_keyword, data.target_query,
    Array.isArray(data.keywords) ? data.keywords[0] : undefined, data.title]
    .find((value): value is string => typeof value === 'string' && Boolean(value.trim()))?.trim() ?? '';
}

export function imageLayout(data: Doc, body: string): Layout {
  const source = body.replace(/\r\n?/g, '\n');
  let section: Section = { heading: null, level: 0, chunks: [] };
  const sections = [section];
  let cursor = 0;

  function heading(text: string, level: number, start: number) {
    section = { heading: text, level, start: start >= 0 ? start : undefined, chunks: [] };
    sections.push(section);
  }

  for (const token of marked.lexer(source)) {
    // Marked may omit link definitions from the token stream, so locate each raw span in order.
    const start = source.indexOf(token.raw, cursor);
    if (start >= 0) cursor = start + token.raw.length;
    if (token.type === 'heading') {
      heading(headingText(token.tokens ?? []).trim().replace(/\s+/g, ' '), token.depth, start);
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
          if (style) heading(text.trim().replace(/\s+/g, ' '), Number(style[1]), start < 0 ? start : start + match.index);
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
    sections, subject: imageSubject(data), hero: Boolean(data.image?.asset?._ref), affiliates: data.contains_affiliates === true,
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
  const groups: { heading: Section; sections: Section[]; parent?: Section; product: boolean; image: boolean }[] = [];
  let current: Section[] | undefined;
  let parent: Section | undefined;
  for (const section of layout.sections) {
    if (section.level < 3) parent = section;
    if (section.level <= 3) {
      current = undefined;
      if (section.level === 3) {
        current = [];
        groups.push({ heading: section, parent, sections: current, product: false, image: false });
      }
    }
    current?.push(section);
  }
  for (const group of groups) {
    const chunks = group.sections.flatMap(section => section.chunks);
    const faq = group.parent?.level === 2 && /\b(?:faqs?|frequently asked questions)\b/i.test(group.parent.heading ?? '');
    group.product = layout.affiliates && !faq && chunks.some(chunk => chunk.affiliate);
    group.image = chunks.some(chunk => chunk.image);
  }
  return groups;
}

type Anchor = {
  section: Section; offset: number;
  position: 'after-paragraph' | 'before-products' | 'between-products';
  chunk?: Chunk;
};

function imageAnchors(layout: Layout) {
  const anchors = new Map<Section, Anchor>();
  const products = productGroups(layout);
  const productSections = new Set(products.filter(group => group.product).flatMap(group => group.sections));
  const headingCounts = new Map<string, number>();
  for (const { heading } of layout.sections) {
    if (heading) headingCounts.set(heading, (headingCounts.get(heading) ?? 0) + 1);
  }
  for (const section of layout.sections) {
    const paragraph = firstParagraph(section);
    if (!productSections.has(section) && paragraph?.paragraphEnd !== undefined) {
      anchors.set(section, {section, offset:paragraph.paragraphEnd, position:'after-paragraph', chunk:paragraph});
    }
  }
  products.forEach((product, index) => {
    if (!product.product) return;
    const next = products[index + 1];
    if (next?.product && next.parent === product.parent && next.heading.start !== undefined) {
      anchors.set(product.heading, {
        section:product.heading, offset:next.heading.start, position:'between-products',
        chunk:product.sections.flatMap(section => section.chunks).at(-1),
      });
    }
    const parent = product.parent;
    if (parent?.level === 2 && product.heading.start !== undefined &&
      layout.sections.indexOf(product.heading) === layout.sections.indexOf(parent) + 1 && !anchors.has(parent)) {
      anchors.set(parent, {section:parent, offset:product.heading.start, position:'before-products'});
    }
  });
  return [...anchors.values()].filter(({section}) => section.heading && headingCounts.get(section.heading) === 1);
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

const queryStop = new Set('a about active add all also am an and any are as at be been being both but by can choose day do does doing during each even faq faqs few first for from good had has have having here how if in into is it its just know last less like many may more most much my need new no not now of often on one only or our out over people per really right same say see should so some still such than that the their them then there these they this those time to too under up use used very was we well were what when where which who why will with would yes you your'.split(' '));

function searchTerms(text: string) {
  return words(text.toLowerCase()).filter(word =>
    /\p{L}/u.test(word) && !/['’]/.test(word) && !queryStop.has(word) && !/^(?:cm|kg|ml|mm|g|uk)$/.test(word));
}

export function describeGap(layout: Layout, stretch: Stretch) {
  const anchors = imageAnchors(layout);
  let position = 0;
  let nearest: Anchor | undefined;
  let bestDistance = Infinity;
  for (const part of stretch.parts) {
    position += part.chunk.words;
    if (position === stretch.wordCount) continue;
    const anchor = anchors.find(item => item.chunk === part.chunk &&
      (!stretch.productCount || item.position === 'between-products'));
    if (!anchor) continue;
    const distance = Math.abs(position - stretch.wordCount / 2);
    if (distance < bestDistance) {
      nearest = anchor;
      bestDistance = distance;
    }
  }
  if (!nearest && stretch.productCount) {
    const preceding = layout.sections[layout.sections.indexOf(stretch.first) - 1];
    nearest = anchors.find(anchor => anchor.section === preceding && preceding?.level === 2);
  }
  const subject = searchTerms(layout.subject).slice(0, 6);
  const section = searchTerms((nearest?.section ?? stretch.first).heading ?? '');
  const query = [...new Set([...subject, ...section])].slice(0, subject.length + 4).join(' ');
  return {
    after: nearest?.section.heading ?? null,
    position: nearest?.position ?? null,
    startHeading: sectionName(stretch.first),
    endHeading: sectionName(stretch.last),
    wordCount: stretch.wordCount,
    productRun: stretch.productCount > 0,
    productCount: stretch.productCount,
    query,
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
  IMAGE_HEADING_NO_PARAGRAPH: 'Choose an existing safe placement from images gaps.',
};

export class ImageHeadingError extends Error {
  constructor(public code: keyof typeof headingFixes, message: string) { super(message); }
  get next() { return headingFixes[this.code]; }
}

export function inlinePlacement(data: Doc, body: string, after: string) {
  const label = after.trim().replace(/\s+/g, ' ');
  const layout = imageLayout(data, body);
  const matches = layout.sections.filter(section => section.heading === label);
  if (!matches.length) throw new ImageHeadingError('IMAGE_HEADING_NOT_FOUND', `No heading matches "${label}"`);
  if (matches.length > 1) throw new ImageHeadingError('IMAGE_HEADING_AMBIGUOUS', `More than one heading matches "${label}"`);
  const section = matches[0];
  const anchor = imageAnchors(layout).find(item => item.section === section);
  if (!anchor) throw new ImageHeadingError('IMAGE_HEADING_NO_PARAGRAPH', `No safe inline placement under "${label}"`);
  let offset = anchor.position === 'after-paragraph'
    ? anchor.offset : body.replace(/\r\n?/g, '\n').slice(0, anchor.offset).trimEnd().length;
  for (const match of body.matchAll(/\r\n/g)) {
    if (match.index >= offset) break;
    offset++;
  }
  const end = anchor.position === 'between-products'
    ? layout.sections.findIndex(item => item.start === anchor.offset)
    : layout.sections.indexOf(section) + 1;
  const assets = layout.sections.slice(layout.sections.indexOf(section), end)
    .flatMap(item => item.chunks.flatMap(chunk => chunk.image ? [chunk.image] : []));
  return { heading: label, offset, assets, position: anchor.position };
}
