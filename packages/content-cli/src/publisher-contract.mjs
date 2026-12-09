/** Shared pure publisher builders. No credentials, dependencies or transports. */
import fs from 'node:fs';
import { pathToFileURL } from 'node:url';

const prefixes = { blog: '/blog/', breed: '/breeds/', organisation: '/organisations/' };
const common = ['image', 'seoTitle', 'seoDescription', 'seoImage', 'seoNoIndex', 'seoHideFromLists', 'ogTitle', 'ogDescription', 'ogImage'];
const fields = {
  blog: ['title', 'description', 'authors', 'publishedAt', 'productList', 'howToSteps'],
  breed: ['name', 'verdict', 'verdictRating', 'stats', 'pros', 'cons'],
  organisation: ['name', 'shortName', 'summary', 'organisationType', 'region', 'countries', 'foundedYear', 'status', 'heroImage', 'quickFacts', 'officialLinks', 'officialSources', 'lastVerifiedAt'],
};
function requireValue(ok, message) { if (!ok) throw new Error(message); }
function text(value) { return typeof value === 'string' && value.trim().length > 0; }
function list(value) { return Array.isArray(value) && value.length > 0; }
export function normalizeSlug(slug, type) {
  requireValue(prefixes[type], `Unsupported publisher type: ${type}`);
  requireValue(typeof slug === 'string', 'Slug required');
  const tail = slug.startsWith(prefixes[type]) ? slug.slice(prefixes[type].length) : slug;
  requireValue(/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(tail), 'Exact canonical slug required');
  return prefixes[type] + tail;
}
export function buildNewDocument(frontmatter, portableText, type = 'blog', publicationDate) {
  requireValue(!frontmatter.sanity_id && !frontmatter._rev, 'Existing documents require the approved refresh workflow');
  const slug = normalizeSlug(frontmatter.slug, type);
  const document = { _id: `${type}-${slug.slice(prefixes[type].length)}`, _type: type, slug: { _type: 'slug', current: slug } };
  for (const field of [...common, ...fields[type]]) {
    if (frontmatter[field] !== undefined) document[field] = structuredClone(frontmatter[field]);
  }
  document.richText = structuredClone(portableText);
  requireValue(list(document.richText), 'Final validated Portable Text required');
  // Preserve all reviewed keys, marks, sponsor and image objects verbatim.
  if (type === 'blog') {
    requireValue(text(document.title) && text(document.description), 'Blog title and description required');
    document.publishedAt = publicationDate || document.publishedAt;
    requireValue(text(document.publishedAt) && !Number.isNaN(Date.parse(document.publishedAt)), 'Explicit publication date required');
    document.authors ??= [{ _key: 'author', _type: 'reference', _ref: '9a2adbf1-995c-4a98-9d31-6f8040407352' }];
  } else {
    document.name ||= frontmatter.title;
    requireValue(text(document.name), `${type} name required`);
  }
  if (type === 'breed') {
    requireValue(text(document.verdict) && document.verdict.length <= 100 && Number.isInteger(document.verdictRating) && document.verdictRating >= 1 && document.verdictRating <= 5, 'Valid breed verdict/rating required');
    requireValue(document.image?.asset?._ref && text(document.image.alt), 'Reviewed breed image and alt required');
    const stats = document.stats;
    requireValue(stats && ['Small', 'Medium', 'Large'].includes(stats.size) && ['Slow', 'Medium', 'Fast', 'Very Fast'].includes(stats.speed) && ['energy', 'trainability'].every(k => Number.isInteger(stats[k]) && stats[k] >= 1 && stats[k] <= 5), 'Valid breed stats required');
    requireValue(list(document.pros) && list(document.cons) && [...document.pros, ...document.cons].every(text), 'Breed pros and cons required');
  }
  if (type === 'organisation') {
    requireValue(text(document.shortName) && document.shortName.length >= 2 && document.shortName.length <= 30 && text(document.summary) && document.summary.length >= 40 && document.summary.length <= 300, 'Organisation shortName and summary required');
    requireValue(['league', 'governingBody', 'sanctioningBody', 'other'].includes(document.organisationType), 'Valid organisation type required');
    requireValue(text(document.region) && list(document.countries) && document.countries.every(text), 'Organisation coverage required');
    const validDate = v => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(v)) && v <= new Date().toISOString().slice(0, 10);
    requireValue(validDate(document.lastVerifiedAt), 'Organisation verification date required');
    for (const key of ['officialLinks', 'officialSources']) {
      requireValue(list(document[key]), `${key} required`);
      for (const entry of document[key]) {
        requireValue(text(entry._key) && text(entry.label) && validDate(entry.verifiedAt), `Keyed verified ${key} required`);
        const url = new URL(entry.url);
        requireValue(url.protocol === 'https:', 'Official URLs require HTTPS');
        if (key === 'officialLinks') requireValue(['officialSite', 'rules', 'joinRegister', 'events', 'results', 'records', 'titles', 'teamClubFinder', 'contact', 'other'].includes(entry.category), 'Official link category required');
      }
      requireValue(new Set(document[key].map(v => v._key)).size === document[key].length, 'Duplicate official source/link keys');
    }
    requireValue(document.officialLinks.filter(v => v.primary).length <= 1, 'Only one primary official link allowed');
  }
  return document;
}
export function buildMutation(frontmatter, portableText, type = 'blog', publicationDate) {
  return { mutations: [{ create: buildNewDocument(frontmatter, portableText, type, publicationDate) }] };
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const input = JSON.parse(fs.readFileSync(0, 'utf8'));
    process.stdout.write(JSON.stringify(buildMutation(input.frontmatter, input.portable_text, input.content_type, input.publication_date)));
  } catch (error) { process.stderr.write(error.message + '\n'); process.exitCode = 2; }
}
