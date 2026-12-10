import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs, { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { hostname, tmpdir } from 'node:os';
import { join } from 'node:path';
import test, {type TestContext} from 'node:test';
import { outcomes, outcomesReport } from '../src/measurement/outcomes.js';
import { readLedger, withLedgerLock, type Ledger } from '../src/measurement/ledger.js';
import { MeasurementError } from '../src/measurement/errors.js';
import { pageFilterPattern, type SearchReader } from '../src/overlap/gsc.js';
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

const searchRow = (key: string, clicks = 1, impressions = 30, position = 4) => ({keys:[key], clicks, impressions, position});
const withFinalDay = (day: string, readPages: SearchReader): SearchReader => requests =>
  requests[0]?.dimensions[0] === 'date' ? [[searchRow(day)]] : readPages(requests);
const finalOnly = withFinalDay('2026-11-08', () => assert.fail('Unexpected page metrics request'));
const backfill = '2026-10-01';
const examplePath = '/blog/example-guide';

const guide = {
  _id:'example-guide', _type:'blog', slug:'example-guide', title:'Example guide',
  publishedAt:'2026-11-01T14:00:00Z',
};

test('publication windows stay pending until they close and the Search Console lag passes', async t => {
  const dir = workspace(t);
  const deps = {api:publishedDocs(guide), readGsc:() => assert.fail('The window is not due'), ga4:null};
  for (const now of ['2026-11-06', '2026-11-10']) {
    const result = await outcomes({action:'collect', dir, plan:join(dir, 'plan.json'), backfill}, {...deps, now:new Date(now + 'T14:00:00Z')});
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
    readGsc:withFinalDay('2026-11-08', () => {
      calls++;
      return [[searchRow('https://www.flyballhub.com/blog/example-guide/', 3)]];
    }),
  };
  const first = await outcomes({action:'collect', dir, plan:join(dir, 'plan.json'), backfill}, deps);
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
    {status:'published', type:'refresh', candidate_id:'synthetic-refresh', published_at:'2026-11-02T01:00:00Z'},
    {status:'published', type:'refresh', title:'Unlinked refresh', date:'2026-11-01'},
  ]}], candidates:[{id:'synthetic-refresh', target_url:'https://www.flyballhub.com/blog/example-guide'}]}));
  const result = await outcomes({action:'collect', dir, plan, backfill}, {
    api:publishedDocs({...guide, publishedAt:undefined, _updatedAt:'2026-11-02T14:00:00Z'}),
    now:new Date('2026-11-11T14:00:00Z'),
    readGsc:withFinalDay('2026-11-08', requests => requests.map(request => {
      assert.deepEqual(request.paths, ['/blog/example-guide']);
      assert.deepEqual(request.dimensions, ['page']);
      const baseline = request.end === '2026-10-31';
      assert.deepEqual({start:request.start, end:request.end}, baseline
        ? {start:'2026-10-25', end:'2026-10-31'}
        : {start:'2026-11-02', end:'2026-11-08'});
      return [{keys:['https://flyballhub.com/blog/example-guide'], clicks:baseline ? 9 : 4, impressions:40, position:8}];
    })),
    ga4:ranges => ranges.map(range => new Map([['/blog/example-guide',
      {app_cta_click:range.end === '2026-10-31' ? 1 : 2, affiliate_click:3}]])),
  });
  assert.deepEqual(result.data.unmatchedRefreshes, ['Unlinked refresh']);
  assert.deepEqual(result.notices.map(notice => notice.code), ['OUTCOMES_REFRESH_UNMATCHED']);
  assert.equal(outcomesReport({dir, since:'2026-11-11'}).losers.length, 0);
  const report = outcomesReport({dir, since:'2026-11-10'});
  assert.equal(report.losers.length, 1);
  assert.equal(report.losers[0].clickDelta, -5);
  assert.equal(report.losers[0].before?.gsc?.clicks, 9);
  assert.deepEqual(report.losers[0].after.ga4, {app_cta_click:2, affiliate_click:3});
  assert.deepEqual(report.losers[0].before?.ga4, {app_cta_click:1, affiliate_click:3});
  assert.match(report.markdown, /App CTA \(landing sessions\)/);
  assert.match(report.markdown, /\| 4 \| 9 \| -5 \|/);
});

