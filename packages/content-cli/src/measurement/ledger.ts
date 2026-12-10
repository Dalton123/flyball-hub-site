import { randomUUID } from 'node:crypto';
import { linkSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { isDay, searchDate, type DateRange } from './dates.js';
import { MeasurementError } from './errors.js';

export const windowDays = [7, 28, 90] as const;
export type Publication = {id: string; path: string; date: string; type: 'publish' | 'refresh'; publishedAt?: string};
export type OutcomeWindow = Publication & {
  days: typeof windowDays[number];
  after: DateRange;
  before: DateRange | null;
};
export type SearchMetrics = {clicks: number; impressions: number; ctr: number | null; position: number | null};
export type EventCounts = {app_cta_click: number; affiliate_click: number};
export type Measurement = DateRange & {
  gsc: SearchMetrics | null;
  ga4: EventCounts | null;
  coverage: 'available' | 'outside_gsc_retention' | 'path_not_live';
};
export type CollectedWindow = Omit<OutcomeWindow, 'after' | 'before'> & {
  collectedOn: string;
  overlappedBy?: string[];
  after: Measurement;
  before: Measurement | null;
};
export type Ledger = {version: 1; startedOn: string; publications: Publication[]; collected: CollectedWindow[]};

const emptyLedger = (startedOn: string): Ledger => ({version:1, startedOn, publications:[], collected:[]});
export const windowKey = (window: {id: string; days: number}) => JSON.stringify([window.id, window.days]);

function isPublication(value: Publication | undefined): value is Publication {
  return !!value && typeof value.id === 'string' && typeof value.path === 'string'
    && value.path.startsWith('/') && isDay(value.date) && (value.type === 'publish' || value.type === 'refresh')
    && (value.publishedAt === undefined || (typeof value.publishedAt === 'string' && Number.isFinite(Date.parse(value.publishedAt))));
}

function isMeasurement(value: Measurement | undefined): value is Measurement {
  if (!value || !isDay(value.start) || !isDay(value.end) || value.start > value.end) return false;
  if (value.coverage === 'outside_gsc_retention' || value.coverage === 'path_not_live') return value.gsc === null && value.ga4 === null;
  return value.coverage === 'available' && !!value.gsc
    && [value.gsc.clicks, value.gsc.impressions].every(Number.isFinite)
    && [value.gsc.position, value.gsc.ctr].every(metric => metric === null || Number.isFinite(metric))
    && (value.ga4 === null || (!!value.ga4 && [value.ga4.app_cta_click, value.ga4.affiliate_click].every(Number.isFinite)));
}

export function readLedger(file: string, required = false, today = searchDate(new Date())): Ledger {
  try {
    const ledger: Omit<Ledger, 'startedOn'> & {startedOn?: string} = JSON.parse(readFileSync(file, 'utf8'));
    if (ledger?.version !== 1 || (ledger.startedOn !== undefined && !isDay(ledger.startedOn)) || !Array.isArray(ledger.publications) || !Array.isArray(ledger.collected)
      || !ledger.publications.every(isPublication)
      || !ledger.collected.every(window => windowDays.includes(window?.days) && isPublication(window)
        && isDay(window.collectedOn)
        && (window.overlappedBy === undefined || (Array.isArray(window.overlappedBy) && window.overlappedBy.every(id => typeof id === 'string')))
        && isMeasurement(window.after) && (window.type === 'refresh' ? isMeasurement(window.before ?? undefined) : window.before === null))) {
      throw new Error('Unexpected ledger data');
    }
    return {...ledger, startedOn:ledger.startedOn ?? today};
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      if (!required) return emptyLedger(today);
      throw new MeasurementError('OUTCOMES_LEDGER_MISSING', 'There is no outcomes ledger at this location.');
    }
    throw new MeasurementError('OUTCOMES_LEDGER_INVALID', 'The outcomes ledger could not be read.');
  }
}

export function writeLedger(file: string, ledger: Ledger) {
  const temp = `${file}.${randomUUID()}.tmp`;
  try {
    writeFileSync(temp, JSON.stringify(ledger, null, 2) + '\n', {flag:'wx', mode:0o600});
    renameSync(temp, file);
  } catch {
    throw new MeasurementError('OUTCOMES_LEDGER_INVALID', 'The outcomes ledger could not be saved.');
  } finally {
    rmSync(temp, {force:true});
  }
}

const lockMaxAgeMs = 2 * 60 * 60 * 1000;

function lockIsStale(file: string, contents: string) {
  let lock: {pid?: number; startedAt?: string} | null;
  try { lock = JSON.parse(contents); }
  catch { lock = null; }
  const startedAt = Date.parse(lock?.startedAt ?? '');
  const age = Date.now() - (Number.isFinite(startedAt) ? startedAt : statSync(file).mtimeMs);
  if (age > lockMaxAgeMs) return true;
  const pid = lock?.pid;
  if (typeof pid !== 'number' || !Number.isSafeInteger(pid) || pid <= 0) return false;
  try { process.kill(pid, 0); }
  catch (error) { return (error as NodeJS.ErrnoException).code === 'ESRCH'; }
  return false;
}

export async function withLedgerLock<T>(dir: string, run: (save: (ledger: Ledger) => void) => Promise<T>): Promise<T> {
  const file = join(dir, 'ledger.lock');
  const token = randomUUID();
  const pending = join(dir, `ledger.${token}.lock`);
  const contents = JSON.stringify({pid:process.pid, startedAt:new Date().toISOString(), token});
  const busy = () => new MeasurementError('OUTCOMES_BUSY', 'Another process owns the outcomes ledger lock.');
  try {
    mkdirSync(dir, {recursive:true, mode:0o700});
    // Publish a complete lock file in one step, so other processes can always inspect its owner.
    writeFileSync(pending, contents, {flag:'wx', mode:0o600});
    try {
      linkSync(pending, file);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      try {
        const existing = readFileSync(file, 'utf8');
        if (!lockIsStale(file, existing) || readFileSync(file, 'utf8') !== existing) throw busy();
        rmSync(file);
      } catch (recoveryError) {
        if ((recoveryError as NodeJS.ErrnoException).code !== 'ENOENT') throw recoveryError;
      }
      linkSync(pending, file);
    } finally {
      rmSync(pending, {force:true});
    }
  } catch (error) {
    if (error instanceof MeasurementError) throw error;
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') throw busy();
    throw new MeasurementError('OUTCOMES_LEDGER_INVALID', 'The outcomes directory is not writable.');
  }

  const ownsLock = () => {
    try { return readFileSync(file, 'utf8') === contents; }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
      throw error;
    }
  };
  try {
    return await run(ledger => {
      if (!ownsLock()) throw busy();
      writeLedger(join(dir, 'ledger.json'), ledger);
    });
  } finally {
    if (ownsLock()) rmSync(file, {force:true});
  }
}
