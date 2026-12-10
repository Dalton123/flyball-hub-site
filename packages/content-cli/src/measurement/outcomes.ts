import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import matter from 'gray-matter';
import { aggregatePageRows, contentDir, readSearchRows, type SearchReader } from '../overlap/gsc.js';
import { pathFor } from '../overlap/retrieval.js';
import type { Notice } from '../overlap/decisions.js';
import { client, type Sanity } from '../sanity.js';
import { gscLagDays, isDay, oldestSearchDate, rangeEnding, searchDate, shiftDate, sourceDate, type DateRange } from './dates.js';
import { MeasurementError, measurementFixes } from './errors.js';
import { configuredGa4, zeroEvents, type Ga4Reader } from './ga4.js';
import { matchesPlanTarget, planSlotLabel, planTargets, readMeasurementPlan } from './plan.js';

import {
  readLedger, windowDays, windowKey, withLedgerLock,
  type CollectedWindow, type Ledger, type Measurement, type OutcomeWindow, type Publication,
} from './ledger.js';
type PublishedDoc = {_id: string; _type: string; slug: string; publishedAt?: string; _updatedAt?: string};
type Discovery = {publications: Publication[]; livePaths: Set<string>; unmatchedRefreshes: string[]};

type CommonOptions = {dir?: string; plan?: string};
type Dependencies = {api?: Pick<Sanity, 'query'>; readGsc?: SearchReader; now?: Date; ga4?: Ga4Reader | null};

// A full ISO timestamp with an explicit zone; date-only or zoneless values are ambiguous.
const zonedTimestamp = (value: unknown): value is string =>
  typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/.test(value) && Number.isFinite(Date.parse(value));

function draftTarget(draft: string | undefined) {
  if (!draft) return {};
  try {
    const target = resolve(contentDir(), draft);
    const inside = relative(contentDir(), target);
    if (!inside || inside === '..' || inside.startsWith(`..${sep}`) || isAbsolute(inside)) return {};
    const {data} = matter.read(target, {engines:{javascript:() => ({})}});
    const text = (value: unknown) => typeof value === 'string' ? value.trim() || undefined : undefined;
    return {id:text(data.sanity_id), slug:text(data.target_slug) ?? text(data.slug)};
  } catch {
    return {};
  }
}