test('published refreshes can resolve relative draft slugs and Sanity IDs', async t => {
  const dir = workspace(t);
  const previousContentDir = process.env.FLYBALL_CONTENT_DIR;
  process.env.FLYBALL_CONTENT_DIR = dir;
  t.after(() => {
    if (previousContentDir === undefined) delete process.env.FLYBALL_CONTENT_DIR;
    else process.env.FLYBALL_CONTENT_DIR = previousContentDir;
  });
  mkdirSync(join(dir, 'drafts'));
  mkdirSync(join(dir, 'pipeline'));
  writeFileSync(join(dir, 'drafts', 'slug.md'), '---\nslug: example-guide\n---\n');
  writeFileSync(join(dir, 'drafts', 'id.md'), '---\ntarget_slug: previous-guide\nsanity_id: other-id\n---\n');
  const plan = join(dir, 'pipeline', 'plan.json');
  writeFileSync(plan, JSON.stringify({weeks:[{slots:[
    {status:'published', type:'refresh', date:'2026-11-01', draft:'drafts/slug.md'},
    {status:'published', type:'refresh', date:'2026-11-01', draft:'drafts/id.md'},
    {status:'published', type:'refresh', date:'2026-11-01', draft:'drafts/missing.md', title:'Missing draft'},
  ]}]}));
  const page = {...guide, publishedAt:undefined, _updatedAt:'2026-11-01T14:00:00Z'};
  const result = await outcomes({action:'due', dir, plan, backfill}, {
    api:publishedDocs(page, {...page, _id:'other-id', slug:'other-guide'}),
    now:new Date('2026-11-11T14:00:00Z'),
  });
  assert.deepEqual(result.data.due.map(window => window.path), [examplePath, '/blog/other-guide']);
  assert.deepEqual(result.data.unmatchedRefreshes, ['Missing draft']);
  assert.deepEqual(result.notices.map(notice => notice.code), ['OUTCOMES_REFRESH_UNMATCHED']);
});

test('a refresh registered at the slot publish time suppresses a warning when the draft is missing', async t => {
  const dir = workspace(t);
  const plan = join(dir, 'plan.json');
  writeFileSync(plan, JSON.stringify({slots:[
    {status:'published', type:'refresh', date:'2026-11-01', published_at:'2026-11-01T06:30:00Z', draft:'drafts/missing.md'},
    {status:'published', type:'refresh', date:'2026-11-01', published_at:'2026-11-01T09:30:00Z', draft:'drafts/also-missing.md', title:'Same-day unregistered refresh'},
    {status:'published', type:'refresh', date:'2026-11-02', published_at:'2026-11-02T00:15:00Z', draft:'drafts/missing-too.md', title:'Unregistered refresh'},
  ]}));
  writeFileSync(join(dir, 'ledger.json'), JSON.stringify({
    version:1, startedOn:'2026-11-01', collected:[],
    publications:[
      {id:'registered-refresh', path:examplePath, date:'2026-11-01', type:'refresh', publishedAt:'2026-11-01T06:10:00Z'},
      // A date-only registration reads as midnight UTC and must not match a 00:15Z slot.
      {id:'date-only-refresh', path:'/blog/other-guide', date:'2026-11-02', type:'refresh', publishedAt:'2026-11-02 '},
      // A timestamp without a zone is ambiguous too.
      {id:'zoneless-refresh', path:'/blog/third-guide', date:'2026-11-02', type:'refresh', publishedAt:'2026-11-02T00:20:00'},
    ],
  }));
  const result = await outcomes({action:'due', dir, plan}, {
    api:publishedDocs({...guide, publishedAt:undefined, _updatedAt:'2026-11-10T14:00:00Z'}),
    now:new Date('2026-11-11T14:00:00Z'),
  });
  // Another refresh on the same date doesn't hide a slot that was never registered.
  assert.deepEqual(result.data.unmatchedRefreshes, ['Same-day unregistered refresh','Unregistered refresh']);
  assert.equal(result.data.registered, 3);
});

