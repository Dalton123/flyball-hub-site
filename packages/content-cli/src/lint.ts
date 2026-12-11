// Draft-time versions of the squirrelscan rules that fire on live Flyball Hub posts.
// Each check is a warning: the publish operator judges them, they never block on their own.
import { marked } from 'marked';
import { blockComment, describeGap, imageLayout, productStretches, spacingStretches, type Layout } from './image-layout.js';

type Warn = (rule: string, message: string) => void;
type Data = Record<string, any>;

const SITE_SUFFIX = ' | Flyball Hub';
const TITLE_MAX = 75; // squirrel core/meta-title
const DESCRIPTION_RANGE = [70, 160]; // squirrel core/meta-description
const DENSITY_MAX = 0.03; // squirrel content/keyword-stuffing flagged 3.3% and up
const ANSWER_WORDS_MAX = 60;
const IMAGE_SPACING_BODY_MIN = 600;
const IMAGE_SPACING_WORDS_MAX = 400;
const PRODUCT_RUN_MIN = 3;

export const imageLintFixes = {
  IMAGE_SPACING: 'During drafting, run images gaps and record a checked inline candidate with images candidate add.',
  PRODUCT_RUN_NO_IMAGE: 'During drafting, use images gaps and record a checked inline candidate with images candidate add for a break between products.',
};

export function findImageGaps(layout: Layout) {
  const spacing = layout.wordCount > IMAGE_SPACING_BODY_MIN ? spacingStretches(layout, IMAGE_SPACING_WORDS_MAX) : [];
  return [...spacing, ...productStretches(layout, PRODUCT_RUN_MIN)].map(stretch => describeGap(layout, stretch));
}
// Mirror the editorial list in the content vault so validation works without it.
const AI_WORDS = /\b(?:delve|crucial|comprehensive|leverage|robust|utilize|facilitate|enhance|streamline|pivotal|in conclusion|it['’]s important to note|whether you['’]re a beginner or expert|in today['’]s fast-paced world|let['’]s dive in|without further ado)\b/gi;

const STOP = new Set(`a about above after again all also am an and any are as at be because been before being below between both but by can could did do does doing down during each even every few for from further get gets had has have having he her here hers him his how i if in into is it its itself just let like make many may me might more most much must my no nor not now of off on once one only or other our out over own per same she should so some such than that the their them then there these they this those through to too under until up us very was way we well were what when where which while who why will with would yes you your yours dont don't it's you're they're`.split(/\s+/));

// US spellings that UK posts should not use (squirrel i18n/locale-mixing). Ambiguous words are left out.
const US_SPELLINGS: [RegExp, string][] = [
  [/\bbehavior(s|al|ally)?\b/gi, 'behaviour'], [/\bcolor(s|ed|ful|ing)?\b/gi, 'colour'], [/\bfavorite(s)?\b/gi, 'favourite'],
  [/\bcenter(s|ed)?\b/gi, 'centre'], [/\borganiz(e|ed|es|ing|ation|ations)\b/gi, 'organis-'], [/\brealiz(e|ed|es|ing)\b/gi, 'realis-'],
  [/\brecogniz(e|ed|es|ing)\b/gi, 'recognis-'], [/\bsocializ(e|ed|es|ing|ation)\b/gi, 'socialis-'], [/\bprioritiz(e|ed|es|ing)\b/gi, 'prioritis-'],
  [/\bgray\b/gi, 'grey'], [/\banalyz(e|ed|es|ing)\b/gi, 'analys-'], [/\bneighbor(s|hood|ing)?\b/gi, 'neighbour'], [/\bhonor(s|ed)?\b/gi, 'honour'],
  [/\bflavor(s|ed)?\b/gi, 'flavour'], [/\bodor(s)?\b/gi, 'odour'], [/\bfiber(s)?\b/gi, 'fibre'], [/\btheater\b/gi, 'theatre'],
  [/\bdefense\b/gi, 'defence'], [/\btravel(ed|ing|er|ers)\b/gi, 'travell-'], [/\bcancel(ed|ing)\b/gi, 'cancell-'], [/\bjewelry\b/gi, 'jewellery'],
  [/\benrollment\b/gi, 'enrolment'], [/\bfulfill\b/gi, 'fulfil'], [/\bcatalog\b/gi, 'catalogue'], [/\blabor\b/gi, 'labour'],
];

// Matches the site's heading ids (apps/web/src/utils.ts convertToSlug).
export function headingSlug(text: string): string {
  return text.trim().replace(/[^a-zA-Z0-9 ]/g, '').toLowerCase().trim().replace(/\s+/g, '-');
}

