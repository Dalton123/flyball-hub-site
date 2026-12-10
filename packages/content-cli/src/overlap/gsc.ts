import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

export const contentDir = () => process.env.FLYBALL_CONTENT_DIR || join(homedir(), 'Documents/vaults/flyball-content');
export const gscDir = () => process.env.FLYBALL_GSC_DIR || join(homedir(), 'mcp-gsc');
export const normal = (url: string) => new URL(url, 'https://www.flyballhub.com').pathname.replace(/\/$/, '') || '/';

type SearchRow = {keys:string[]; clicks:number; impressions:number; position:number};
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
  const rows = raw.map(row => {
    const [query, url] = Array.isArray(row?.keys) ? row.keys : [];
    if (row?.keys?.length !== 2 || typeof query !== 'string' || !query.trim() || typeof url !== 'string' ||
        !url.trim() || !Number.isFinite(row.impressions) || row.impressions < 0) {
      throw new Error('Expected GSC rows with keys [query, page] and numeric impressions');
    }
    return {query:query.trim().replace(/\s+/g, ' ').toLowerCase(), path:normal(url), impressions:row.impressions};
  });
  return {file, available:true, rows:rows.filter(row => row.impressions > 0)};
}

// Use the same window for page totals and query/page evidence. The API can return fewer than all rows.
export function gscRows(): GscAuditRows {
  const script = `import sys,json,datetime
sys.path.insert(0,${JSON.stringify(gscDir())})
from gsc_server import get_gsc_service
end=datetime.date.today()-datetime.timedelta(days=3)
start=end-datetime.timedelta(days=89)
s=get_gsc_service()
def fetch(dimensions):
    rows=[]
    while True:
        batch=s.searchanalytics().query(siteUrl="sc-domain:flyballhub.com",body={"startDate":str(start),"endDate":str(end),"dimensions":dimensions,"rowLimit":25000,"startRow":len(rows)}).execute().get("rows",[])
        rows.extend(batch)
        if len(batch)<25000: return rows
print(json.dumps({"start":str(start),"end":str(end),"rows":fetch(["page"]),"query_page_rows":fetch(["query","page"])}))`;
  const report: GscAuditRows = JSON.parse(execFileSync(join(gscDir(), 'venv/bin/python'), ['-c', script], {encoding:'utf8', maxBuffer:30_000_000}));
  if (!Array.isArray(report.query_page_rows)) throw new Error('Audit did not retrieve GSC query/page rows');
  return report;
}

export async function siteUrls() {
  const response = await fetch('https://www.flyballhub.com/sitemap.xml', {signal:AbortSignal.timeout(20000)});
  if (!response.ok) throw new Error(`Sitemap HTTP ${response.status}`);
  const xml = await response.text();
  const urls = [...xml.matchAll(/<loc>([^<]+)<\/loc>/g)].map(match => match[1]);
  if (!urls.length) throw new Error('Sitemap contains no URLs');
  return urls;
}