test('a draft path outside the content folder is not read', async t => {
  const dir = workspace(t);
  const content = join(dir, 'content');
  mkdirSync(join(content, 'pipeline'), {recursive:true});
  writeFileSync(join(dir, 'outside.md'), '---\nslug: example-guide\n---\n');
  const previousContentDir = process.env.FLYBALL_CONTENT_DIR;
  process.env.FLYBALL_CONTENT_DIR = content;
  t.after(() => {
    if (previousContentDir === undefined) delete process.env.FLYBALL_CONTENT_DIR;
    else process.env.FLYBALL_CONTENT_DIR = previousContentDir;
  });
  const plan = join(content, 'pipeline', 'plan.json');
  writeFileSync(plan, JSON.stringify({slots:[
    {status:'published', type:'refresh', date:'2026-11-01', draft:'../outside.md', title:'Outside draft'},
    {status:'published', type:'refresh', date:'2026-11-01', draft:join(dir, 'outside.md'), title:'Absolute draft'},
  ]}));
  const result = await outcomes({action:'due', dir, plan, backfill}, {
    api:publishedDocs({...guide, publishedAt:undefined, _updatedAt:'2026-11-01T14:00:00Z'}),
    now:new Date('2026-11-11T14:00:00Z'),
  });
  assert.deepEqual(result.data.unmatchedRefreshes, ['Outside draft','Absolute draft']);
});

test('demand ranks a position-12 opportunity above a position-40 decline and marks the planned refresh', async t => {
  const dir = workspace(t);
  const plan = join(dir, 'plan.json');
  writeFileSync(plan, JSON.stringify({weeks:[{slots:[
    {status:'approved', type:'refresh', target_url:'/blog/stale-slug', target_slug:'example-guide', date:'2026-12-01'},
    {status:'approved', type:'refresh', candidate_id:'candidate-slug', date:'2026-12-02'},
    {status:'approved', type:'refresh', title:'Unlinked refresh', date:'2026-12-03'},
    {status:'dropped', target_slug:'distant-guide', date:'2026-12-02'},
  ]}], candidates:[{id:'candidate-slug', slug:'example-guide'}]}));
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
  assert.equal(result.refreshCandidates[0].planSlots.length, 2);
  assert.deepEqual(result.unmatchedPlanSlots, ['Unlinked refresh']);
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
    'outcomes', 'collect', '--dir', dir, '--plan', join(dir, 'plan.json'), '--backfill', backfill, '--json'], {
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
  const report = commands.find((entry: {command:string}) => entry.command === 'outcomes report');
  assert.match(collect.arguments, /--backfill YYYY-MM-DD/);
  assert.match(report.purpose, /exclusive/);
  assert.match(collect.fixes.GA4_UNAVAILABLE, /FLYBALL_GA4_PROPERTY_ID/);
  assert.match(feed.outputSchema.data, /refreshCandidates/);
});

test('a late final Search Console day defers the window until it can be collected intact', async t => {
  const dir = workspace(t);
  const plan = join(dir, 'plan.json');
  const now = new Date('2026-11-11T04:00:00Z');
  const calls: Parameters<SearchReader>[0][] = [];
  const result = await outcomes({action:'collect', dir, plan, backfill}, {
    api:publishedDocs({...guide, publishedAt:'2026-10-31T14:00:00Z'}), now, ga4:null,
    readGsc:requests => {
      calls.push(requests);
      return [[searchRow('2026-11-06'), searchRow('2026-11-05')]];
    },
  });

  assert.deepEqual(calls, [[{start:'2026-11-04', end:'2026-11-10', dimensions:['date']}]]);
  assert.equal(result.data.finalDay, '2026-11-06');
  assert.deepEqual(result.data.collected, []);
  const pending = await outcomes({action:'due', dir, plan}, {
    api:publishedDocs(), now, readGsc:() => assert.fail('Unexpected Search Console request'),
  });
  assert.equal(pending.data.due[0].after.end, '2026-11-07');
  const ready = await outcomes({action:'collect', dir, plan}, {
    api:publishedDocs({...guide, publishedAt:'2026-10-31T14:00:00Z'}), now, ga4:null,
    readGsc:withFinalDay('2026-11-08', () => [[searchRow(examplePath)]]),
  });
  assert.equal(ready.data.finalDay, '2026-11-07');
  assert.equal(ready.data.collected[0].after.gsc?.clicks, 1);
});

