import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { gscLagDays, rangeEnding, searchDate, shiftDate, type DateRange } from '../measurement/dates.js';
import { MeasurementError } from '../measurement/errors.js';

export const contentDir = () => process.env.FLYBALL_CONTENT_DIR || join(homedir(), 'Documents/vaults/flyball-content');
export const gscDir = () => process.env.FLYBALL_GSC_DIR || join(homedir(), 'mcp-gsc');
export const normal = (url: string) => new URL(url, 'https://www.flyballhub.com').pathname.replace(/\/$/, '') || '/';

export type SearchRow = {keys:string[]; clicks:number; impressions:number; position:number};
export type GscAuditRows = {start:string; end:string; rows:SearchRow[]; query_page_rows:SearchRow[]};
export type QueryPageRow = { query: string; path: string; impressions: number };
export type QueryCache = { file?: string; rows: QueryPageRow[]; available: boolean };

function newestAudit() {
  const dirs = process.env.FLYBALL_GSC_AUDIT_DIR
    ? [process.env.FLYBALL_GSC_AUDIT_DIR]
    : [join(contentDir(), 'pipeline'), gscDir()];
  return dirs.filter(dir => existsSync(dir)).flatMap(dir => readdirSync(dir, {withFileTypes:true})
    .filter(entry => entry.isFile() && /^audit-\d{4}-\d{2}-\d{2}\.json$/.test(entry.name))
    .map(entry => ({name:entry.name, file:join(dir, entry.name)})))
    .sort((a,b) => b.name.localeCompare(a.name))[0]?.file;
}

export function loadQueryCache(file = newestAudit()): QueryCache {
  if (!file) return {rows:[], available:false};
  let source: string;
  try { source = readFileSync(file, 'utf8'); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return {file, rows:[], available:false};
    throw error;
  }
  const audit = JSON.parse(source);
  const raw = Array.isArray(audit) ? audit : audit.gsc_query_page_rows ?? audit.rows;
  if (raw === undefined) return {file, rows:[], available:false};
  if (!Array.isArray(raw)) throw new Error('Expected a GSC query/page row array');
  if (raw.length && raw.every(row => row?.keys?.length === 1)) return {file, rows:[], available:false};
  return {file, available:true, rows:queryPageRows(raw)};
}

export function queryPageRows(raw: unknown[]) {
  return raw.map(row => {
    const record = row as {keys?:unknown; impressions?:number} | null;
    const keys = Array.isArray(record?.keys) ? record.keys : [];
    const [query, url] = keys;
    const impressions = record?.impressions;
    if (keys.length !== 2 || typeof query !== 'string' || !query.trim() || typeof url !== 'string' ||
        !url.trim() || typeof impressions !== 'number' || !Number.isFinite(impressions) || impressions < 0) {
      throw new Error('Expected GSC rows with keys [query, page] and numeric impressions');
    }
    return {query:query.trim().replace(/\s+/g, ' ').toLowerCase(), path:normal(url), impressions};
  }).filter(row => row.impressions > 0);
}

type SearchRequest = DateRange & {dimensions: ['date'] | ['page'] | ['query'] | ['query', 'page']; paths?: string[]};
export type SearchReader = (requests: SearchRequest[]) => SearchRow[][];

