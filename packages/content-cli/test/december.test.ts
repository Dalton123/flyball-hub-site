import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readDraft, toBlocks, validate } from '../src/content.js';
import { refresh, refreshCandidate } from '../src/refresh.js';
import { EvidenceError, linksVerify } from '../src/operations.js';
import type { Sanity } from '../src/sanity.js';

const fixture = (name: string) => fileURLToPath(new URL(`./fixtures/december/${name}.md`, import.meta.url));
const mockSanity = (slugs: string[] = []): Sanity => ({
  query: async <T>() => slugs as T,
  mutate: async () => { throw Error('unexpected write'); },
});
const mock = mockSanity(['/blog/sample-checklist']);
const refreshes = ['christmas-safety-dogs-refresh-2026', 'fireworks-anxiety-dogs-refresh-2026', 'find-a-team-refresh', 'best-dog-gps-trackers-uk'];

for (const name of refreshes) test(`validates change spec ${name}`, async () => {
  const {data, content} = readDraft(fixture(name));
  const result = await validate(data, content, mock);
  assert.deepEqual(result.issues.filter(i => i.severity === 'ERROR'), []);
});

test('checks internal links in a selected body', async () => {
  const {data, content} = readDraft(fixture(refreshes[0]));
  const result = await validate(data, content, mockSanity());
  assert.equal(result.valid, false);
  assert.deepEqual(result.issues.map(issue => issue.rule), ['LINK_BROKEN_INTERNAL']);
});

test('requires a closing disclosure in the GPS-style refresh', async () => {
  const {data, content} = readDraft(fixture(refreshes[3]));
  const body = content.replace(/\n\*We may earn a commission.*\*\n/, '');
  const result = await validate(data, body, mock);
  assert.equal(result.valid, false);
  assert.ok(result.issues.some(issue => issue.rule === 'AFFILIATE_DISCLOSURE_END'));
});

test('requires a disclosure when the selected body is marked as affiliate content', async () => {
  const {data} = readDraft(fixture(refreshes[3]));
  const result = await validate({...data, contains_affiliates: true}, 'This body has no links.', mock);
  assert.equal(result.valid, false);
  assert.ok(result.issues.some(issue => issue.rule === 'AFFILIATE_DISCLOSURE'));
});

test('lints selected SEO fields and ignores an unselected body', async () => {
  const {data, content} = readDraft(fixture(refreshes[2]));
  const result = await validate({
    ...data, contains_affiliates: true,
    seoTitle: 'Flyball Hub ' + 'X'.repeat(188), seoDescription: 'Too short',
  }, content + '\n' + 'fireworks '.repeat(10), mock);
  assert.equal(result.valid, true);
  assert.deepEqual(result.issues.map(issue => issue.rule), ['SEO_TITLE_LENGTH', 'SEO_TITLE_BRAND', 'META_DESCRIPTION_LENGTH']);
  assert.match(result.issues[0].message, /200 characters/);
});

test('warns about keyword density in the fireworks refresh', async () => {
  const {data, content} = readDraft(fixture(refreshes[1]));
  const result = await validate({...data, seoTitle: 'X'.repeat(200)}, content, mock);
  assert.equal(result.valid, true);
  assert.deepEqual(result.issues.map(issue => issue.rule), ['KEYWORD_DENSITY']);
  assert.match(result.issues[0].message, /fireworks/);
});

for (const name of refreshes.slice(0, 2)) test(`dry runs ${name} with editorial metadata and no writes`, async () => {
  const file = fixture(name);
  const {data, content} = readDraft(file);
  const live = {_id:data.sanity_id, _rev:'rev', _type:'blog', slug:{current:`/blog/${data.slug}`}, title:'Old', description:'Old', richText:toBlocks(content)};
  const api: Sanity = {...mock, query: async <T>(_q: string, _p?: Record<string, unknown>, drafts?: boolean) => (drafts ? null : [live]) as T};
  const result = await refresh(file, true, api);
  assert.equal(result.dryRun, true);
  assert.ok('fields' in result && result.fields.length);
  assert.throws(() => refreshCandidate(live, {...data, unexpected:'x'}, content), /Unselected frontmatter/);
  assert.throws(() => refreshCandidate(live, {...data, slug:'other-post'}, content), /Published slug does not match slug/);
});

test('gift guide only lacks a hero image', async () => {
  const {data, content} = readDraft(fixture('christmas-gifts-active-dogs'));
  const result = await validate(data, content, mock);
  assert.deepEqual(result.issues.filter(i => i.severity === 'ERROR').map(i => i.rule), ['IMAGE']);
});