test('collection leaves page metrics pending when the Search Console probe has no final dates', async t => {
  const dir = workspace(t);
  const result = await outcomes({action:'collect', dir, plan:join(dir, 'plan.json'), backfill}, {
    api:publishedDocs(guide), now:new Date('2026-11-11T14:00:00Z'), ga4:null,
    readGsc:requests => {
      assert.deepEqual(requests.map(request => request.dimensions), [['date']]);
      return [[]];
    },
  });
  assert.equal(result.data.finalDay, null);
  assert.deepEqual(result.data.collected, []);
  assert.deepEqual(result.notices.map(notice => notice.code), ['OUTCOMES_GSC_NOT_FINAL']);
});

test('a failed final-date probe leaves the ledger untouched and skips page metrics and GA4', async t => {
  const dir = workspace(t);
  const ledger = join(dir, 'ledger.json');
  const original = JSON.stringify({version:1, startedOn:backfill, publications:[], collected:[]});
  writeFileSync(ledger, original);
  const probeError = new MeasurementError('GSC_UNAVAILABLE', 'Synthetic probe failure');
  const calls: Parameters<SearchReader>[0][] = [];
  let ga4Calls = 0;
  await assert.rejects(outcomes({action:'collect', dir, plan:join(dir, 'plan.json')}, {
    api:publishedDocs(guide), now:new Date('2026-11-11T14:00:00Z'),
    readGsc:requests => {
      calls.push(requests);
      if (requests[0]?.dimensions[0] === 'date') throw probeError;
      return requests.map(() => []);
    },
    ga4:ranges => {
      ga4Calls++;
      return ranges.map(() => new Map());
    },
  }), error => error === probeError);
  assert.deepEqual(calls, [[{start:'2026-11-05', end:'2026-11-11', dimensions:['date']}]]);
  assert.equal(ga4Calls, 0);
  assert.equal(readFileSync(ledger, 'utf8'), original);
});

test('collection starts prospectively and an explicit backfill leaves the start date intact', async t => {
  const dir = workspace(t);
  const plan = join(dir, 'plan.json');
  const options = {action:'collect', dir, plan} as const;
  const now = new Date('2026-11-11T14:00:00Z');
  const sameDay = {...guide, _id:'same-day', slug:'same-day', publishedAt:now.toISOString()};
  const deps = {api:publishedDocs(guide, sameDay), now, ga4:null, readGsc:withFinalDay('2026-11-08', () => [[]])};

  const first = await outcomes(options, deps);
  assert.equal(first.data.startedOn, '2026-11-11');
  assert.equal(first.data.registered, 1);
  const later = await outcomes(options, {...deps, now:new Date('2026-11-12T14:00:00Z')});
  assert.equal(later.data.startedOn, '2026-11-11');
  assert.equal(later.data.registered, 1);
  const historical = await outcomes({...options, backfill:'2026-11-01'}, deps);
  assert.equal(historical.data.registered, 2);
  assert.equal(historical.data.collected.length, 1);
  assert.equal(readLedger(join(dir, 'ledger.json')).startedOn, '2026-11-11');
});

test('a later publication in an open window excludes overlapping measurements from winner and loser rankings', async t => {
  const dir = workspace(t);
  const plan = join(dir, 'plan.json');
  writeFileSync(plan, JSON.stringify({slots:[
    {status:'published', type:'refresh', url:examplePath, date:'2026-11-01'},
  ]}));
  const file = join(dir, 'ledger.json');
  // The later publication was recorded earlier by publish. Discovery fills in the first refresh.
  writeFileSync(file, JSON.stringify({
    version:1, startedOn:'2026-10-01', collected:[],
    publications:[{id:'later-publication', path:examplePath, date:'2026-11-06', type:'refresh'}],
  }));
  const result = await outcomes({action:'collect', dir, plan}, {
    api:publishedDocs({...guide, publishedAt:undefined, _updatedAt:'2026-11-01T14:00:00Z'}),
    now:new Date('2026-11-11T14:00:00Z'), ga4:null,
    readGsc:withFinalDay('2026-11-08', requests => requests.map(request =>
      [searchRow(examplePath, request.end === '2026-11-08' ? 9 : 2)])),
  });
  assert.deepEqual(result.data.collected[0].overlappedBy, ['later-publication']);
  const report = outcomesReport({dir, since:'2026-11-10'});
  assert.equal(report.overlapped[0].clickDelta, 7);
  assert.deepEqual(report.winners, []);
  assert.deepEqual(report.losers, []);
  assert.match(report.markdown, /Overlapping publication/);
});