async function discover(options: CommonOptions, today: string, since: string, known: Map<string, Publication>, api?: Pick<Sanity, 'query'>): Promise<Discovery> {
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
  const publications: Publication[] = [];
  for (const page of pages) {
    const date = sourceDate(page.publishedAt);
    if (date && date >= since && date <= today) {
      publications.push({id:`publish:${page.path}`, path:page.path, date, type:'publish', publishedAt:page.publishedAt});
    }
  }

  const unmatchedRefreshes: string[] = [];
  for (const slot of slots) {
    if (slot.status !== 'published' || !(slot.type === 'refresh' || slot.target_slug)) continue;
    const targets = planTargets(slot);
    const draft = targets.length ? {} : draftTarget(slot.draft ?? slot.candidate?.draft);
    const byId = draft.id ? pages.find(page => page._id === draft.id) : undefined;
    if (draft.slug) targets.push(draft.slug);
    const matches = byId ? [byId] : pages.filter(page => targets.some(target => matchesPlanTarget(target, page.path)));
    const page = matches.length === 1 ? matches[0] : undefined;
    const slotDate = sourceDate(slot.published_at ?? slot.date);
    const updated = sourceDate(page?._updatedAt);
    const earliest = slotDate && shiftDate(slotDate, -1);
    const latest = slotDate && shiftDate(slotDate, 1);
    const slotTimestamp = isDay(slot.published_at) ? NaN : Date.parse(slot.published_at ?? '');
    if (page && slotDate && [...known.values()].some(publication => {
      if (publication.type !== 'refresh' || publication.path !== page.path) return false;
      const registeredTimestamp = isDay(publication.publishedAt) ? NaN : Date.parse(publication.publishedAt ?? '');
      if (Number.isFinite(slotTimestamp) && Number.isFinite(registeredTimestamp)) {
        // The plan records publication after deployment and verification have finished.
        return Math.abs(slotTimestamp - registeredTimestamp) <= 60 * 60 * 1000;
      }
      return publication.date === slotDate;
    })) continue;
    if (!page || !slotDate || !earliest || !latest || !updated || updated < earliest || updated > latest || updated > today) {
      // Without a page, only a registration at the slot's own publish time counts, so a
      // different refresh on the same date can't hide this one.
      if (slotDate && [...known.values()].some(publication => {
        if (publication.type !== 'refresh') return false;
        if (page) return publication.path === page.path && publication.date === slotDate;
        if (!zonedTimestamp(slot.published_at) || !zonedTimestamp(publication.publishedAt)) return false;
        return Math.abs(Date.parse(slot.published_at!) - Date.parse(publication.publishedAt!)) <= 60 * 60 * 1000;
      })) continue;
      unmatchedRefreshes.push(planSlotLabel(slot));
      continue;
    }
    const date = slot.published_at ? slotDate : updated;
    if (date >= since && date <= today) {
      publications.push({
        id:`refresh:${page.path}:${Number.isFinite(slotTimestamp) ? new Date(slotTimestamp).toISOString() : slotDate}`,
        path:page.path, date, type:'refresh',
        publishedAt:slot.published_at ?? page._updatedAt,
      });
    }
  }
  return {publications, livePaths:new Set(pages.map(page => page.path)), unmatchedRefreshes};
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

export async function registerOutcome(path: string, publishedAt: Date, kind: Publication['type']) {
  const dir = outcomeDir({});
  const file = join(dir, 'ledger.json');
  const date = searchDate(publishedAt);
  const timestamp = publishedAt.toISOString();
  const id = kind === 'refresh' ? `refresh:${path}:${timestamp}` : `publish:${path}`;
  await withLedgerLock(dir, async save => {
    const ledger = readLedger(file, false, date);
    const publication = {id, path, date, type:kind, publishedAt:timestamp};
    // Keep the first publication if discovery already saw the newly created live document.
    if (ledger.publications.some(entry => entry.id === id)) return;
    ledger.publications.push(publication);
    save(ledger);
  });
}

function finalSearchDay(today: string, cap: string, readGsc: SearchReader) {
  const [rows] = readGsc([{...rangeEnding(today, 7), dimensions:['date']}]);
  const dates = rows.map(row => row.keys[0]).filter(isDay).sort();
  const latest = dates.at(-1);
  return latest ? (latest < cap ? latest : cap) : null;
}

function overlaps(window: OutcomeWindow, publications: Publication[]) {
  return publications.filter(publication => {
    if (publication.id === window.id || publication.path !== window.path || publication.date > window.after.end) return false;
    if (publication.date !== window.date) return publication.date > window.date;
    return !publication.publishedAt || !window.publishedAt || Date.parse(publication.publishedAt) >= Date.parse(window.publishedAt);
  }).map(publication => publication.id);
}

function readWindows(due: OutcomeWindow[], publications: Publication[], livePaths: Set<string>, today: string, readGsc: SearchReader, ga4: Ga4Reader | null, onGa4Failure: () => void): CollectedWindow[] {
  const earliest = oldestSearchDate(today);
  const ranges = new Map<string, DateRange & {dimensions: ['page']; paths: string[]}>();
  const rangeKey = ({start, end}: DateRange) => `${start}/${end}`;
  for (const window of due) {
    if (!livePaths.has(window.path)) continue;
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
    if (!livePaths.has(path)) return {...range, gsc:null, ga4:null, coverage:'path_not_live'};
    if (range.start < earliest) return {...range, gsc:null, ga4:null, coverage:'outside_gsc_retention'};
    const {clicks, impressions, position} = metrics.get(rangeKey(range))?.get(path) ?? {clicks:0, impressions:0, position:0};
    const gsc = {clicks, impressions, ctr:impressions ? clicks / impressions : null, position:impressions ? position : null};
    const events = counts.get(rangeKey(range));
    return {...range, gsc, ga4:events ? events.get(path) ?? {...zeroEvents} : null, coverage:'available'};
  };
  return due.map(window => ({
    ...window, collectedOn:today, overlappedBy:overlaps(window, publications),
    after:measure(window.after, window.path),
    before:window.before && measure(window.before, window.path),
  }));
}

export async function outcomes(options: CommonOptions & {action:'due' | 'collect'; backfill?: string}, deps: Dependencies = {}) {
  if (options.backfill !== undefined && !isDay(options.backfill)) {
    throw new Error('Invalid measurement arguments: --backfill must be YYYY-MM-DD');
  }
  const today = searchDate(deps.now ?? new Date());
  const cap = shiftDate(today, -gscLagDays);
  const dir = outcomeDir(options);
  const file = join(dir, 'ledger.json');
  const readGsc = deps.readGsc ?? readSearchRows;

  const run = async (save?: (ledger: Ledger) => void) => {
    const ledger = readLedger(file, false, today);
    const since = options.backfill && options.backfill < ledger.startedOn ? options.backfill : ledger.startedOn;
    const known = new Map(ledger.publications.map(publication => [publication.id, publication]));
    const {publications, livePaths, unmatchedRefreshes} = await discover(options, today, since, known, deps.api);
    for (const publication of publications) {
      if (!known.has(publication.id)) known.set(publication.id, publication);
    }
    const registered = [...known.values()];
    const completed = new Set(ledger.collected.map(windowKey));
    const pending = windows(registered, cap).filter(window => !completed.has(windowKey(window)));
    const finalDay = save && pending.length ? finalSearchDay(today, cap, readGsc) : cap;
    const due = finalDay ? pending.filter(window => window.after.end <= finalDay) : [];
    const collected: CollectedWindow[] = [];
    const notices: Notice[] = [];
    if (unmatchedRefreshes.length) notices.push({
      code:'OUTCOMES_REFRESH_UNMATCHED', severity:'warning', next:measurementFixes.OUTCOMES_REFRESH_UNMATCHED,
      message:'Some published refresh slots could not be matched to a page and publication date.',
    });
    if (finalDay === null) notices.push({
      code:'OUTCOMES_GSC_NOT_FINAL', severity:'warning', next:measurementFixes.OUTCOMES_GSC_NOT_FINAL,
      message:'Search Console returned no final days in the last seven Pacific days.',
    });
    const nonLive = new Set(due.filter(window => !livePaths.has(window.path)).map(window => window.path));
    if (nonLive.size) notices.push({
      code:'OUTCOMES_PATH_NOT_LIVE', severity:'warning', next:measurementFixes.OUTCOMES_PATH_NOT_LIVE,
      message:`${nonLive.size} tracked path(s) are missing from the published Sanity documents. Their windows have no metrics.`,
    });

    if (save) {
      const updated: Ledger = {...ledger, publications:registered};
      if (!due.length) save(updated);
      let ga4 = deps.ga4 === undefined ? configuredGa4() : deps.ga4;
      const warnGa4 = (message: string) => notices.push({
        code:'GA4_UNAVAILABLE', severity:'warning', next:measurementFixes.GA4_UNAVAILABLE, message,
      });
      if (!ga4 && due.some(window => livePaths.has(window.path))) warnGa4('GA4 credentials and property access were unavailable.');
      // Checkpoint each bounded batch so a later provider error can retry the remaining windows.
      const batchSize = 10;
      for (let offset = 0; offset < due.length; offset += batchSize) {
        const batch = readWindows(due.slice(offset, offset + batchSize), registered, livePaths, today, readGsc, ga4, () => {
          ga4 = null;
          warnGa4('GA4 could not return complete event counts. Search Console results are available.');
        });
        collected.push(...batch);
        updated.collected.push(...batch);
        save(updated);
      }
    }
    return {data:{ledger:file, startedOn:ledger.startedOn, finalDay, registered:registered.length, due, unmatchedRefreshes, collected}, notices};
  };
  return options.action === 'collect' ? withLedgerLock(dir, run) : run();
}

export function outcomesReport(options: CommonOptions & {since: string}) {
  if (!isDay(options.since)) throw new Error('Invalid measurement arguments: --since must be YYYY-MM-DD');
  const file = join(outcomeDir(options), 'ledger.json');
  const rows = readLedger(file, true).collected.filter(window => window.collectedOn > options.since).map(window => {
    const after = window.after.gsc?.clicks;
    const before = window.before?.gsc?.clicks;
    return {...window, clickDelta:after === undefined || before === undefined ? null : after - before};
  });
  const pathNotLive = rows.filter(row => row.after.coverage === 'path_not_live');
  const overlapped = rows.filter(row => row.overlappedBy?.length && row.after.coverage !== 'path_not_live');
  const attributable = rows.filter(row => !row.overlappedBy?.length && row.after.coverage !== 'path_not_live');
  const comparable = attributable.flatMap(row => row.clickDelta === null ? [] : [{...row, clickDelta:row.clickDelta}]);
  const winners = comparable.filter(row => row.clickDelta > 0).sort((a,b) => b.clickDelta - a.clickDelta);
  const losers = comparable.filter(row => row.clickDelta < 0).sort((a,b) => a.clickDelta - b.clickDelta);
  const unchanged = comparable.filter(row => row.clickDelta === 0);
  const newPublications = attributable.filter(row => row.type === 'publish').sort((a,b) =>
    a.days - b.days || (b.after.gsc?.clicks ?? -1) - (a.after.gsc?.clicks ?? -1));
  const incompleteRefreshes = attributable.filter(row => row.type === 'refresh' && row.clickDelta === null);
  const order = [
    ['Winner', winners], ['Loser', losers], ['Unchanged', unchanged],
    ['New', newPublications], ['Incomplete baseline or result', incompleteRefreshes],
    ['Overlapping publication', overlapped], ['Path no longer live', pathNotLive],
  ] as const;
  const display = (value: number | null | undefined) => value ?? '—';
  const markdown = [
    `### Outcomes collected since ${options.since}`,
    '',
    '| Result | Page | Window | Clicks | Baseline | Δ clicks | Impressions | CTR | Avg. position | App CTA (landing sessions) | Affiliate clicks |',
    '| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |',
    ...order.flatMap(([label, results]) => results.map(row => {
      const {gsc, ga4} = row.after;
      const ctr = gsc?.ctr == null ? '—' : `${(gsc.ctr * 100).toFixed(2)}%`;
      const path = row.path.replaceAll('|', '%7C');
      return `| ${label} | ${path} | ${row.days}d | ${display(gsc?.clicks)} | ${display(row.before?.gsc?.clicks)} | ${display(row.clickDelta)} | ${display(gsc?.impressions)} | ${ctr} | ${gsc?.position?.toFixed(1) ?? '—'} | ${display(ga4?.app_cta_click)} | ${display(ga4?.affiliate_click)} |`;
    })),
    ...(rows.length ? [] : ['', 'No windows were collected in this period.']),
  ].join('\n');
  return {ledger:file, since:options.since, winners, losers, unchanged, newPublications, incompleteRefreshes, overlapped, pathNotLive, markdown};
}
