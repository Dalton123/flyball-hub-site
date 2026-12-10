import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, {type TestContext} from 'node:test';
import { outcomes, outcomesReport } from '../src/measurement/outcomes.js';
import { demand } from '../src/measurement/demand.js';
import { overlap } from '../src/overlap/command.js';
import { fileURLToPath } from 'node:url';

const bin = fileURLToPath(new URL('../bin/flyball.js', import.meta.url));

test('demand reports missing Search Console as an actionable error', t => {
  const dir = mkdtempSync(join(tmpdir(), 'flyball-measurement-'));
  t.after(() => rmSync(dir, {recursive:true, force:true}));
  const offline = "globalThis.fetch = async () => { throw new Error('Unexpected network call'); };";
  const result = spawnSync(process.execPath, ['--import', `data:text/javascript,${offline}`, bin, 'demand', '--json'], {
    env:{...process.env, FLYBALL_GSC_DIR:dir},
    encoding:'utf8',
  });
  assert.equal(result.status, 1, result.stderr);
  const output = JSON.parse(result.stdout);
  assert.equal(output.ok, false);
  assert.equal(output.code, 'GSC_UNAVAILABLE');
  assert.match(output.next[0], /Search Console/);
});


function workspace(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'flyball-measurement-'));
  t.after(() => rmSync(dir, {recursive:true, force:true}));
  writeFileSync(join(dir, 'plan.json'), JSON.stringify({slots:[]}));
  return dir;
}

function publishedDocs(...docs: object[]) {
  return {async query<T>(_groq: string, _params?: unknown, drafts?: boolean) {
    assert.ok(!drafts, 'measurement must query published documents');
    return docs as T;
  }};
}

const guide = {
  _id:'example-guide', _type:'blog', slug:'example-guide', title:'Example guide',
  publishedAt:'2026-11-01T14:00:00Z',
};

test('publication windows stay pending until they close and the Search Console lag passes', async t => {
  const dir = workspace(t);
  const deps = {api:publishedDocs(guide), readGsc:() => assert.fail('The window is not due'), ga4:null};
  for (const now of ['2026-11-06', '2026-11-10']) {
    const result = await outcomes({action:'collect', dir, plan:join(dir, 'plan.json')}, {...deps, now:new Date(now + 'T14:00:00Z')});
    assert.deepEqual(result.data.collected, []);
  }
  const due = await outcomes({action:'due', dir, plan:join(dir, 'plan.json')}, {...deps, now:new Date('2026-11-11T14:00:00Z')});
  assert.deepEqual(due.data.due.map(window => window.days), [7]);
  assert.deepEqual(due.data.due[0].after, {start:'2026-11-02', end:'2026-11-08'});
});

test('a collected window survives a later run without another provider read', async t => {
  const dir = workspace(t);
  const now = new Date('2026-11-11T14:00:00Z');
  let calls = 0;
  const deps = {
    api:publishedDocs(guide), ga4:null, now,
    readGsc:() => {
      calls++;
      return [[{keys:['https://www.flyballhub.com/blog/example-guide/'], clicks:3, impressions:30, position:4}]];
    },
  };
  const first = await outcomes({action:'collect', dir, plan:join(dir, 'plan.json')}, deps);
  assert.equal(first.data.collected.length, 1);
  assert.equal(first.data.collected[0].after.gsc?.ctr, .1);
  assert.equal(first.data.collected[0].after.ga4, null);
  assert.equal(first.notices[0].code, 'GA4_UNAVAILABLE');
  assert.match(first.notices[0].next, /analytics.readonly/);
  const second = await outcomes({action:'collect', dir, plan:join(dir, 'plan.json')}, deps);
  assert.deepEqual(second.data.collected, []);
  assert.equal(calls, 1);
});


test('a published refresh compares equal-length pre and post periods and attributes GA4 events to the landing page', async t => {
  const dir = workspace(t);
  const plan = join(dir, 'plan.json');
  writeFileSync(plan, JSON.stringify({weeks:[{slots:[
    {status:'published', target_slug:'example-guide', date:'2026-11-01'},
    {status:'approved', target_slug:'example-guide', date:'2026-12-01'},
  ]}]}));
  const result = await outcomes({action:'collect', dir, plan}, {
    api:publishedDocs({...guide, publishedAt:undefined, _updatedAt:'2026-11-01T14:00:00Z'}),
    now:new Date('2026-11-11T14:00:00Z'),
    readGsc:requests => requests.map(request => {
      assert.deepEqual(request.paths, ['/blog/example-guide']);
      assert.deepEqual(request.dimensions, ['page']);
      const baseline = request.end === '2026-10-31';
      assert.deepEqual({start:request.start, end:request.end}, baseline
        ? {start:'2026-10-25', end:'2026-10-31'}
        : {start:'2026-11-02', end:'2026-11-08'});
      return [{keys:['https://flyballhub.com/blog/example-guide'], clicks:baseline ? 9 : 4, impressions:40, position:8}];
    }),
    ga4:ranges => ranges.map(range => new Map([['/blog/example-guide',
      {app_cta_click:range.end === '2026-10-31' ? 1 : 2, affiliate_click:3}]])),
  });
  assert.deepEqual(result.notices, []);
  const report = outcomesReport({dir, since:'2026-11-11'});
  assert.equal(report.losers.length, 1);
  assert.equal(report.losers[0].clickDelta, -5);
  assert.equal(report.losers[0].before?.gsc?.clicks, 9);
  assert.deepEqual(report.losers[0].after.ga4, {app_cta_click:2, affiliate_click:3});
  assert.deepEqual(report.losers[0].before?.ga4, {app_cta_click:1, affiliate_click:3});
  assert.match(report.markdown, /\| 4 \| 9 \| -5 \|/);
});