test('a recorded slug missing from the published documents is saved without provider metrics', async t => {
  const dir = workspace(t);
  const plan = join(dir, 'plan.json');
  const file = join(dir, 'ledger.json');
  writeFileSync(file, JSON.stringify({
    version:1, startedOn:'2026-10-01', collected:[],
    publications:[{id:'publish:original', path:examplePath, date:'2026-11-01', type:'publish'}],
  }));
  const result = await outcomes({action:'collect', dir, plan}, {
    api:publishedDocs({...guide, slug:'renamed-guide', publishedAt:undefined}),
    now:new Date('2026-11-11T14:00:00Z'),
    readGsc:finalOnly, ga4:() => assert.fail('Unexpected GA4 request'),
  });
  assert.equal(result.data.collected[0].after.coverage, 'path_not_live');
  assert.equal(result.data.collected[0].after.gsc, null);
  assert.equal(result.data.collected[0].after.ga4, null);
  assert.ok(result.notices.some(notice => notice.code === 'OUTCOMES_PATH_NOT_LIVE'));
  assert.equal(outcomesReport({dir, since:'2026-11-10'}).pathNotLive[0].path, examplePath);
});

test('demand prioritizes lost clicks at the top of page one and applies the impression cutoffs', async () => {
  const paths = ['/blog/top-guide', '/blog/opportunity', '/blog/low-volume'];
  const queries = Array.from({length:55}, (_, i) => searchRow(`uncovered topic number ${i}`, 0, 120 - i, 20));
  const result = await demand({}, {
    api:publishedDocs(),
    readSite:async () => paths,
    readGsc:() => [
      [searchRow(paths[0], 25, 600, 3), searchRow(paths[1], 1, 1200, 12), searchRow(paths[2], 0, 49, 12)],
      [searchRow(paths[0], 100, 700, 3)], [],
      [searchRow('tiny query', 0, 1, 20), ...[...queries].reverse()],
    ],
  });
  assert.deepEqual(result.refreshCandidates.map(page => page.path), paths.slice(0, 2));
  assert.equal(result.refreshCandidates[0].lostClicks, 75);
  assert.equal(result.refreshCandidates[0].recoverableClicksEstimate, 0);
  assert.ok(result.refreshCandidates[1].recoverableClicksEstimate > 0);
  assert.equal(result.unknownDemandCount, 56);
  assert.deepEqual(result.unknownDemand.map(row => row.query), queries.slice(0, 50).map(row => row.keys[0]));

  const lowVolume = await demand({}, {
    api:publishedDocs(), readSite:async () => paths, readGsc:() => [[], [], [], [searchRow('tiny query', 0, 1)]],
  });
  assert.deepEqual(lowVolume.unknownDemand, []);
  assert.equal(lowVolume.unknownDemandCount, 1);
});

test('the Search Console page filter handles the homepage, trailing slashes and query strings', () => {
  const pattern = new RegExp(pageFilterPattern(['/', '/blog/example.guide']));
  for (const url of [
    'https://flyballhub.com/', 'https://www.flyballhub.com/?x=1',
    'http://flyballhub.com/blog/example.guide', 'https://flyballhub.com/blog/example.guide/?x=1',
  ]) assert.match(url, pattern);
  for (const url of [
    'https://flyballhub.com//', 'https://flyballhub.com/blog/example-guide',
    'https://flyballhub.com/blog/example.guide/more', 'https://flyballhub.com.example.org/',
  ]) assert.doesNotMatch(url, pattern);
});

