import { createHash, randomUUID } from 'node:crypto';
import { linkSync, mkdirSync, readFileSync, readdirSync, renameSync, rmdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { hostname } from 'node:os';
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

// Returns the exact text written, so a caller can tell its own write from a later one.
export function writeLedger(file: string, ledger: Ledger) {
  const temp = `${file}.${randomUUID()}.tmp`;
  const text = JSON.stringify(ledger, null, 2) + '\n';
  try {
    writeFileSync(temp, text, {flag:'wx', mode:0o600});
    renameSync(temp, file);
    return text;
  } catch {
    throw new MeasurementError('OUTCOMES_LEDGER_INVALID', 'The outcomes ledger could not be saved.');
  } finally {
    rmSync(temp, {force:true});
  }
}

const lockMaxAgeMs = 2 * 60 * 60 * 1000;
const busy = () => new MeasurementError('OUTCOMES_BUSY', 'Another process owns the outcomes ledger lock.');

function parseLock(contents: string): {pid?: number; hostname?: string; startedAt?: string; token?: string} | null {
  try { return JSON.parse(contents); }
  catch { return null; }
}

function lockContents(token: string) {
  return JSON.stringify({pid:process.pid, hostname:hostname(), startedAt:new Date().toISOString(), token});
}

function readLock(file: string) {
  try { return readFileSync(file, 'utf8'); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
}

function lockIsStale(file: string, contents: string) {
  const lock = parseLock(contents);
  const startedAt = Date.parse(lock?.startedAt ?? '');
  const timestamp = Number.isFinite(startedAt) ? startedAt : statSync(file, {throwIfNoEntry:false})?.mtimeMs;
  if (timestamp !== undefined && Date.now() - timestamp > lockMaxAgeMs) return true;
  if (lock?.hostname !== hostname()) return false;
  const pid = lock?.pid;
  if (typeof pid !== 'number' || !Number.isSafeInteger(pid) || pid <= 0) return false;
  try { process.kill(pid, 0); }
  catch (error) { return (error as NodeJS.ErrnoException).code === 'ESRCH'; }
  return false;
}

function tryRenameDirectory(from: string, to: string) {
  try {
    renameSync(from, to);
    return true;
  } catch (error) {
    if (['EEXIST', 'ENOTEMPTY'].includes((error as NodeJS.ErrnoException).code ?? '')) return false;
    throw error;
  }
}

function updateLock(dir: string, previous: string, update: () => void) {
  // Serialize mutations of this owner. A later owner uses a different guard.
  const previousToken = parseLock(previous)?.token;
  const generation = createHash('sha256').update(typeof previousToken === 'string' ? previousToken : previous).digest('hex');
  const guard = join(dir, `ledger.${generation}.update`);
  const token = randomUUID();
  const pending = join(dir, `ledger.${token}.update`);
  const owner = join(guard, token);
  mkdirSync(pending, {mode:0o700});
  try {
    writeFileSync(join(pending, token), lockContents(token), {flag:'wx', mode:0o600});
    // A directory with a live owner's file cannot be replaced by rename.
    if (!tryRenameDirectory(pending, guard)) {
      try {
        for (const entry of readdirSync(guard)) {
          const file = join(guard, entry);
          const contents = readLock(file);
          if (contents === null) continue;
          if (!lockIsStale(file, contents)) return false;
          // The token is part of the path, so this can only remove the observed owner.
          rmSync(file, {force:true});
        }
      } catch (recoveryError) {
        if ((recoveryError as NodeJS.ErrnoException).code !== 'ENOENT') throw recoveryError;
      }
      if (!tryRenameDirectory(pending, guard)) return false;
    }
    try {
      update();
      return true;
    } finally {
      rmSync(owner, {force:true});
      try { rmdirSync(guard); }
      catch (error) {
        if (!['ENOENT', 'ENOTEMPTY', 'EEXIST'].includes((error as NodeJS.ErrnoException).code ?? '')) throw error;
      }
    }
  } finally {
    rmSync(pending, {recursive:true, force:true});
  }
}

export async function withLedgerLock<T>(dir: string, run: (save: (ledger: Ledger) => void) => Promise<T>): Promise<T> {
  const file = join(dir, 'ledger.lock');
  const token = randomUUID();
  const pending = join(dir, `ledger.${token}.lock`);
  const contents = lockContents(token);
  try {
    mkdirSync(dir, {recursive:true, mode:0o700});
    // Publish a complete lock file in one step, so other processes can always inspect its owner.
    writeFileSync(pending, contents, {flag:'wx', mode:0o600});
    try {
      linkSync(pending, file);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      const existing = readLock(file);
      if (existing === null) {
        linkSync(pending, file);
      } else if (!lockIsStale(file, existing) || !updateLock(dir, existing, () => {
        if (readLock(file) !== existing) throw busy();
        renameSync(pending, file);
      })) {
        throw busy();
      }
    } finally {
      rmSync(pending, {force:true});
    }
  } catch (error) {
    if (error instanceof MeasurementError) throw error;
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') throw busy();
    throw new MeasurementError('OUTCOMES_LEDGER_INVALID', 'The outcomes directory is not writable.');
  }

  const ownsLock = () => {
    const current = readLock(file);
    return current !== null && parseLock(current)?.token === token;
  };
  if (!ownsLock()) throw busy();
  // The lock only excludes processes on this machine. If the folder is synced, a write
  // from another machine can arrive while we hold it: refuse to overwrite one.
  const ledgerFile = join(dir, 'ledger.json');
  const sha = (data: string | Buffer) => createHash('sha256').update(data).digest('hex');
  const ledgerHash = () => {
    try { return sha(readFileSync(ledgerFile)); }
    catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return 'absent'; throw error; }
  };
  try {
    let knownHash = ledgerHash();
    return await run(ledger => {
      if (!updateLock(dir, contents, () => {
        if (!ownsLock()) throw busy();
        if (ledgerHash() !== knownHash) {
          throw new MeasurementError('OUTCOMES_BUSY', 'The outcomes ledger changed on disk while this run held the lock, probably from another machine.');
        }
        // Hash what this run wrote, not what is on disk afterwards: a synced file landing
        // just after the rename must not become the expected state.
        knownHash = sha(writeLedger(ledgerFile, ledger));
      })) throw busy();
    });
  } finally {
    if (ownsLock()) updateLock(dir, contents, () => {
      if (ownsLock()) rmSync(file, {force:true});
    });
  }
}
