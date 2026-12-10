import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readDraft, validate } from '../src/content.js';
import { publish, verify } from '../src/operations.js';
import { receiptPath } from '../src/receipt.js';
import { refresh } from '../src/refresh.js';
import { parsePageInserts, planPageInserts } from '../src/page-inserts.js';
import { SanityMutationError, type Doc, type Sanity } from '../src/sanity.js';

const original = {
  _id:'club-page', _type:'page', _rev:'live-1',
  slug:{current:'/local-clubs'}, title:'Local clubs', seoTitle:'Old title', seoDescription:'Old description',
  pageBuilder:[
    {_key:'finder',_type:'teamFinder',title:'Find a club'},
    {_key:'intro',_type:'textBlock',title:'Choosing a club',richText:[]},
    {_key:'cta',_type:'cta',title:'List your club'},
    {_key:'end',_type:'appPromo',title:'Get the app'},
  ],
};
const spec = `---
target_slug: /local-clubs
fields: [seoTitle, seoDescription]
seoTitle: Find a club near you
seoDescription: Use the club directory to find a local group and ask about its next introductory session.
insert:
  - after: intro
    before: cta
    type: textBlock
    title: Questions about local clubs
    body: |-
      ### How do I get started?

      Ask the club about beginner training.
---

## This is a note for the editor
`;

function workspace(t: TestContext, source = spec) {
  const dir = mkdtempSync(join(tmpdir(),'page-refresh-'));
  const oldDir = process.env.FLYBALL_CONTENT_DIR;
  process.env.FLYBALL_CONTENT_DIR = dir;
  t.after(() => {
    if (oldDir === undefined) delete process.env.FLYBALL_CONTENT_DIR;
    else process.env.FLYBALL_CONTENT_DIR = oldDir;
    rmSync(dir,{recursive:true,force:true});
  });
  const file = join(dir,'refresh.md');
  writeFileSync(file,source);
  return file;
}

function mockSanity(live: Doc = structuredClone(original), wire = false) {
  const state = { live, draft:null as Doc | null, attempted:0, committed:0, race:false };
  // wire: behave like the HTTP API, returning fresh JSON copies rather than stored objects.
  const out = <T,>(value: unknown) => (wire && value ? JSON.parse(JSON.stringify(value)) : value) as T;
  const api: Sanity = {
    async query<T>(query: string, params?: Record<string, unknown>, drafts?: boolean) {
      if (query.includes('slug.current')) return out<T>(drafts ? [state.draft].filter(Boolean) : [state.live]);
      return out<T>(params?.id === state.live._id ? state.live : state.draft);
    },
    async mutate(mutations) {
      state.attempted++;
      const [first,published,remove] = mutations as Doc[];
      if (first.create) state.draft = out<Doc>({...first.create,_rev:'draft-1'});
      else {
        if (state.race) state.live = {...state.live,_rev:'concurrent-write'};
        if (first.patch.ifRevisionID !== state.draft?._rev || published.patch.ifRevisionID !== state.live._rev) {
          throw new SanityMutationError(409,'revision mismatch');
        }
        assert.equal(remove.delete.id,state.draft?._id);
        state.live = {...state.live,...published.patch.set,_rev:'live-2'};
        state.draft = null;
      }
      state.committed++;
      return {};
    },
  };
  return {api,state};
}

test('dry-run plans a textBlock and publish guards the unchanged page builder', async t => {
  const file = workspace(t);
  const {api,state} = mockSanity();
  const dry = await refresh(file,true,api);
  assert.ok(dry.pageBuilder);
  const insert = dry.pageBuilder.inserts[0].block;
  assert.equal(insert._type,'textBlock');
  assert.equal(insert.alignment,'left');
  assert.deepEqual(insert.richText.map((block: Doc) => block.style),['h3','normal']);
  assert.ok(insert.richText.every((block: Doc) => block._key && block.children.every((span: Doc) => span._key)));
  assert.deepEqual(dry.pageBuilder.beforeKeys,['finder','intro','cta','end']);
  assert.deepEqual(dry.pageBuilder.afterKeys,['finder','intro',insert._key,'cta','end']);
  assert.equal(state.attempted,0);
  assert.equal(existsSync(receiptPath('local-clubs')),false);

  await refresh(file,false,api);
  const plan = await publish('/local-clubs',true,undefined,api);
  assert.ok('mutations' in plan && plan.mutations);
  const patch = plan.mutations[1].patch;
  assert.equal(patch.id,original._id);
  assert.equal(patch.ifRevisionID,original._rev);
  assert.equal(patch.set.seoTitle,'Find a club near you');
  const [finder,intro,faq,cta,end] = patch.set.pageBuilder;
  assert.equal(faq.title,'Questions about local clubs');
  assert.notEqual(faq._key,insert._key);
  assert.deepEqual([finder,intro,cta,end],original.pageBuilder);
  assert.deepEqual(state.live,original);
});

