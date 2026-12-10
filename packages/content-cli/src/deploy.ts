import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import type { Doc } from './sanity.js';

export type Gh = (args: string[], input?: string) => string;
export const gh: Gh = (args, input) => execFileSync('gh', args, { encoding: 'utf8', input, stdio: ['pipe', 'pipe', 'pipe'] });
const repo = 'Dalton123/flyball-hub-site';
export function dispatchPublish(runGh: Gh = gh): string {
  const id = randomUUID();
  runGh(['api', `repos/${repo}/dispatches`, '--method', 'POST', '--input', '-'], JSON.stringify({event_type:'sanity-publish',client_payload:{publish_id:id}}));
  return id;
}
export async function deployStatus(wait: boolean, timeout: number, publishId?: string, runGh: Gh = gh) {
  const deadline = Date.now() + timeout * 1000;
  do {
    let rows: Doc[];
    try { rows = JSON.parse(runGh(['run','list','--repo',repo,'--workflow','deploy-static.yml','--limit','100','--json','databaseId,displayTitle,status,conclusion,createdAt,url,headSha'])); }
    catch { throw new Error('Cannot query deploy-static.yml; check workflow and gh authentication'); }
    const run = rows.find(r => !publishId || r.displayTitle === `deploy ${publishId}`);
    if (run && (!wait || run.status === 'completed')) {
      if (wait && run.conclusion !== 'success') throw new Error(`Deployment ${run.conclusion}: ${run.url}`);
      return {run};
    }
    if (!wait) throw new Error('No matching deployment runs found');
    if (Date.now() >= deadline) break;
    await delay(Math.min(5000, deadline - Date.now()));
  } while (Date.now() < deadline);
  throw new Error(`Matching deployment did not complete within ${timeout}s`);
}