test('demand ranks a position-12 opportunity above a position-40 decline and marks the planned refresh', async t => {
  const dir = workspace(t);
  const plan = join(dir, 'plan.json');
  writeFileSync(plan, JSON.stringify({weeks:[{slots:[
    {status:'approved', target_slug:'example-guide', date:'2026-12-01'},
    {status:'dropped', target_slug:'distant-guide', date:'2026-12-02'},
  ]}]}));
  const row = (path: string, clicks: number, impressions: number, position: number) =>
    ({keys:['https://flyballhub.com' + path], clicks, impressions, position});
  const result = await demand({plan}, {
    now:new Date('2026-11-11T14:00:00Z'),
    api:publishedDocs(guide),
    readSite:async () => ['/blog/example-guide', '/blog/distant-guide'],
    readGsc:requests => {
      assert.deepEqual(requests.slice(0, 2), [
        {start:'2026-10-12', end:'2026-11-08', dimensions:['page']},
        {start:'2026-09-14', end:'2026-10-11', dimensions:['page']},
      ]);
      return [
        [row('/blog/example-guide', 10, 2500, 12), row('/blog/distant-guide', 1, 15000, 40)],
        [row('/blog/distant-guide', 20, 15600, 39)],
        [],
        [{keys:['unanswered query'], clicks:0, impressions:20, position:31}],
      ];
    },
  });
  assert.deepEqual(result.refreshCandidates.map(page => page.path), ['/blog/example-guide', '/blog/distant-guide']);
  assert.deepEqual(result.nearPageOne.map(page => page.path), ['/blog/example-guide']);
  assert.deepEqual(result.decaying.map(page => page.path), ['/blog/distant-guide']);
  assert.equal(result.refreshCandidates[0].alreadyPlanned, true);
  assert.equal(result.refreshCandidates[1].alreadyPlanned, false);
  assert.equal(result.unknownDemand[0].query, 'unanswered query');
});

test('demand uses the site overlap results, including canonical paths and sitemap eligibility', async t => {
  const dir = workspace(t);
  const gsc = join(dir, 'audit.json');
  const rows = [
    {keys:['Example guide', 'https://flyballhub.com/blog/example-guide/'], clicks:1, impressions:70, position:3},
    {keys:['example guide', 'https://www.flyballhub.com/blog/other-guide'], clicks:0, impressions:40, position:8},
    {keys:['example guide', 'https://www.flyballhub.com/blog/old-guide'], clicks:0, impressions:90, position:8},
  ];
  writeFileSync(gsc, JSON.stringify({gsc_query_page_rows:rows}));
  const shared = {
    api:publishedDocs(guide, {...guide, _id:'other', slug:'other-guide', title:'Other guide'}),
    readSite:async () => ['/blog/example-guide', '/blog/other-guide'],
  };
  const result = await demand({}, {...shared, readGsc:() => [[], [], rows, [
    {keys:['example guide'], clicks:1, impressions:200, position:6},
  ]]});
  const site = await overlap({site:true, gsc}, shared);
  assert.ok(site.data.pairs);
  assert.equal(site.data.pairs.length, 1);
  assert.deepEqual(site.data.pairs[0].paths, ['/blog/example-guide', '/blog/other-guide']);
  assert.equal(site.data.pairs[0].sharedImpressions, 40);
  assert.deepEqual(result.competingPages, site.data.pairs);
  assert.deepEqual(result.unknownDemand, []);
});

test('outcomes CLI returns GSC_UNAVAILABLE without writing an empty ledger', t => {
  const dir = workspace(t);
  const docs = [{...guide, publishedAt:new Date(Date.now() - 12 * 86_400_000).toISOString()}];
  const mock = `globalThis.fetch = async url => {
    if (!String(url).includes('.api.sanity.io/')) throw new Error('Unexpected network call');
    return Response.json({result:${JSON.stringify(docs)}});
  };`;
  const result = spawnSync(process.execPath, ['--import', `data:text/javascript,${encodeURIComponent(mock)}`, bin,
    'outcomes', 'collect', '--dir', dir, '--plan', join(dir, 'plan.json'), '--json'], {
    env:{...process.env, FLYBALL_GSC_DIR:dir, SANITY_API_READ_TOKEN:'fixture'},
    encoding:'utf8',
  });
  assert.equal(result.status, 1, result.stderr);
  const output = JSON.parse(result.stdout);
  assert.equal(output.ok, false);
  assert.equal(output.code, 'GSC_UNAVAILABLE');
  assert.match(output.next[0], /Search Console/);
  assert.equal(existsSync(join(dir, 'ledger.json')), false);
});

test('help lists the measurement commands, output fields and actionable codes', () => {
  const result = spawnSync(process.execPath, [bin, 'help', '--json'], {encoding:'utf8'});
  assert.equal(result.status, 0, result.stderr);
  const {commands} = JSON.parse(result.stdout).data;
  const collect = commands.find((entry: {command:string}) => entry.command === 'outcomes collect');
  const feed = commands.find((entry: {command:string}) => entry.command === 'demand');
  assert.ok(collect.warningCodes.includes('GA4_UNAVAILABLE'));
  assert.ok(collect.errorCodes.includes('GSC_UNAVAILABLE'));
  assert.match(collect.fixes.GA4_UNAVAILABLE, /FLYBALL_GA4_PROPERTY_ID/);
  assert.match(feed.outputSchema.data, /refreshCandidates/);
});