// Use the helper's existing credentials without opening an OAuth flow or writing its token file.
const searchScript = `import json, os, sys
from google.auth.transport.requests import AuthorizedSession
from google.oauth2 import credentials, service_account

sys.path.insert(0, sys.argv[1])
from gsc_server import SKIP_OAUTH, TOKEN_FILE, POSSIBLE_CREDENTIAL_PATHS

scope = ["https://www.googleapis.com/auth/webmasters.readonly"]
def sessions():
    if not SKIP_OAUTH and os.path.isfile(TOKEN_FILE):
        try:
            yield AuthorizedSession(credentials.Credentials.from_authorized_user_file(TOKEN_FILE))
        except (ValueError, OSError):
            pass
    for path in POSSIBLE_CREDENTIAL_PATHS:
        if path and os.path.isfile(path):
            try:
                yield AuthorizedSession(service_account.Credentials.from_service_account_file(path, scopes=scope))
            except (ValueError, OSError):
                continue

endpoint = "https://www.googleapis.com/webmasters/v3/sites/sc-domain%3Aflyballhub.com/searchAnalytics/query"
def read_rows(session, request):
    body = {"startDate": request["start"], "endDate": request["end"],
            "dimensions": request["dimensions"], "dataState": "final", "type": "web", "rowLimit": 25000}
    if request.get("paths"):
        body["dimensionFilterGroups"] = [{"filters": [
            {"dimension": "page", "operator": "includingRegex", "expression": request["pageRegex"]}
        ]}]
    rows = []
    while True:
        response = session.post(endpoint, json={**body, "startRow": len(rows)}, timeout=25)
        response.raise_for_status()
        batch = response.json().get("rows", [])
        rows.extend(batch)
        if len(batch) < body["rowLimit"]:
            return rows

requests = json.load(sys.stdin)
for session in sessions():
    try:
        results = [read_rows(session, request) for request in requests]
        print(json.dumps(results))
        break
    except Exception:
        continue
else:
    sys.exit(1)
`;

const escapeRegex = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function validSearchRows(value: unknown, dimensions: number): value is SearchRow[] {
  return Array.isArray(value) && value.every(row => row && Array.isArray(row.keys)
    && row.keys.length === dimensions && row.keys.every((key: unknown) => typeof key === 'string' && key.trim())
    && [row.clicks, row.impressions, row.position].every(metric => Number.isFinite(metric) && metric >= 0));
}

export function pageFilterPattern(paths: string[]) {
  const alternatives = paths.map(path => path === '/' ? '/' : escapeRegex(path) + '/?').join('|');
  return `^https?://(?:www\\.)?flyballhub\\.com(?:${alternatives})(?:\\?.*)?$`;
}

export const readSearchRows: SearchReader = requests => {
  const queries = requests.map(request => ({
    ...request,
    pageRegex:request.paths?.length ? pageFilterPattern(request.paths) : undefined,
  }));
  try {
    const python = join(gscDir(), 'venv/bin/python');
    const result: unknown = JSON.parse(execFileSync(python, ['-B', '-c', searchScript, gscDir()], {
      input:JSON.stringify(queries), encoding:'utf8', maxBuffer:30_000_000, timeout:120_000, stdio:['pipe', 'pipe', 'pipe'],
    }));
    if (!Array.isArray(result) || result.length !== requests.length) throw new Error('Unexpected response');
    return result.map((rows, index) => {
      if (!validSearchRows(rows, requests[index].dimensions.length)) throw new Error('Unexpected rows');
      return rows;
    });
  } catch {
    throw new MeasurementError('GSC_UNAVAILABLE', 'Search Console could not return the requested rows.');
  }
};

export function gscRows(): GscAuditRows {
  const range = rangeEnding(shiftDate(searchDate(new Date()), -gscLagDays), 90);
  const [rows, query_page_rows] = readSearchRows([{...range, dimensions:['page']}, {...range, dimensions:['query', 'page']}]);
  return {...range, rows, query_page_rows};
}

export async function siteUrls() {
  const response = await fetch('https://www.flyballhub.com/sitemap.xml', {signal:AbortSignal.timeout(20000)});
  if (!response.ok) throw new Error(`Sitemap HTTP ${response.status}`);
  const xml = await response.text();
  const urls = [...xml.matchAll(/<loc>([^<]+)<\/loc>/g)].map(match => match[1]);
  if (!urls.length) throw new Error('Sitemap contains no URLs');
  return urls;
}

export function aggregatePageRows(rows: SearchRow[]) {
  const pages = new Map<string, {clicks:number; impressions:number; position:number}>();
  for (const row of rows) {
    if (row.keys?.length !== 1) throw new Error('Expected page-dimension rows');
    const key = normal(row.keys[0]);
    const previous = pages.get(key);
    const previousImpressions = previous?.impressions ?? 0;
    const impressions = previousImpressions + row.impressions;
    pages.set(key, {
      clicks:(previous?.clicks ?? 0) + row.clicks,
      impressions,
      position:impressions ? ((previous?.position ?? 0) * previousImpressions + row.position * row.impressions) / impressions : 0,
    });
  }
  return pages;
}
