import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { gscDir, normal } from '../overlap/gsc.js';
import type { DateRange } from './dates.js';
import type { EventCounts } from './ledger.js';

export type Ga4Reader = (ranges: DateRange[]) => Map<string, EventCounts>[];
export const zeroEvents: EventCounts = {app_cta_click:0, affiliate_click:0};

const eventsScript = `import json, sys
from google.auth import load_credentials_from_file
from google.auth.transport.requests import AuthorizedSession

config = json.load(sys.stdin)
creds, _ = load_credentials_from_file(config["credentials"], scopes=["https://www.googleapis.com/auth/analytics.readonly"])
session = AuthorizedSession(creds)
endpoint = "https://analyticsdata.googleapis.com/v1beta/properties/" + config["property"] + ":runReport"
def read_events(period):
    body = {
        "dateRanges": [{"startDate": period["start"], "endDate": period["end"]}],
        "dimensions": [{"name": "landingPage"}, {"name": "eventName"}],
        "metrics": [{"name": "eventCount"}],
        "dimensionFilter": {"filter": {"fieldName": "eventName", "inListFilter": {
            "values": ["app_cta_click", "affiliate_click"], "caseSensitive": True
        }}},
        "limit": 10000,
    }
    events = []
    offset = 0
    while True:
        response = session.post(endpoint, json={**body, "offset": offset}, timeout=25)
        response.raise_for_status()
        report = response.json()
        metadata = report.get("metadata", {})
        if metadata.get("subjectToThresholding") or metadata.get("samplingMetadatas") or metadata.get("dataLossFromOtherRow"):
            raise ValueError("Incomplete GA4 report")
        rows = report.get("rows", [])
        events.extend([[row["dimensionValues"][0]["value"], row["dimensionValues"][1]["value"],
                        int(row["metricValues"][0]["value"])] for row in rows])
        offset += len(rows)
        if not rows or offset >= report.get("rowCount", 0):
            return events
print(json.dumps([read_events(period) for period in config["ranges"]]))
`;

export function configuredGa4(): Ga4Reader | null {
  const property = process.env.FLYBALL_GA4_PROPERTY_ID;
  const credentials = process.env.FLYBALL_GA4_CREDENTIALS || process.env.GOOGLE_APPLICATION_CREDENTIALS
    || join(process.env.CLOUDSDK_CONFIG || join(homedir(), '.config', 'gcloud'), 'application_default_credentials.json');
  if (!property || !/^\d+$/.test(property) || !existsSync(credentials)) return null;

  return ranges => {
    const output: unknown = JSON.parse(execFileSync(join(gscDir(), 'venv/bin/python'), ['-B', '-c', eventsScript], {
      input:JSON.stringify({property, credentials, ranges}), encoding:'utf8',
      maxBuffer:3_000_000, timeout:90_000, stdio:['pipe', 'pipe', 'pipe'],
    }));
    if (!Array.isArray(output) || output.length !== ranges.length) throw new Error('Unexpected GA4 response');
    return output.map(rows => {
      if (!Array.isArray(rows)) throw new Error('Unexpected GA4 rows');
      const events = new Map<string, EventCounts>();
      for (const row of rows) {
        if (!Array.isArray(row)) throw new Error('Unexpected GA4 event');
        const [landingPage, event, count]: unknown[] = row;
        if (typeof landingPage !== 'string' || typeof count !== 'number' || !Number.isSafeInteger(count) || count < 0
          || (event !== 'app_cta_click' && event !== 'affiliate_click')) throw new Error('Unexpected GA4 event');
        if (!landingPage.startsWith('/')) continue;
        const path = normal(landingPage);
        const entry = events.get(path) ?? {...zeroEvents};
        entry[event] += count;
        events.set(path, entry);
      }
      return events;
    });
  };
}