test('a revision mismatch rejects the atomic promotion and retains the staged draft', async t => {
  const file = workspace(t);
  const {api,state} = mockSanity();
  await refresh(file,false,api);
  const draft = structuredClone(state.draft);
  state.race = true;
  await assert.rejects(publish('/local-clubs',false,undefined,api),
    {code:'PAGE_INSERT_REVISION_CONFLICT',next:/Inspect the published page/});
  assert.equal(state.attempted,2);
  assert.equal(state.committed,1);
  assert.deepEqual(state.draft,draft);
  assert.deepEqual(state.live,{...original,_rev:'concurrent-write'});
  assert.equal(existsSync(receiptPath('local-clubs')),true);
});

test('a changed reviewed revision is refused before staging', async t => {
  const file = workspace(t,spec.replace('fields:', 'sanity_revision: old-revision\nfields:'));
  const {api,state} = mockSanity();
  await assert.rejects(refresh(file,false,api),{code:'PAGE_INSERT_REVISION_CONFLICT',next:/restaging/});
  assert.equal(state.attempted,0);
  assert.equal(existsSync(receiptPath('local-clubs')),false);
});

for (const builder of [
  original.pageBuilder.filter(block => block._key !== 'intro'),
  [original.pageBuilder[1],original.pageBuilder[0],...original.pageBuilder.slice(2)],
  [...original.pageBuilder.slice(0,2),{_key:'other',_type:'textBlock',title:'Something else',richText:[]},...original.pageBuilder.slice(2)],
]) {
  test(`invalid anchors (${builder.map(block => block._key).join(', ')}) fail with a next action`, async t => {
    const file = workspace(t);
    const {api,state} = mockSanity({...original,pageBuilder:builder});
    await assert.rejects(refresh(file,false,api), {code:'PAGE_INSERT_ANCHORS',next:/adjacent anchor keys/});
    assert.equal(state.attempted,0);
    assert.equal(existsSync(receiptPath('local-clubs')),false);
  });
}

test('rerunning an applied refresh returns already_applied and writes nothing', async t => {
  const file = workspace(t);
  const {api,state} = mockSanity();
  await refresh(file,false,api);
  const plan = await publish('/local-clubs',true,undefined,api);
  assert.ok('mutations' in plan && plan.mutations);
  await api.mutate(plan.mutations);
  rmSync(receiptPath('local-clubs'));
  const second = await refresh(file,false,api);
  assert.equal(second.status,'already_applied');
  assert.equal(second.pageBuilder?.inserts[0].status,'already_applied');
  assert.equal(state.live.pageBuilder.length,5);
  assert.equal(state.attempted,2);
  assert.equal(existsSync(receiptPath('local-clubs')),false);
});

test('publish requires the page-builder receipt and rejects edits to the staged draft', async t => {
  const file = workspace(t);
  const {api,state} = mockSanity();
  await refresh(file,false,api);
  assert.ok(state.draft);
  state.draft.pageBuilder = state.draft.pageBuilder.slice(1);
  await assert.rejects(publish('/local-clubs',false,undefined,api), {code:'PAGE_INSERT_REVISION_CONFLICT'});
  rmSync(receiptPath('local-clubs'));
  await assert.rejects(publish('/local-clubs',false,undefined,api), {code:'PAGE_INSERT_RECEIPT_REQUIRED'});
  assert.equal(state.attempted,1);
});

test('partial validation lints the inserted H3 and body', async t => {
  const file = workspace(t,spec.replace('Ask the club about beginner training.', 'It can provide robust advice.'));
  const {data,content} = readDraft(file);
  const report = await validate(data,content,mockSanity().api);
  assert.equal(report.valid,true);
  assert.ok(report.issues.some(issue => issue.rule === 'AI_WORDS' && issue.message.includes('robust')));
  assert.ok(report.issues.some(issue => issue.rule === 'ANSWER_FIRST' && issue.message.includes('How do I get started?')));
  assert.ok(report.wordCount > 0);
});