const plain = (s: string) => s.replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/[*_`~]/g, '').trim();

export function lintContent(data: Data, body: string, warn: Warn): void {
  const specials = [...body.matchAll(blockComment)].map(m => { try { return JSON.parse(m[1]); } catch { return null; } }).filter(Boolean);
  const clean = body.replace(/<!--[^]*?-->/g, '');
  const tokens = marked.lexer(clean);
  const headings = tokens.filter((t): t is any => t.type === 'heading').map(t => plain(t.text));

  // core/meta-title and content/title-pattern-outlier
  const title = String(data.seoTitle || data.title || '').trim();
  if (title && (title + SITE_SUFFIX).length > TITLE_MAX) warn('SEO_TITLE_LENGTH', `Title is ${title.length} characters; keep it to ${TITLE_MAX - SITE_SUFFIX.length} so it fits ${TITLE_MAX} with "${SITE_SUFFIX.trim()}"`);
  if (/^flyball hub\b/i.test(title)) warn('SEO_TITLE_BRAND', 'Leave "Flyball Hub" off the start of the title: the site adds it at the end');

  // core/meta-description
  const desc = String(data.seoDescription || data.description || '').trim();
  if (desc && (desc.length < DESCRIPTION_RANGE[0] || desc.length > DESCRIPTION_RANGE[1])) warn('META_DESCRIPTION_LENGTH', `Description is ${desc.length} characters; aim for ${DESCRIPTION_RANGE[0]} to ${DESCRIPTION_RANGE[1]}`);

  // ax/answer-blocks: a question heading opens with a short answer that names its subject
  tokens.forEach((t: any, i) => {
    if (t.type !== 'heading' || t.depth < 2 || t.depth > 3 || !/\?\s*$/.test(t.text)) return;
    const next: any = tokens.slice(i + 1).find((x: any) => x.type !== 'space');
    const q = plain(t.text);
    if (!next || next.type !== 'paragraph') { warn('ANSWER_FIRST', `"${q}" should open with a short answer paragraph`); return; }
    const text = plain(next.text);
    if (/^(it|they|this|these|that|those|he|she|them|its)\b/i.test(text)) warn('ANSWER_FIRST', `The answer under "${q}" opens with a pronoun; name the subject so it can be quoted alone`);
    else if (text.split(/(?<=[.!?])\s+/).slice(0, 2).join(' ').split(/\s+/).length > ANSWER_WORDS_MAX) warn('ANSWER_FIRST', `The answer under "${q}" takes over ${ANSWER_WORDS_MAX} words in its first two sentences`);
  });

  // content/keyword-stuffing
  const words = clean.replace(/\]\([^)]*\)/g, ']').toLowerCase().match(/[a-z][a-z'’-]*[a-z]/g) || [];
  const counts = new Map<string, number>();
  for (const w of words) if (!STOP.has(w.replace('’', "'")) && w.length > 2) counts.set(w, (counts.get(w) || 0) + 1);
  for (const [w, c] of counts) if (c >= 10 && words.length && c / words.length > DENSITY_MAX) warn('KEYWORD_DENSITY', `"${w}" is ${(100 * c / words.length).toFixed(1)}% of words (${c} uses); vary the wording`);

  // i18n/locale-mixing
  const prose = clean.replace(/\]\([^)]*\)/g, ']').replace(/`[^`]*`/g, '');
  const aiWords = new Set(`${title}\n${desc}\n${prose}`.match(AI_WORDS)?.map(word => word.toLowerCase()));
  if (aiWords.size) warn('AI_WORDS', `Review wording on the AI-word list: ${[...aiWords].join(', ')}`);
  const us = US_SPELLINGS.flatMap(([re, uk]) => [...prose.matchAll(re)].map(m => `${m[0]} (UK: ${uk})`));
  if (us.length) warn('UK_SPELLING', `US spellings: ${[...new Set(us)].slice(0, 8).join(', ')}`);

  // content/typography: mixed straight and curly quotes
  const straight = (prose.match(/[A-Za-z]'[A-Za-z]|(^|\s)["'][A-Za-z]/g) || []).length;
  const curly = (prose.match(/[‘’“”]/g) || []).length;
  if (straight && curly) warn('MIXED_QUOTES', `${straight} straight and ${curly} curly quotes; use one style`);

  // links/anchor-target-conflict, repeated targets and links/broken-anchors
  const links: { text: string; href: string }[] = [];
  marked.walkTokens(tokens, (t: any) => { if (t.type === 'link') links.push({ text: plain(t.text).toLowerCase(), href: t.href }); });
  const internal = links.filter(l => l.href.startsWith('/') || l.href.startsWith('#'));
  const byText = new Map<string, Set<string>>(); const byTarget = new Map<string, number>();
  for (const l of internal) {
    const target = l.href.split('#')[0];
    if (target) { byTarget.set(target, (byTarget.get(target) || 0) + 1); if (!byText.has(l.text)) byText.set(l.text, new Set()); byText.get(l.text)!.add(target); }
  }
  for (const [text, targets] of byText) if (targets.size > 1) warn('ANCHOR_CONFLICT', `"${text}" links to ${[...targets].join(' and ')}; one anchor text should mean one page`);
  for (const [target, n] of byTarget) if (n > 1) warn('INTERNAL_LINK_REPEAT', `${target} is linked ${n} times; link each page once`);
  const own = data.slug ? '/blog/' + String(data.slug).replace(/^\/?(blog\/)?/, '') : null;
  const ids = new Set(headings.map(headingSlug));
  for (const l of internal) {
    const [path, frag] = l.href.split('#');
    if (frag && (!path || path === own) && !ids.has(frag)) warn('BROKEN_ANCHOR', `#${frag} matches no heading in this post`);
  }

  if (!data.type || data.type === 'blog') {
    for (const gap of findImageGaps(imageLayout(data, body))) {
      if (gap.productRun) {
        warn('PRODUCT_RUN_NO_IMAGE', `"${gap.startHeading}" through "${gap.endHeading}": ${gap.productCount} consecutive product sections without an image`);
      } else {
        warn('IMAGE_SPACING', `"${gap.startHeading}": ${gap.wordCount} body words without an image`);
      }
    }
  }

  // a11y/image-redundant-alt
  const repeats = new Set([title, ...headings].map(s => s.toLowerCase()).filter(Boolean));
  const alts = [data.image?.alt, ...specials.filter((b: any) => b._type === 'image').map((b: any) => b.alt)].filter(Boolean).map(String);
  for (const alt of alts) if (repeats.has(alt.trim().toLowerCase())) warn('IMAGE_ALT_REDUNDANT', `Alt text "${alt}" repeats a title or heading; describe what the image shows`);
}