test('the ledger records lock ownership, refuses an active owner and recovers dead or expired owners', async t => {
  const dir = workspace(t);
  const file = join(dir, 'ledger.lock');
  await withLedgerLock(dir, async () => {
    const lock = JSON.parse(readFileSync(file, 'utf8'));
    assert.equal(lock.pid, process.pid);
    assert.equal(lock.hostname, hostname());
    assert.ok(Number.isFinite(Date.parse(lock.startedAt)));
    await assert.rejects(withLedgerLock(dir, async () => assert.fail('Unexpected lock takeover')), {code:'OUTCOMES_BUSY'});
  });
  assert.equal(existsSync(file), false);

  const exited = spawnSync(process.execPath, ['-e', '']);
  assert.equal(exited.status, 0);
  for (const [pid, startedAt] of [
    [exited.pid, new Date()],
    [process.pid, new Date(Date.now() - 2 * 60 * 60 * 1000 - 1000)],
  ] as const) {
    writeFileSync(file, JSON.stringify({pid, startedAt, hostname:hostname()}));
    const result = await withLedgerLock(dir, async () => 'acquired');
    assert.equal(result, 'acquired');
    assert.equal(existsSync(file), false);
  }
});

test('a lock from another host expires by age even when its PID is dead here', async t => {
  const dir = workspace(t);
  const file = join(dir, 'ledger.lock');
  const exited = spawnSync(process.execPath, ['-e', '']);
  assert.equal(exited.status, 0);
  const lock = {pid:exited.pid, hostname:`other-${hostname()}`, startedAt:new Date().toISOString()};
  writeFileSync(file, JSON.stringify(lock));
  await assert.rejects(withLedgerLock(dir, async () => assert.fail('Unexpected lock takeover')), {code:'OUTCOMES_BUSY'});
  writeFileSync(file, JSON.stringify({...lock, startedAt:new Date(Date.now() - 2 * 60 * 60 * 1000 - 1).toISOString()}));
  assert.equal(await withLedgerLock(dir, async () => 'acquired'), 'acquired');
  assert.equal(existsSync(file), false);
});

test('two contenders for one stale lock allow only one callback and save', async t => {
  const dir = workspace(t);
  const lock = join(dir, 'ledger.lock');
  const ledgerFile = join(dir, 'ledger.json');
  writeFileSync(lock, JSON.stringify({pid:process.pid, hostname:hostname(), startedAt:'2000-01-01T00:00:00Z'}));
  const entered: string[] = [];
  const run = (id: string) => withLedgerLock(dir, async save => {
    entered.push(id);
    save({version:1, startedOn:'2026-11-01', publications:[{id, path:examplePath, date:'2026-11-01', type:'refresh'}], collected:[]});
  });

  let second: Promise<void> | undefined;
  let contested = false;
  const beforeReplace = () => {
    if (contested) return;
    contested = true;
    second = run('second');
  };
  // Start the second run immediately before the first can remove or replace the stale lock.
  const {rmSync: remove, renameSync: rename} = fs;
  t.mock.method(fs, 'rmSync', (...args: Parameters<typeof remove>) => {
    if (args[0] === lock) beforeReplace();
    return remove(...args);
  });
  t.mock.method(fs, 'renameSync', (...args: Parameters<typeof rename>) => {
    if (args[1] === lock) beforeReplace();
    return rename(...args);
  });
  syncBuiltinESMExports();
  t.after(() => {
    t.mock.restoreAll();
    syncBuiltinESMExports();
  });

  const first = run('first');
  assert.ok(second, 'the contenders must reach the same stale lock');
  const results = await Promise.allSettled([first, second]);
  const failures = results.filter(result => result.status === 'rejected');
  assert.equal(failures.length, 1);
  assert.equal(failures[0].reason.code, 'OUTCOMES_BUSY');
  assert.equal(entered.length, 1);
  assert.equal(readLedger(ledgerFile).publications[0].id, entered[0]);
});

test('a ledger that cannot be read releases the lock', async t => {
  const dir = workspace(t);
  mkdirSync(join(dir, 'ledger.json'));
  await assert.rejects(withLedgerLock(dir, async () => assert.fail('Unexpected run')), (error: NodeJS.ErrnoException) => error.code === 'EISDIR');
  rmSync(join(dir, 'ledger.json'), {recursive:true});
  await withLedgerLock(dir, async save => save({version:1, startedOn:'2026-11-01', publications:[], collected:[]}));
  assert.equal(readLedger(join(dir, 'ledger.json')).startedOn, '2026-11-01');
});