test('verify checks the page SEO, canonical and the rendered FAQ question and answer', async t => {
  const file = workspace(t);
  const {api:staging} = mockSanity();
  const dry = await refresh(file,true,staging);
  assert.ok('mutation' in dry && dry.mutation[0]);
  const {api} = mockSanity({...dry.mutation[0].create,_id:original._id});
  const pageUrl = 'https://www.flyballhub.com/local-clubs';
  const sitemapUrl = 'https://www.flyballhub.com/sitemap.xml';
  const calls: string[] = [];
  const html = `<!doctype html><html><head>
    <title>Find a club near you | Flyball Hub</title>
    <meta name="description" content="Use the club directory to find a local group and ask about its next introductory session.">
    <link rel="canonical" href="${pageUrl}">
    </head><body><main><h1>Local clubs</h1></main>
    <div hidden id="S:1"><section><h2>Choosing a club</h2></section>
      <section><h2>Questions about local clubs</h2>
        <h3>How do I get started?</h3><p>Ask the club about beginner training.</p>
      </section></div></body></html>`;
  let response = html;
  const request: typeof fetch = async url => {
    calls.push(String(url));
    if (url === pageUrl) return new Response(response);
    if (url === sitemapUrl) return new Response(`<urlset><url><loc>${pageUrl}</loc></url></urlset>`);
    assert.fail(`Unexpected URL: ${url}`);
  };
  const verifyFixture = async () => {
    const result = await verify('/local-clubs',api,request);
    assert.ok('canonical' in result.checks);
    return {valid:result.valid, checks:result.checks};
  };
  assert.equal((await verifyFixture()).valid,true);
  assert.deepEqual(calls,[pageUrl,sitemapUrl]);
  response = html.replace('<h3>How do I get started?</h3>', '<p>How do I get started?</p>');
  assert.equal((await verifyFixture()).checks.pageBuilder,false);
  response = html.replace('Ask the club about beginner training.', 'Different answer.');
  assert.equal((await verifyFixture()).checks.pageBuilder,false);
  response = html.replace(`href="${pageUrl}"`, 'href="https://www.flyballhub.com/other"');
  assert.equal((await verifyFixture()).checks.canonical,false);
});

test('verify rejects unsupported types before fetching a URL', async () => {
  const {api} = mockSanity({...original,_type:'breed'});
  await assert.rejects(verify(original._id,api,async () => assert.fail('Unexpected fetch')),
    {code:'VERIFY_UNSUPPORTED_TYPE',next:/published blog or page/});
});

test('blog verification retains its existing URLs and checks', async () => {
  const {api} = mockSanity({...original,_type:'blog',slug:{current:'/blog/old-post'}});
  const request: typeof fetch = async url => {
    if (String(url).endsWith('/blog/old-post')) return new Response('<h1>Local clubs</h1>');
    if (String(url).endsWith('/blog')) return new Response('<a href="/blog/old-post">Post</a>');
    return new Response('<loc>https://www.flyballhub.com/blog/old-post</loc>');
  };
  assert.deepEqual((await verify('old-post',api,request)).checks,{page:true,title:true,index:true,sitemap:true});
});

test('help exposes page verification and insert recovery instructions', () => {
  const bin = fileURLToPath(new URL('../bin/flyball.js',import.meta.url));
  const result = spawnSync(process.execPath,[bin,'help','--json'],{encoding:'utf8'});
  assert.equal(result.status,0,result.stderr);
  const commands = JSON.parse(result.stdout).data.commands;
  for (const [command,code] of [
    ['refresh','PAGE_INSERT_ANCHORS'],['publish','PAGE_INSERT_REVISION_CONFLICT'],['verify','VERIFY_UNSUPPORTED_TYPE'],
  ]) {
    const entry = commands.find((row: Doc) => row.command === command);
    assert.ok(entry.errorCodes.includes(code));
    assert.ok(entry.fixes[code]);
  }
});

