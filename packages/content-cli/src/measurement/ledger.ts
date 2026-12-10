import { randomUUID } from 'node:crypto';
import { closeSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { isDay, type DateRange } from './dates.js';
import { MeasurementError } from './errors.js';

export const windowDays = [7, 28, 90] as const;
export type Publication = {id: string; path: string; date: string; type: 'publish' | 'refresh'};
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
  coverage: 'available' | 'outside_gsc_retention';
};
export type CollectedWindow = Omit<OutcomeWindow, 'after' | 'before'> & {
  collectedOn: string;
  after: Measurement;
  before: Measurement | null;
};
export type Ledger = {version: 1; publications: Publication[]; collected: CollectedWindow[]};

const emptyLedger = (): Ledger => ({version:1, publications:[], collected:[]});
export const windowKey = (window: {id: string; days: number}) => JSON.stringify([window.id, window.days]);

function isPublication(value: Publication | undefined): value is Publication {
  return !!value && typeof value.id === 'string' && typeof value.path === 'string'
    && value.path.startsWith('/') && isDay(value.date) && (value.type === 'publish' || value.type === 'refresh');
}

function isMeasurement(value: Measurement | undefined): value is Measurement {
  if (!value || !isDay(value.start) || !isDay(value.end) || value.start > value.end) return false;
  if (value.coverage === 'outside_gsc_retention') return value.gsc === null && value.ga4 === null;
  return value.coverage === 'available' && !!value.gsc
    && [value.gsc.clicks, value.gsc.impressions].every(Number.isFinite)
    && [value.gsc.position, value.gsc.ctr].every(metric => metric === null || Number.isFinite(metric))
    && (value.ga4 === null || (!!value.ga4 && [value.ga4.app_cta_click, value.ga4.affiliate_click].every(Number.isFinite)));
}

export function readLedger(file: string, required = false): Ledger {
  try {
    const ledger: Ledger = JSON.parse(readFileSync(file, 'utf8'));
    if (ledger?.version !== 1 || !Array.isArray(ledger.publications) || !Array.isArray(ledger.collected)
      || !ledger.publications.every(isPublication)
      || !ledger.collected.every(window => windowDays.includes(window?.days) && isPublication(window)
        && isDay(window.collectedOn) && isMeasurement(window.after) && (window.type === 'refresh' ? isMeasurement(window.before ?? undefined) : window.before === null))) {
      throw new Error('Unexpected ledger data');
    }
    return ledger;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      if (!required) return emptyLedger();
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

export async function withLedgerLock<T>(dir: string, run: () => Promise<T>): Promise<T> {
  const file = join(dir, 'ledger.lock');
  try {
    mkdirSync(dir, {recursive:true, mode:0o700});
    closeSync(openSync(file, 'wx', 0o600));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') {
      throw new MeasurementError('OUTCOMES_BUSY', 'Another outcomes collection owns the ledger lock.');
    }
    throw new MeasurementError('OUTCOMES_LEDGER_INVALID', 'The outcomes directory is not writable.');
  }
  try {
    return await run();
  } finally {
    rmSync(file, {force:true});
  }
}