test('a draft file at the top of the content folder whose name starts with two dots still resolves', async t => {
  const dir = workspace(t);
  writeFileSync(join(dir, '..draft.md'), '---\nslug: example-guide\n---\n');
  const previousContentDir = process.env.FLYBALL_CONTENT_DIR;
  process.env.FLYBALL_CONTENT_DIR = dir;
  t.after(() => {
    if (previousContentDir === undefined) delete process.env.FLYBALL_CONTENT_DIR;
    else process.env.FLYBALL_CONTENT_DIR = previousContentDir;
  });
  const plan = join(dir, 'plan.json');
  writeFileSync(plan, JSON.stringify({slots:[{status:'published', type:'refresh', date:'2026-11-01', draft:'..draft.md'}]}));
  const result = await outcomes({action:'due', dir, plan, backfill}, {
    api:publishedDocs({...guide, publishedAt:undefined, _updatedAt:'2026-11-01T14:00:00Z'}),
    now:new Date('2026-11-11T14:00:00Z'),
  });
  assert.deepEqual(result.data.unmatchedRefreshes, []);
});

test('a save refuses to overwrite a ledger changed on disk by another machine', async t => {
  const dir = workspace(t);
  const ledgerFile = join(dir, 'ledger.json');
  const original: Ledger = {version:1, startedOn:'2026-11-01', publications:[], collected:[]};
  const synced: Ledger = {...original, startedOn:'2026-10-01'};
  await assert.rejects(withLedgerLock(dir, async save => {
    save(original);
    // A Syncthing copy from another machine lands while this run holds the local lock.
    writeFileSync(ledgerFile, JSON.stringify(synced));
    save({...original, startedOn:'2026-11-02'});
  }), {code:'OUTCOMES_BUSY', message:/changed on disk/});
  assert.deepEqual(readLedger(ledgerFile), synced);
});

test('a synced ledger landing right after this run renames its own write is not overwritten', async t => {
  const dir = workspace(t);
  const ledgerFile = join(dir, 'ledger.json');
  const original: Ledger = {version:1, startedOn:'2026-11-01', publications:[], collected:[]};
  const synced = JSON.stringify({...original, startedOn:'2026-10-01'});
  const realRename = fs.renameSync;
  t.mock.method(fs, 'renameSync', (from: fs.PathLike, to: fs.PathLike) => {
    realRename(from, to);
    // Syncthing replaces the ledger between our rename and anything we could read back.
    if (String(to) === ledgerFile) writeFileSync(ledgerFile, synced);
  });
  syncBuiltinESMExports();
  t.after(() => { t.mock.restoreAll(); syncBuiltinESMExports(); });
  await assert.rejects(withLedgerLock(dir, async save => {
    save(original);
    t.mock.restoreAll();
    syncBuiltinESMExports();
    save({...original, startedOn:'2026-11-02'});
  }), {code:'OUTCOMES_BUSY', message:/changed on disk/});
  assert.equal(readFileSync(ledgerFile, 'utf8'), synced);
});

test('a second checkpoint refuses to save when the ledger lock token has changed', async t => {
  const dir = workspace(t);
  const lock = join(dir, 'ledger.lock');
  const ledgerFile = join(dir, 'ledger.json');
  const original: Ledger = {version:1, startedOn:'2026-11-01', publications:[], collected:[]};
  let replacement: string | undefined;
  await assert.rejects(withLedgerLock(dir, async save => {
    save(original);
    replacement = JSON.stringify({...JSON.parse(readFileSync(lock, 'utf8')), token:'replacement'});
    writeFileSync(lock, replacement);
    save({...original, startedOn:'2026-11-02'});
  }), {code:'OUTCOMES_BUSY'});
  assert.deepEqual(readLedger(ledgerFile), original);
  assert.equal(readFileSync(lock, 'utf8'), replacement);
});