test('duplicate published block keys fail before any write', async t => {
  const file = workspace(t);
  const {api,state} = mockSanity({...original,pageBuilder:[...original.pageBuilder,{_key:'cta',_type:'cta',title:'Duplicate'}]});
  await assert.rejects(refresh(file,false,api),{code:'PAGE_INSERT_ANCHORS',next:/adjacent anchor keys/});
  assert.equal(state.attempted,0);
});

test('a block with the same title but different content is not treated as applied', async t => {
  const file = workspace(t);
  const {api,state} = mockSanity();
  await refresh(file,false,api);
  const plan = await publish('/local-clubs',true,undefined,api);
  assert.ok('mutations' in plan && plan.mutations);
  await api.mutate(plan.mutations);
  rmSync(receiptPath('local-clubs'));
  const applied = structuredClone(state.live);
  const edits: [string,(faq: Doc) => void][] = [
    ['text', faq => { faq.richText[1].children[0].text = 'Edited by hand.'; }],
  ];
  for (const [label,edit] of edits) {
    state.live = structuredClone(applied);
    edit(state.live.pageBuilder[2]);
    const attempted = state.attempted;
    await assert.rejects(refresh(file,false,api),{code:'PAGE_INSERT_ANCHORS',message:/different content/},label);
    assert.equal(state.attempted,attempted,label);
  }
  // Regenerated keys and split spans are not a content change.
  state.live = structuredClone(applied);
  const block = state.live.pageBuilder[2].richText[1];
  block._key = 'regenerated';
  const [span] = block.children;
  block.children = [{...span,_key:'a',text:span.text.slice(0,3)},{...span,_key:'b',text:span.text.slice(3)},{...span,_key:'c',text:''}];
  const rerun = await refresh(file,false,api);
  assert.equal(rerun.status,'already_applied');
});

test('a nested block survives a JSON round trip and the receipt hash still matches', async t => {
  const file = workspace(t);
  const sponsor = {_key:'sponsor',_type:'textBlock',title:'Choosing a club',richText:[
    {_key:'p1',_type:'block',style:'normal',markDefs:[],children:[{_key:'s1',_type:'span',text:'Supported by ',marks:[]}]},
    {_key:'sp',_type:'sponsorPlacement',placement:{_type:'reference',_ref:'sponsor-1'},variant:'inline'},
  ]};
  const live = {...structuredClone(original),pageBuilder:[original.pageBuilder[0],{...sponsor,_key:'intro'},...original.pageBuilder.slice(2)]};
  const {api,state} = mockSanity(live,true);
  await refresh(file,false,api);
  const plan = await publish('/local-clubs',true,undefined,api);
  assert.ok('draftStatus' in plan);
  assert.equal(plan.draftStatus,'matches receipt');
  assert.ok('mutations' in plan && plan.mutations);
  const [,intro] = plan.mutations[1].patch.set.pageBuilder;
  assert.deepEqual(intro,live.pageBuilder[1]);
  assert.equal(state.attempted,1);
});

test('already_applied notices a change to only a link destination or only a table cell', () => {
  const body = 'See [the directory](https://example.com/clubs) for details.\n\n| Region | Clubs |\n| --- | --- |\n| North | 4 |';
  const [insert] = parsePageInserts([{after:'intro',before:'cta',type:'textBlock',title:'FAQ',body}]);
  const applied = planPageInserts(structuredClone(original),[insert]).pageBuilder;
  const live = (edit?: (faq: Doc) => void) => {
    const pageBuilder = JSON.parse(JSON.stringify(applied));
    edit?.(pageBuilder[2]);
    return {...structuredClone(original),pageBuilder};
  };
  assert.equal(planPageInserts(live(),[insert]).report.inserts[0].status,'already_applied');
  const link = (faq: Doc) => faq.richText.find((block: Doc) => block.markDefs?.length).markDefs[0];
  assert.equal(link(applied[2])?.customLink?.external,'https://example.com/clubs','fixture has a link mark');
  assert.throws(() => planPageInserts(live(faq => { link(faq).customLink.external = 'https://example.com/other'; }),[insert]),{code:'PAGE_INSERT_ANCHORS'});
  const table = (faq: Doc) => faq.richText.find((block: Doc) => block._type === 'table');
  assert.ok(table(applied[2]),'fixture has a table');
  assert.throws(() => planPageInserts(live(faq => { table(faq).rows[1].cells[1] = '5'; }),[insert]),{code:'PAGE_INSERT_ANCHORS'});
});
