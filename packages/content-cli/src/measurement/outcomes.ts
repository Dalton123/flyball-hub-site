import { join } from 'node:path';
import { aggregatePageRows, contentDir, readSearchRows, type SearchReader } from '../overlap/gsc.js';
import { pathFor } from '../overlap/retrieval.js';
import type { Notice } from '../overlap/decisions.js';
import { client, type Sanity } from '../sanity.js';
import { gscLagDays, isDay, oldestSearchDate, rangeEnding, searchDate, shiftDate, sourceDate, type DateRange } from './dates.js';
import { MeasurementError, measurementFixes } from './errors.js';
import { configuredGa4, zeroEvents, type Ga4Reader } from './ga4.js';
import { matchesPlanTarget, readMeasurementPlan } from './plan.js';

import {
  readLedger, windowDays, windowKey, withLedgerLock, writeLedger,
  type CollectedWindow, type Ledger, type Measurement, type OutcomeWindow, type Publication,
} from './ledger.js';
type PublishedDoc = {_id: string; _type: string; slug: string; publishedAt?: string; _updatedAt?: string};
type Discovery = {publications: Publication[]; unmatchedRefreshes: string[]};

type CommonOptions = {dir?: string; plan?: string};
type Dependencies = {api?: Pick<Sanity, 'query'>; readGsc?: SearchReader; now?: Date; ga4?: Ga4Reader | null};

async function discover(options: CommonOptions, today: string, known: Map<string, Publication>, api?: Pick<Sanity, 'query'>): Promise<Discovery> {
  const slots = readMeasurementPlan(options.plan ?? join(contentDir(), 'pipeline', 'plan.json'), !options.plan);
  let docs: PublishedDoc[];
  try {
    docs = await (api ?? client()).query<PublishedDoc[]>(`*[
      _type in ["blog","page","breed","organisation"] && defined(slug.current) && !(_id in path("drafts.**"))
    ]{_id,_type,_updatedAt,publishedAt,"slug":slug.current}`);
  } catch {
    throw new MeasurementError('MEASUREMENT_SANITY_UNAVAILABLE', 'Published Sanity documents could not be read.');
  }
  const pages = docs.flatMap(doc => {
    const path = pathFor(doc.slug, doc._type);
    return path && !doc._id.startsWith('drafts.') ? [{...doc, path}] : [];
  });
  const publications: Publication[] = pages.flatMap(page => {
    const date = sourceDate(page.publishedAt);
    return date && date <= today ? [{id:`publish:${page.path}`, path:page.path, date, type:'publish'}] : [];
  });
  const unmatchedRefreshes: string[] = [];
  for (const slot of slots) {
    if (slot.status !== 'published' || !slot.target_slug) continue;
    const pagesForSlot = pages.filter(page => matchesPlanTarget(slot.url ?? slot.target_url ?? slot.target_slug, page.path));
    const page = pagesForSlot.length === 1 ? pagesForSlot[0] : undefined;
    const date = sourceDate(page?._updatedAt);
    const slotDate = sourceDate(slot.published_at ?? slot.date);
    const id = `refresh:${page?.path}:${slotDate ?? slot.id ?? date}`;
    if (known.has(id)) continue;
    if (!page || !date || (slotDate && date !== slotDate) || date > today) {
      unmatchedRefreshes.push(slot.target_slug);
      continue;
    }
    publications.push({id, path:page.path, date, type:'refresh'});
  }
  return {publications, unmatchedRefreshes};
}

function windows(publications: Publication[], finalDay: string): OutcomeWindow[] {
  return publications.flatMap(publication => windowDays.map(days => ({
    ...publication, days,
    after:rangeEnding(shiftDate(publication.date, days), days),
    before:publication.type === 'refresh' ? rangeEnding(shiftDate(publication.date, -1), days) : null,
  })).filter(window => window.after.end <= finalDay));
}


const outcomeDir = (options: CommonOptions) =>
  options.dir ?? process.env.FLYBALL_OUTCOMES_DIR ?? join(contentDir(), 'pipeline', 'outcomes');

function readWindows(due: OutcomeWindow[], today: string, readGsc: SearchReader, ga4: Ga4Reader | null, onGa4Failure: () => void): CollectedWindow[] {
  const earliest = oldestSearchDate(today);
  const ranges = new Map<string, DateRange & {dimensions: ['page']; paths: string[]}>();
  const rangeKey = ({start, end}: DateRange) => `${start}/${end}`;
  for (const window of due) {
    for (const range of [window.after, window.before]) {
      if (!range || range.start < earliest) continue;
      const key = rangeKey(range);
      const request = ranges.get(key) ?? {...range, dimensions:['page'], paths:[]};
      if (!request.paths.includes(window.path)) request.paths.push(window.path);
      ranges.set(key, request);
    }
  }
  const rows = ranges.size ? readGsc([...ranges.values()]) : [];
  const metrics = new Map([...ranges.keys()].map((key, index) => [key, aggregatePageRows(rows[index])]));
  let counts = new Map<string, ReturnType<Ga4Reader>[number]>();
  if (ranges.size && ga4) {
    try {
      const results = ga4([...ranges.values()].map(({start, end}) => ({start, end})));
      if (results.length !== ranges.size) throw new Error('Missing GA4 results');
      counts = new Map([...ranges.keys()].map((key, index) => [key, results[index]]));
    } catch {
      onGa4Failure();
    }
  }
  const measure = (range: DateRange, path: string): Measurement => {
    if (range.start < earliest) return {...range, gsc:null, ga4:null, coverage:'outside_gsc_retention'};
    const {clicks, impressions, position} = metrics.get(rangeKey(range))?.get(path) ?? {clicks:0, impressions:0, position:0};
    const gsc = {clicks, impressions, ctr:impressions ? clicks / impressions : null, position:impressions ? position : null};
    const events = counts.get(rangeKey(range));
    return {...range, gsc, ga4:events ? events.get(path) ?? {...zeroEvents} : null, coverage:'available'};
  };
  return due.map(window => ({
    ...window, collectedOn:today,
    after:measure(window.after, window.path),
    before:window.before && measure(window.before, window.path),
  }));
}