test('publish registers both kinds after Sanity accepts the write and warns if the ledger is unavailable', async t => {
  const dir = workspace(t);
  const gh = join(dir, 'gh');
  const ledger = join(dir, 'ledger.json');
  const runFile = join(dir, 'deployment.json');
  writeFileSync(gh, `#!${process.execPath}
const fs = require('node:fs');
const [action] = process.argv.slice(2);
const file = ${JSON.stringify(runFile)};
if (action === 'api') {
  const {client_payload} = JSON.parse(fs.readFileSync(0, 'utf8'));
  fs.writeFileSync(file, JSON.stringify([{displayTitle:'deploy ' + client_payload.publish_id, status:'completed', conclusion:'success'}]));
} else if (action === 'run') {
  process.stdout.write(fs.readFileSync(file, 'utf8'));
} else {
  process.exit(1);
}
`, {mode:0o700});

  for (const scenario of ['failed-write', 'publish', 'refresh', 'failed-ledger']) {
    const published = scenario === 'refresh';
    const unavailable = join(dir, 'unavailable');
    writeFileSync(unavailable, 'a regular file');
    const doc = {_id:'synthetic-post', _rev:'current-rev', _type:'blog', slug:{current:examplePath}, title:'Synthetic guide'};
    const mock = `let mutated = false;
globalThis.fetch = async (input, options) => {
  const url = new URL(input);
  const doc = ${JSON.stringify(doc)};
  if (url.hostname.endsWith('.api.sanity.io')) {
    if (options?.method === 'POST') {
      if (${scenario === 'failed-write'}) return new Response('Synthetic conflict', {status:409});
      mutated = true;
      return Response.json({});
    }
    if (url.searchParams.get('perspective') === 'raw') return Response.json({result:[{...doc, _id:'drafts.' + doc._id}]});
    if (mutated) return Response.json({result:[doc]});
    return Response.json({result:${published ? 'doc' : 'null'}});
  }
  if (url.hostname !== 'www.flyballhub.com' || !mutated) throw new Error('Unexpected network call');
  if (url.pathname === '/sitemap.xml') return new Response(url.origin + doc.slug.current);
  if (url.pathname === '/blog') return new Response('<a href="' + doc.slug.current + '">Guide</a>');
  if (url.pathname === doc.slug.current) return new Response('<h1>' + doc.title + '</h1>');
  throw new Error('Unexpected URL');
};`;
    const result = spawnSync(process.execPath, ['--import', `data:text/javascript,${encodeURIComponent(mock)}`, bin,
      'publish', 'example-guide', '--no-overlap-receipt', '--reason', 'Synthetic fixture', '--json'], {
      env:{...process.env, PATH:`${dir}:${process.env.PATH}`, FLYBALL_ALLOW_NO_OVERLAP:'1',
        SANITY_API_WRITE_TOKEN:'fixture', FLYBALL_CONTENT_DIR:dir, FLYBALL_OUTCOMES_DIR:scenario === 'failed-ledger' ? unavailable : dir},
      encoding:'utf8', timeout:15_000,
    });
    if (scenario === 'failed-write') {
      assert.equal(result.status, 1, result.stderr);
      assert.equal(existsSync(ledger), false);
      assert.equal(existsSync(runFile), false);
      continue;
    }

    assert.equal(result.status, 0, result.stderr);
    const output = JSON.parse(result.stdout);
    assert.equal(output.data.verification.valid, true);
    if (scenario === 'failed-ledger') {
      assert.deepEqual(output.warnings.map((warning: {code:string}) => warning.code), ['OUTCOMES_REGISTRATION_FAILED']);
      continue;
    }

    const newest = readLedger(ledger).publications.at(-1);
    assert.equal(newest?.path, examplePath);
    assert.equal(newest?.type, scenario);
    assert.ok(Number.isFinite(Date.parse(newest?.publishedAt ?? '')));
    if (scenario === 'refresh' && newest) {
      const plan = join(dir, 'plan.json');
      writeFileSync(plan, JSON.stringify({slots:[
        {status:'published', type:'refresh', url:examplePath, published_at:newest.publishedAt},
      ]}));
      const later = await outcomes({action:'due', dir, plan}, {
        api:publishedDocs({...guide, _updatedAt:'2027-01-01T14:00:00Z'}),
        now:new Date('2027-01-02T14:00:00Z'),
      });
      assert.equal(later.data.registered, 2);
      assert.deepEqual(later.data.unmatchedRefreshes, []);
    }
  }
});
