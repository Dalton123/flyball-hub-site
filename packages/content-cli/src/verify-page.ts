import { JSDOM, VirtualConsole } from 'jsdom';
import type { Doc } from './sanity.js';

export const verifyFixes = {
  VERIFY_UNSUPPORTED_TYPE: 'Use a published blog or page slug or document ID.',
  VERIFY_INVALID_PAGE_SLUG: 'Check that the Sanity page slug is a root-relative site path.',
  VERIFY_PAGE_FAILED: 'Inspect the failed checks and confirm the latest deployment includes the published page.',
};

export class VerifyError extends Error {
  constructor(public code: keyof typeof verifyFixes, message: string) { super(message); }
  get next() { return verifyFixes[this.code]; }
}

const normalize = (text: string | null | undefined) => (text ?? '').replace(/\s+/g, ' ').trim();
const site = 'https://www.flyballhub.com';
const sameUrl = (actual: string | null | undefined, expected: string) =>
  actual?.replace(/\/$/, '') === expected.replace(/\/$/, '');

function textBlockRendered(page: Document, block: Doc) {
  // React can stream completed page sections outside main in the HTML response.
  const heading = [...page.querySelectorAll('h2')].find(el => normalize(el.textContent) === normalize(block.title));
  if (block.title && !heading) return false;
  const section = heading?.closest('section') ?? page.body;
  const candidates = [...section.querySelectorAll('h2,h3,h4,h5,h6,p,li,tr')];
  let last = heading ? candidates.indexOf(heading) : -1;
  for (const item of block.richText ?? []) {
    if (item._type === 'table') {
      for (const row of item.rows ?? []) {
        const index = candidates.findIndex((el, i) => i > last && el.matches('tr') &&
          [...el.querySelectorAll('th,td')].map(cell => normalize(cell.textContent)).join('|') === (row.cells ?? []).map(normalize).join('|'));
        if (index < 0) return false;
        last = index;
      }
      continue;
    }
    if (item._type !== 'block') continue;
    const text = normalize((item.children ?? []).map((child: Doc) => child.text ?? '').join(''));
    if (!text) continue;
    const tag = item.listItem ? 'li' : ['h1', 'h2'].includes(item.style) ? 'h2'
      : /^h[3-6]$/.test(item.style) ? item.style : 'p';
    const index = candidates.findIndex((el, i) => i > last && el.matches(tag) && normalize(el.textContent) === text);
    if (index < 0) return false;
    last = index;
  }
  return true;
}

export async function verifyPage(doc: Doc, request: typeof fetch, insertedKeys?: Set<string>) {
  const path = doc.slug?.current;
  if (typeof path !== 'string' || !/^\/(?!\/)[^?#\\\s]*$/.test(path) || new URL(site + path).pathname !== path) {
    throw new VerifyError('VERIFY_INVALID_PAGE_SLUG', 'Invalid page slug');
  }
  const url = site + path;
  const urls = [url, site + '/sitemap.xml'];
  const [response, sitemapResponse] = await Promise.all(urls.map(url => request(url, {signal:AbortSignal.timeout(20000)})));
  const page = new JSDOM(await response.text(), {virtualConsole:new VirtualConsole()}).window.document;
  const sitemap = new JSDOM(await sitemapResponse.text()).window.document;
  const blocks: Doc[] = doc.pageBuilder ?? [];
  const hero = blocks.find(block => block._type === 'hero');
  const heading = hero ? hero.title : doc.title;
  // Match the metadata fallbacks used by the marketing page route.
  const titleField = doc.seoTitle ?? doc.title;
  const selectedTitle = path === '/features' && titleField === 'Flyball Hub Features | Team management, public events and video timing'
    ? 'Features: teams, events and video timing' : titleField;
  const fallbackTitle = path.slice(1);
  const seoTitle = selectedTitle || (fallbackTitle ? fallbackTitle[0].toUpperCase() + fallbackTitle.slice(1) : 'Flyball Hub');
  const fullTitle = seoTitle === 'Flyball Hub' || seoTitle.includes('| Flyball Hub') ? seoTitle : `${seoTitle} | Flyball Hub`;
  const description = (doc.seoDescription ?? doc.description) ||
    'Manage flyball teams, dogs, training sessions and RSVPs in one simple app, wherever your club races.';
  const textBlocks = blocks.filter(block => block._type === 'textBlock' && (!insertedKeys || insertedKeys.has(block._key)));
  const checks = {
    page: response.status === 200,
    title: !heading || [...page.querySelectorAll('h1')].some(el => normalize(el.textContent) === normalize(heading)),
    seoTitle: normalize(page.title) === normalize(fullTitle),
    seoDescription: normalize(page.querySelector('meta[name="description"]')?.getAttribute('content')) === normalize(description),
    canonical: sameUrl(page.querySelector('link[rel="canonical"]')?.getAttribute('href'), url),
    sitemap: sitemapResponse.status === 200 && [...sitemap.querySelectorAll('loc')].some(el => sameUrl(el.textContent?.trim(), url)),
    pageBuilder: (!insertedKeys || textBlocks.length === insertedKeys.size) && textBlocks.every(block => textBlockRendered(page, block)),
  };
  return {valid:Object.values(checks).every(Boolean), checks, urls};
}
