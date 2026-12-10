import { aggregatePageRows, normal, queryPageRows, readSearchRows, siteUrls, type SearchReader } from '../overlap/gsc.js';
import { livePages, queryMatch, sitePairs } from '../overlap/retrieval.js';
import type { Sanity } from '../sanity.js';
import { demandThresholds as limits, estimatedCtr } from './constants.js';
import { gscLagDays, rangeEnding, searchDate, shiftDate } from './dates.js';
import { MeasurementError } from './errors.js';
import { matchesPlanSlot, planSlotLabel, readMeasurementPlan } from './plan.js';

type Dependencies = {
  readGsc?: SearchReader;
  readSite?: typeof siteUrls;
  api?: Pick<Sanity, 'query'>;
  now?: Date;
};

const zeroPage = {clicks:0, impressions:0, position:0};
const normalQuery = (query: string) => query.trim().replace(/\s+/g, ' ').toLowerCase();

export async function demand(options: {plan?: string} = {}, deps: Dependencies = {}) {
  const slots = options.plan ? readMeasurementPlan(options.plan).filter(slot =>
    !['published', 'dropped', 'cancelled', 'skipped'].includes(slot.status ?? '')) : [];
  const end = shiftDate(searchDate(deps.now ?? new Date()), -gscLagDays);
  const recent = rangeEnding(end, limits.recentDays);
  const previous = rangeEnding(shiftDate(recent.start, -1), limits.recentDays);
  const queries = rangeEnding(end, limits.queryDays);
  const [recentPages, previousPages, queryPages, queryTotals] = (deps.readGsc ?? readSearchRows)([
    {...recent, dimensions:['page']},
    {...previous, dimensions:['page']},
    {...queries, dimensions:['query', 'page']},
    {...queries, dimensions:['query']},
  ]);
  const [pages, urls] = await Promise.all([
    livePages(deps.api).catch(() => {
      throw new MeasurementError('MEASUREMENT_SANITY_UNAVAILABLE', 'Published Sanity documents could not be read.');
    }),
    (deps.readSite ?? siteUrls)().catch(() => {
      throw new MeasurementError('MEASUREMENT_SITEMAP_UNAVAILABLE', 'The live sitemap could not be read.');
    }),
  ]);
  const current = aggregatePageRows(recentPages);
  const prior = aggregatePageRows(previousPages);
  const paths = [...new Set(urls.map(normal))];
  const byPath = new Map(pages.map(page => [page.path, page]));
  const slotsByPath = new Map<string, typeof slots>();
  const unmatchedPlanSlots = slots.flatMap(slot => {
    const matches = paths.filter(path => matchesPlanSlot(slot, path));
    for (const path of matches) {
      const planned = slotsByPath.get(path) ?? [];
      planned.push(slot);
      slotsByPath.set(path, planned);
    }
    return matches.length ? [] : [planSlotLabel(slot)];
  });
  const refreshCandidates = paths.flatMap(path => {
    const page = current.get(path) ?? zeroPage;
    const prev = prior.get(path) ?? zeroPage;
    const nearPageOne = page.impressions >= limits.nearMinImpressions &&
      page.position >= limits.nearFirstPosition && page.position <= limits.nearLastPosition;
    const lostClicks = prev.clicks - page.clicks;
    const declineFraction = prev.clicks ? lostClicks / prev.clicks : null;
    const decaying = prev.clicks >= limits.decayMinPreviousClicks && declineFraction !== null && declineFraction >= limits.decayMinFraction;
    if (!nearPageOne && !decaying) return [];
    const ctr = page.impressions ? page.clicks / page.impressions : null;
    const targetPosition = page.position > limits.bestTargetPosition
      ? Math.max(limits.bestTargetPosition, Math.floor(page.position - limits.maxPositionGain)) : null;
    const recoverableClicksEstimate = targetPosition === null || ctr === null ? 0 :
      Math.round(page.impressions * Math.max(0, estimatedCtr(targetPosition) - ctr));
    const planSlots = (slotsByPath.get(path) ?? [])
      .map(slot => ({id:slot.id ?? slot.candidate_id, date:slot.date, status:slot.status}));
    return [{
      path, title:byPath.get(path)?.title ?? path, nearPageOne, decaying, ctr,
      recent:{...page, position:page.impressions ? page.position : null},
      previous:{...prev, position:prev.impressions ? prev.position : null},
      declineFraction, lostClicks, targetPosition, recoverableClicksEstimate, alreadyPlanned:planSlots.length > 0, planSlots,
    }];
  }).sort((a,b) => Math.max(b.lostClicks, b.recoverableClicksEstimate) - Math.max(a.lostClicks, a.recoverableClicksEstimate) ||
    Number(b.nearPageOne) - Number(a.nearPageOne) || b.recent.impressions - a.recent.impressions || a.path.localeCompare(b.path));

  const evidence = queryPageRows(queryPages);
  const competingPages = sitePairs(pages, evidence, urls);
  const queryToPages = new Map<string, Map<string, number>>();
  for (const row of evidence) {
    const seen = queryToPages.get(row.query) ?? new Map<string, number>();
    seen.set(row.path, (seen.get(row.path) ?? 0) + row.impressions);
    queryToPages.set(row.query, seen);
  }
  const matchable = paths.flatMap(path => {
    const page = byPath.get(path);
    return [page?.title, page?.seoTitle, ...page?.h2s ?? [], path.split('/').at(-1)?.replaceAll('-', ' ')]
      .filter((value): value is string => Boolean(value));
  });
  const unknown = queryTotals.flatMap(row => {
    const query = normalQuery(row.keys[0]);
    if (!row.impressions || matchable.some(title => queryMatch(title, query))) return [];
    return [{query, impressions:row.impressions, position:row.position}];
  }).sort((a,b) => b.impressions - a.impressions || a.query.localeCompare(b.query));
  const unknownDemand = unknown.filter(row => row.impressions >= limits.unknownMinImpressions)
    .slice(0, limits.unknownLimit).map(row => {
      const observedPages = [...queryToPages.get(row.query) ?? []].map(([path, impressions]) => ({path, impressions}))
        .sort((a,b) => b.impressions - a.impressions || a.path.localeCompare(b.path));
      return {...row, observedPages, status:'unknown_match' as const};
    });

  return {
    periods:{recent, previous, queries},
    rowCounts:{recentPages:recentPages.length, previousPages:previousPages.length, queryPages:queryPages.length, queryTotals:queryTotals.length},
    method:{
      recoverableClicksEstimate:'Estimated incremental clicks per 28 days from current impressions and the gap between observed CTR and the reference CTR at the target position.',
      rank:'Candidates are ordered by the greater of clicks lost or estimated recoverable clicks.',
      unknownDemand:'Editorial review needed. No close match in the live page titles, slugs or headings.',
      decay:'A fall between adjacent periods can be seasonal. Check the relevant season before scheduling a refresh.',
      thresholds:limits,
    },
    nearPageOne:refreshCandidates.filter(page => page.nearPageOne),
    decaying:refreshCandidates.filter(page => page.decaying),
    refreshCandidates, competingPages, unmatchedPlanSlots,
    unknownDemand, unknownDemandCount:unknown.length,
  };
}