export async function outcomes(options: CommonOptions & {action:'due' | 'collect'}, deps: Dependencies = {}) {
  const today = searchDate(deps.now ?? new Date());
  const finalDay = shiftDate(today, -gscLagDays);
  const dir = outcomeDir(options);
  const file = join(dir, 'ledger.json');

  const run = async () => {
    const ledger = readLedger(file);
    const known = new Map(ledger.publications.map(publication => [publication.id, publication]));
    const {publications, unmatchedRefreshes} = await discover(options, today, known, deps.api);
    for (const publication of publications) {
      if (!known.has(publication.id)) known.set(publication.id, publication);
    }
    const registered = [...known.values()];
    const completed = new Set(ledger.collected.map(windowKey));
    const due = windows(registered, finalDay).filter(window => !completed.has(windowKey(window)));
    const collected: CollectedWindow[] = [];
    const notices: Notice[] = [];
    if (unmatchedRefreshes.length) notices.push({
      code:'OUTCOMES_REFRESH_UNMATCHED', severity:'warning', next:measurementFixes.OUTCOMES_REFRESH_UNMATCHED,
      message:'Some published refresh slots did not have a matching Sanity revision date.',
    });

    if (options.action === 'collect') {
      let ga4 = deps.ga4 === undefined ? configuredGa4() : deps.ga4;
      const warnGa4 = (message: string) => notices.push({
        code:'GA4_UNAVAILABLE', severity:'warning', next:measurementFixes.GA4_UNAVAILABLE, message,
      });
      if (!ga4) warnGa4('GA4 credentials and property access were unavailable.');
      const updated: Ledger = {...ledger, publications:registered};
      // Checkpoint each bounded batch so a later provider error can retry the remaining windows.
      const batchSize = 10;
      for (let offset = 0; offset < due.length; offset += batchSize) {
        const batch = readWindows(due.slice(offset, offset + batchSize), today, deps.readGsc ?? readSearchRows, ga4, () => {
          ga4 = null;
          warnGa4('GA4 could not return complete event counts. Search Console results are available.');
        });
        collected.push(...batch);
        updated.collected.push(...batch);
        writeLedger(file, updated);
      }
      if (!due.length && registered.length !== ledger.publications.length) writeLedger(file, updated);
    }
    return {data:{ledger:file, finalDay, registered:registered.length, due, unmatchedRefreshes, collected}, notices};
  };
  return options.action === 'collect' ? withLedgerLock(dir, run) : run();
}


export function outcomesReport(options: CommonOptions & {since: string}) {
  if (!isDay(options.since)) throw new Error('Invalid measurement arguments: --since must be YYYY-MM-DD');
  const file = join(outcomeDir(options), 'ledger.json');
  const rows = readLedger(file, true).collected.filter(window => window.collectedOn >= options.since).map(window => {
    const after = window.after.gsc?.clicks;
    const before = window.before?.gsc?.clicks;
    return {...window, clickDelta:after === undefined || before === undefined ? null : after - before};
  });
  const comparable = rows.flatMap(row => row.clickDelta === null ? [] : [{...row, clickDelta:row.clickDelta}]);
  const winners = comparable.filter(row => row.clickDelta > 0).sort((a,b) => b.clickDelta - a.clickDelta);
  const losers = comparable.filter(row => row.clickDelta < 0).sort((a,b) => a.clickDelta - b.clickDelta);
  const unchanged = comparable.filter(row => row.clickDelta === 0);
  const newPublications = rows.filter(row => row.type === 'publish').sort((a,b) =>
    a.days - b.days || (b.after.gsc?.clicks ?? -1) - (a.after.gsc?.clicks ?? -1));
  const incompleteRefreshes = rows.filter(row => row.type === 'refresh' && row.clickDelta === null);
  const order = [
    ['Winner', winners], ['Loser', losers], ['Unchanged', unchanged],
    ['New', newPublications], ['Incomplete baseline or result', incompleteRefreshes],
  ] as const;
  const display = (value: number | null | undefined) => value ?? '—';
  const markdown = [
    `### Outcomes collected since ${options.since}`,
    '',
    '| Result | Page | Window | Clicks | Baseline | Δ clicks | Impressions | CTR | Avg. position | App CTA clicks | Affiliate clicks |',
    '| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |',
    ...order.flatMap(([label, results]) => results.map(row => {
      const {gsc, ga4} = row.after;
      const ctr = gsc?.ctr == null ? '—' : `${(gsc.ctr * 100).toFixed(2)}%`;
      const path = row.path.replaceAll('|', '%7C');
      return `| ${label} | ${path} | ${row.days}d | ${display(gsc?.clicks)} | ${display(row.before?.gsc?.clicks)} | ${display(row.clickDelta)} | ${display(gsc?.impressions)} | ${ctr} | ${gsc?.position?.toFixed(1) ?? '—'} | ${display(ga4?.app_cta_click)} | ${display(ga4?.affiliate_click)} |`;
    })),
    ...(rows.length ? [] : ['', 'No windows were collected in this period.']),
  ].join('\n');
  return {ledger:file, since:options.since, winners, losers, unchanged, newPublications, incompleteRefreshes, markdown};
}