const product = 'https://www.amazon.co.uk/dp/EXAMPLE?tag=flyballhub-21';
const stock = {url:product, in_stock:true, opened_in_browser:true, checked_at:'2026-07-09T23:30:00Z'};
const website = 'https://example.org/listing';
const evidenceCases = [
  {name:'accepts a check on the London boundary of the window', entries:[stock], cleared:['stock','browser'], valid:true},
  {name:'accepts an offset timestamp on the London boundary', entries:[{...stock, checked_at:'2026-07-10T00:30:00+01:00'}], cleared:['stock','browser'], valid:true},
  {name:'clears only stock without a browser check', entries:[{...stock, opened_in_browser:undefined}], cleared:['stock'], valid:false},
  {name:'clears only browser status for an out-of-stock listing', entries:[{...stock, in_stock:false}], cleared:['browser'], valid:false},
  {name:'rejects conflicting in-stock records even when the latest says true', entries:[{...stock, in_stock:false}, {...stock, checked_at:'2026-07-12T10:00:00Z'}], cleared:['browser'], valid:false},
  {name:'rejects a newer out-of-stock record', entries:[{...stock, in_stock:false, checked_at:'2026-07-12T10:00:00Z'}, stock], cleared:['browser'], valid:false},
  {name:'rejects contradictory checks with the same timestamp', entries:[stock, {...stock, in_stock:false, opened_in_browser:false}], cleared:[], valid:false},
  {name:'rejects contradictory browser checks', entries:[stock, {...stock, opened_in_browser:false, checked_at:'2026-07-12T10:00:00Z'}], cleared:['stock'], valid:false},
  {name:'requires the newest record to confirm stock and browser status', entries:[stock, {url:product, checked_at:'2026-07-12T10:00:00Z'}], cleared:[], valid:false},
  {name:'sorts by the instant when checks have different offsets on the same London date', entries:[{url:product, checked_at:'2026-07-10T00:15:00+01:00'}, stock], cleared:['stock','browser'], valid:true},
  {name:'ignores a stale conflict', entries:[stock, {...stock, in_stock:false, checked_at:'2026-07-09T22:59:59Z'}], cleared:['stock','browser'], valid:true},
  {name:'ignores a check dated after the slot in London', entries:[{...stock, checked_at:'2026-07-17T23:00:00Z'}], cleared:[], valid:false},
  {name:'ignores a malformed timestamp', entries:[{...stock, checked_at:'2026-07-10Tgarbage'}], cleared:[], valid:false},
  {name:'ignores a date without a timestamp', entries:[{...stock, checked_at:'2026-07-10'}], cleared:[], valid:false},
  {name:'keeps a different Amazon tag significant', entries:[{...stock, url:product.replace('flyballhub-21','example-21')}], cleared:[], valid:false},
  {name:'keeps a missing Amazon tag significant', entries:[{...stock, url:product.split('?')[0]}], cleared:[], valid:false},
  {name:'ignores one trailing slash before query parameters', entries:[{...stock, url:product.replace('?','/?')}], cleared:['stock','browser'], valid:true},
  {name:'clears a non-affiliate 403 using only browser evidence', entries:[{...stock, url:website, in_stock:undefined}], cleared:['browser'], valid:true, url:website, status:403},
  {name:'leaves a non-affiliate 403 blocked without browser evidence', entries:[{...stock, url:website, opened_in_browser:undefined}], cleared:[], valid:false, url:website, status:403},
];

for (const scenario of evidenceCases) test(`link evidence ${scenario.name}`, async t => {
  t.mock.timers.enable({apis:['Date'], now:new Date('2026-07-16T23:30:00Z')});
  const dir = mkdtempSync(join(tmpdir(), 'evidence-'));
  t.after(() => rmSync(dir, {recursive:true, force:true}));
  const file = join(dir, 'draft.md');
  const evidence = join(dir, 'evidence.json');
  writeFileSync(file, `[listing](${scenario.url ?? product})`);
  writeFileSync(evidence, JSON.stringify(scenario.entries));
  const request: typeof fetch = async () => new Response('', {status:scenario.status ?? 503});
  const result = await linksVerify(file, undefined, {evidence, on:'2026-07-17', request});
  assert.equal(result.valid, scenario.valid);
  assert.deepEqual(result.results[0].evidenceCleared, scenario.cleared);
});

test('rejects an evaluation date before today in London and permits future preflights', async t => {
  t.mock.timers.enable({apis:['Date'], now:new Date('2026-07-16T23:30:00Z')});
  const file = fixture(refreshes[2]);
  await assert.rejects(linksVerify(file, undefined, {on:'2026-07-16'}), EvidenceError);
  assert.equal((await linksVerify(file, undefined, {on:'2026-07-18'})).valid, true);
});

test('CLI names the command after flags and distinguishes evidence errors from draft errors', () => {
  const bin = fileURLToPath(new URL('../bin/flyball.js', import.meta.url));
  const run = (...args: string[]) => {
    const result = spawnSync(process.execPath, [bin, '--json', 'links', 'verify', ...args], {encoding:'utf8'});
    assert.equal(result.status, 1, result.stderr);
    const response = JSON.parse(result.stdout);
    assert.equal(response.command, 'links verify');
    return response.error.code;
  };
  const missing = fixture('absent');
  assert.equal(run(missing, '--evidence', missing), 'EVIDENCE_INVALID');
  assert.equal(run(missing), 'COMMAND_FAILED');
});

test('caps the evidence window so old stock checks cannot be stretched to fit', async t => {
  t.mock.timers.enable({apis:['Date'], now:new Date('2026-07-16T23:30:00Z')});
  const file = fixture(refreshes[2]);
  await assert.rejects(linksVerify(file, undefined, {on:'2026-07-18', days:15}), EvidenceError);
  assert.equal((await linksVerify(file, undefined, {on:'2026-07-18', days:14})).valid, true);
});
