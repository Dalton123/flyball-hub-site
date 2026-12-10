import test, {type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, existsSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { overlap } from '../src/overlap/command.js';
import { decide } from '../src/overlap/decisions.js';
import { overlapReceiptPath, recordStagedOverlap, requireStagedOverlap } from '../src/overlap/receipt.js';
import { loadQueryCache } from '../src/overlap/gsc.js';
import { livePages } from '../src/overlap/retrieval.js';
import { audit, scoreTopics, today } from '../src/planning/commands.js';
import { relationshipCriteria, topicQuestions, type Relationship } from '../src/planning/questions.js';
import { readDraft, validate } from '../src/content.js';
import { publish, stage } from '../src/operations.js';
import type { Doc, Sanity } from '../src/sanity.js';
import type { Jev } from '../src/planning/jev.js';

const bin = fileURLToPath(new URL('../bin/flyball.js', import.meta.url));
const jevModule = new URL('../src/planning/jev.ts', import.meta.url).href;
const example = fileURLToPath(new URL('./fixtures/example.md', import.meta.url));
const empty: Sanity = {async query<T>() {return [] as T;},async mutate() {assert.fail('Unexpected Sanity mutation');}};

function workspace(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(),'flyball-overlap-'));
  t.after(() => rmSync(dir,{recursive:true,force:true}));
  return {
    dir,
    write(name:string, value:string | object) {
      const file = join(dir,name);
      writeFileSync(file,typeof value === 'string' ? value : JSON.stringify(value));
      return file;
    },
  };
}

function cli(args: string[], pages: object[] = [], env: NodeJS.ProcessEnv = {}) {
  const stub = `globalThis.fetch = async (url) => {
    if (!String(url).startsWith('https://5dgblz32.api.sanity.io/')) throw new Error('Unexpected network call');
    return Response.json({result:${JSON.stringify(pages)}});
  };`;
  return spawnSync(process.execPath,['--import',`data:text/javascript,${encodeURIComponent(stub)}`,bin,...args],{
    encoding:'utf8',env:{...process.env,SANITY_API_READ_TOKEN:'test-token',...env},
  });
}

function setEnv(t: TestContext, key: string, value: string) {
  const previous = process.env[key];
  process.env[key] = value;
  t.after(() => { if (previous === undefined) delete process.env[key]; else process.env[key] = previous; });
}

function judgement(relationship: Relationship, probability: number, oneResult: number): Awaited<ReturnType<Jev>> {
  return {
    model:'jev-mock',
    answers:{
      relationship:{type:'choice',choice:relationship,probabilities:Object.fromEntries(Object.keys(relationshipCriteria).map(option => [option,option === relationship ? probability : (1 - probability) / 3]))},
      one_result:{type:'noul',noul:oneResult},
    },
    usage:{input_tokens:1,output_tokens:1},
  };
}

function readPages(...pages: object[]) {
  return {async query<T>(groq:string, _params?:Record<string,unknown>, drafts?:boolean) {
    assert.match(groq, /_id,_rev,_updatedAt/);
    assert.match(groq, /richText.*style == "h2"/);
    assert.ok(!drafts);
    return pages as T;
  }};
}

const treats = {
  _id:'treats',_type:'blog',title:'Best Dog Treats for Training: 6 UK Picks',
  seoTitle:'Best Dog Training Treats',slug:'/blog/best-dog-treats-uk',
  paragraphs:[['Find high-value training treats for puppies.']], headings:[['Dog training treats for recall']],
};
const otherTreats = {
  _id:'training-treats',_type:'blog',title:'Best Dog Training Treats UK',slug:'/blog/best-dog-training-treats-uk',
  paragraphs:[['Reward recall with high-value treats.']], headings:[['Treats for puppy training']],
};

test('two treats pages sharing dog training treats produce an INTENT_OVERLAP error and block stage',async t => {
  const ws = workspace(t);
  const gsc = ws.write('audit.json',{gsc_query_page_rows:[
    {keys:['dog training treats','https://www.flyballhub.com' + treats.slug],impressions:1450},
    {keys:['dog training treats','https://flyballhub.com' + otherTreats.slug + '/'],impressions:1416},
  ]});
  const file = ws.write('draft.md',`---\ntitle: ${JSON.stringify(otherTreats.title)}\ntarget_slug: ${otherTreats.slug}\nfields: [richText]\nprimary_query: dog training treats\n---\nReward recall with high-value treats.\n\n## Treats for puppy training\n`);
  let calls = 0;
  const result = await overlap({file,gsc,receipt:ws.dir},{
    api:readPages(treats,otherTreats),
    ask:async (state, questions) => {
      calls++;
      assert.deepEqual(Object.keys(questions),['relationship','one_result']);
      assert.match(JSON.stringify(state), /Treats for puppy training/);
      assert.match(JSON.stringify(state), /Find high-value training treats/);
      assert.match(JSON.stringify(state), /Dog training treats for recall/);
      assert.match(JSON.stringify(state), /dog training treats/);
      return judgement('same_intent',.95,.5);
    },
  });
  assert.equal(calls,1);
  assert.equal(result.notices[0].code,'INTENT_OVERLAP');
  assert.equal(result.notices[0].severity,'error');
  assert.match(result.notices[0].next,/Refresh \/blog\/best-dog-treats-uk/);
  const cliRun = cli(['overlap',file,'--gsc',gsc,'--receipt',ws.dir,'--json'],[treats,otherTreats]);
  assert.equal(cliRun.status,1,cliRun.stderr);
  assert.equal(JSON.parse(cliRun.stdout).code,'INTENT_OVERLAP');

  const newFile = ws.write('new.md',readFileSync(example,'utf8').replace('Synthetic example','Best Dog Training Treats UK').replace('---\n','---\nprimary_query: dog training treats\n'));
  await overlap({file:newFile,gsc,receipt:ws.dir},{api:readPages(treats),ask:async()=>judgement('same_intent',.95,.5)});
  await assert.rejects(stage(newFile,true,undefined,{receipt:ws.dir}),{code:'INTENT_OVERLAP'});
  setEnv(t,'FLYBALL_ALLOW_NO_OVERLAP','1');
  await assert.rejects(stage(newFile,true,undefined,{receipt:ws.dir,noOverlapReceipt:true,reason:'Test reason'}),{code:'INTENT_OVERLAP'});
});

test('a refresh ignores its own live document, including the matching GSC row',async t => {
  const ws = workspace(t);
  const file = ws.write('refresh.md','---\nsanity_id: training-treats\nfields: [richText]\ntitle: Best Dog Training Treats UK\nprimary_query: dog training treats\n---\n## Puppy training\n\nChoose a reward.\n');
  const gsc = ws.write('gsc.json',{rows:[{keys:['dog training treats','https://flyballhub.com' + otherTreats.slug],impressions:200}]});
  const result = await overlap({file,gsc,receipt:ws.dir},{api:readPages(otherTreats),ask:async()=>assert.fail('Self-match called Jev')});
  assert.deepEqual(result.notices,[]);
  assert.deepEqual(result.data.judgements,[]);
});

test('each of three Crufts slots sees the other two overlapping slots and CLI returns review status',async t => {
  const ws = workspace(t);
  const titles = ['Crufts 2027 flyball schedule','Crufts 2027 flyball spectator guide','Crufts 2027 flyball teams'];
  const plan = ws.write('plan.json',{weeks:[{slots:titles.map((title,index)=>({title,date:`2027-01-2${index}`}))}]});
  const gsc = ws.write('rows.json',{rows:[]});
  for (const [index,title] of titles.entries()) {
    const file = ws.write(`crufts-${index}.md`,`---\ntitle: ${title}\nprimary_query: crufts flyball\n---\n## Crufts flyball\n\nSee the schedule and teams.\n`);
    const result = await overlap({file,plan,gsc,receipt:ws.dir},{
      api:empty,ask:async()=>judgement('overlapping',.84,.51),
    });
    assert.deepEqual(result.data.judgements!.map(j=>j.rival.title).sort(),titles.filter(other=>other !== title).sort());
    assert.deepEqual(result.notices.map(notice=>notice.code),['INTENT_OVERLAP_REVIEW','INTENT_OVERLAP_REVIEW']);
    const cliRun = cli(['overlap',file,'--plan',plan,'--gsc',gsc,'--receipt',ws.dir,'--json']);
    assert.equal(cliRun.status,2,cliRun.stderr);
    assert.equal(JSON.parse(cliRun.stdout).warnings.length,2);
  }
});

test('identical draft bytes reuse the model receipt and an edit creates a new receipt',async t => {
  const ws = workspace(t);
  const body = '---\ntitle: Best Dog Treats for Training\nprimary_query: dog training treats\n---\n## Treats\n\nReward the dog.\n';
  const file = ws.write('draft.md',body);
  const gsc = ws.write('rows.json',{rows:[]});
  let calls = 0;
  const deps = {api:readPages(otherTreats),ask:async()=>{calls++;return judgement('complementary',.9,.1);}};
  const input = {file,gsc,receipt:ws.dir};
  const first = await overlap(input,deps);
  assert.equal(first.notices[0].code,'LINK_SUGGESTED');
  assert.equal(JSON.parse(readFileSync(first.data.receipt!,'utf8')).model,'jev-mock');
  const again = await overlap(input,{api:readPages(otherTreats),ask:async()=>assert.fail('Cached receipt called Jev')});
  assert.equal(again.data.cached,true);
  assert.equal(again.data.receipt,first.data.receipt);
  ws.write('draft.md',body + '\nAdd a second example.');
  const changed = await overlap(input,deps);
  assert.equal(changed.data.cached,false);
  assert.notEqual(changed.data.receipt,first.data.receipt);
  assert.equal(calls,2);
});

test('stage refuses an unchecked draft before Sanity and accepts the explicit missing-receipt override',async t => {
  const ws = workspace(t);
  const file = ws.write('draft.md',readFileSync(example,'utf8'));
  const api: Sanity = {query:async()=>assert.fail('Unchecked stage read Sanity'),mutate:async()=>assert.fail('Unchecked stage mutated Sanity')};
  await assert.rejects(stage(file,false,api,{receipt:ws.dir}),{code:'OVERLAP_RECEIPT_REQUIRED'});
  const cliRun = spawnSync(process.execPath,[bin,'stage',file,'--dry-run','--receipt',ws.dir,'--json'],{encoding:'utf8'});
  assert.equal(cliRun.status,1,cliRun.stderr);
  const output = JSON.parse(cliRun.stdout);
  assert.equal(output.code,'OVERLAP_RECEIPT_REQUIRED');
  assert.match(output.next[0],/overlap <file>/);
  const args = ['stage',file,'--dry-run','--receipt',ws.dir,'--json','--no-overlap-receipt'];
  for (const [env,extras] of [
    [{FLYBALL_ALLOW_NO_OVERLAP:'0'},['--reason','Recovery test']],
    [{FLYBALL_ALLOW_NO_OVERLAP:'1'},[]],
    [{FLYBALL_ALLOW_NO_OVERLAP:'1'},['--reason','  ']],
  ] as const) {
    const denied = cli([...args,...extras],[],env);
    assert.equal(denied.status,1,denied.stderr);
    const data = JSON.parse(denied.stdout);
    assert.equal(data.code,'OVERLAP_BYPASS_DENIED');
    assert.doesNotMatch(data.next.join(' '),/--no-overlap-receipt/);
  }
  const allowed = cli([...args,'--reason','Recovery test'],[],{FLYBALL_ALLOW_NO_OVERLAP:'1'});
  assert.equal(allowed.status,0,allowed.stderr);
  assert.deepEqual(JSON.parse(allowed.stdout).data.overlapReceiptOverride,{reason:'Recovery test'});
});

test('a receipt permits stage and publish dry-run, but draft edits and Studio edits fail their respective gates',async t => {
  const ws = workspace(t);
  const source = readFileSync(example,'utf8');
  const file = ws.write('draft.md',source);
  const opts = {receipt:ws.dir};
  let staged: Doc | undefined;
  const api: Sanity = {
    async query<T>(groq:string) { return (groq.includes('slug.current in') ? [staged] : groq.includes('[0]') ? null : []) as T; },
    async mutate(mutations) {
      staged = {...(mutations[0] as {create:Doc}).create,_rev:'rev1'};
      return {};
    },
  };
  await overlap({file,...opts,gsc:ws.write('gsc.json',{rows:[]})},{api:empty,ask:async()=>assert.fail('No rivals')});
  await stage(file,false,api,opts);
  assert.equal((await publish('synthetic-example',true,undefined,api,opts)).dryRun,true);
  staged!.title = 'Rewritten in Studio';
  await assert.rejects(publish('synthetic-example',true,undefined,api,opts),{code:'OVERLAP_RECEIPT_REQUIRED'});
  ws.write('draft.md',source + '\nNew wording.');
  await assert.rejects(stage(file,false,api,opts),{code:'OVERLAP_RECEIPT_REQUIRED'});
});

test('site mode ranks canonical live pairs by common impressions and skips Jev',async t => {
  const ws = workspace(t);
  const gsc = ws.write('audit.json',{rows:[
    {keys:['dog training treats',treats.slug],impressions:12},
    {keys:['dog training treats',treats.slug + '/'],impressions:5},
    {keys:['dog training treats',otherTreats.slug],impressions:20},
    {keys:['dog training treats','/retired-page'],impressions:100},
    {keys:['dog training treats','/'],impressions:4},
    {keys:['puppy training treats',treats.slug],impressions:6},
    {keys:['puppy training treats',otherTreats.slug],impressions:5},
  ]});
  const result = await overlap({site:true,gsc},{
    api:readPages(treats,otherTreats), readSite:async()=>[treats.slug,otherTreats.slug,'/'],
    ask:async()=>assert.fail('Site reporting called Jev'),
  });
  assert.deepEqual(result.data.pairs?.map(pair=>pair.sharedImpressions),[22,4,4]);
  assert.equal(result.data.pairs?.[0].queries.length,2);
  const legacy = ws.write('legacy.json',{results:[]});
  await assert.rejects(overlap({site:true,gsc:legacy},{api:empty}),{code:'OVERLAP_GSC_REQUIRED'});
});

test('uses the newest complete dated audit in the configured directory',t => {
  const ws = workspace(t);
  const before = process.env.FLYBALL_GSC_AUDIT_DIR;
  process.env.FLYBALL_GSC_AUDIT_DIR = ws.dir;
  t.after(() => { if (before === undefined) delete process.env.FLYBALL_GSC_AUDIT_DIR; else process.env.FLYBALL_GSC_AUDIT_DIR = before; });
  ws.write('audit-2026-11-01.json',{gsc_query_page_rows:[]});
  const newer = ws.write('audit-2026-12-01.json',{gsc_query_page_rows:[{keys:['dog training treats',treats.slug],impressions:100}]});
  ws.write('audit-2026-12-10.partial.json',{gsc_query_page_rows:[]});
  assert.equal(loadQueryCache().file,newer);
  assert.equal(loadQueryCache().rows[0].impressions,100);
});

test('plan scoring supplies concrete retrieved rivals to the duplicate question',async t => {
  const ws = workspace(t);
  const gsc = ws.write('audit.json',{rows:[{keys:['dog training treats',treats.slug],impressions:42}]});
  const answer:Jev = async (state,questions) => {
    assert.ok(questions.duplicate);
    const evidence = JSON.stringify(state);
    assert.match(evidence,/best-dog-treats-uk/);
    assert.match(evidence,/"impressions":42/);
    assert.doesNotMatch(evidence,/unknown if absent/);
    return {
      model:'mock',usage:{input_tokens:1,output_tokens:1},
      answers:Object.fromEntries(Object.entries(topicQuestions).map(([key,question])=>[key,question.type === 'score' ? {type:'score',score:2} : {type:'noul',noul:.9}])),
    };
  };
  const result = await scoreTopics([{title:'Treats for recall',primary_query:'dog training treats'}],'2027-01-01',answer,
    {gsc,readPages:() => livePages(readPages(treats))});
  assert.equal(result[0].jev.bump,'ineligible');
});

test('only Choice decides the outcome while Noul remains supporting evidence',() => {
  const rival = {id:'test',title:'Test page',sources:[],h2s:[],sharedTokens:[],sharedQueries:[],similarity:.5};
  for (const [choice,p,n,expected] of [
    ['same_intent',.7,.9,'INTENT_OVERLAP_REVIEW'],
    ['same_intent',.99,.5,'INTENT_OVERLAP'],
    ['distinct',.95,.92,undefined],
    ['distinct',.95,.1,undefined],
  ] as const) {
    assert.equal(decide({rival,...judgement(choice,p,n)})?.code,expected);
  }
});

test('richText refresh validation keeps the H2 and guide checks while SEO-only validation skips the body',async () => {
  const data = {target_slug:'guide',title:'The Complete Guide to Flyball',fields:['title','richText']};
  const short = await validate(data,'A short article without a heading.',empty);
  assert.deepEqual(short.issues.filter(i=>i.severity === 'ERROR').map(i=>i.rule),['WORD_COUNT','HEADINGS']);
  const seoOnly = await validate({...data,fields:['title']},'No H2.',empty);
  assert.equal(seoOnly.valid,true);
});

test('help and offline validation expose the overlap contract without calling Sanity or Jev',t => {
  const ws = workspace(t);
  const file = ws.write('draft.md',readFileSync(example,'utf8').replace('---\n','---\nprimary_query: dog training treats\n'));
  const gsc = ws.write('rows.json',{rows:[{keys:['puppy dog training treats',treats.slug],impressions:12}]});
  const help = spawnSync(process.execPath,[bin,'help','--json'],{encoding:'utf8'});
  const manifest = JSON.parse(help.stdout).data.commands;
  const command = manifest.find((entry: {command:string}) => entry.command === 'overlap');
  assert.ok(command.errorCodes.includes('INTENT_OVERLAP'));
  assert.match(command.fixes.INTENT_OVERLAP,/Refresh/);
  assert.ok(command.inputs.includes('GSC audit cache'));

  const run = spawnSync(process.execPath,[bin,'validate',file,'--gsc',gsc,'--receipt',ws.dir,'--json'],{encoding:'utf8'});
  assert.equal(run.status,1,run.stderr);
  const result = JSON.parse(run.stdout);
  assert.equal(result.code,'OVERLAP_RECEIPT_REQUIRED');
  assert.equal(result.warnings[0].code,'POSSIBLE_OVERLAP');
  assert.match(result.warnings[0].message,/best-dog-treats-uk/);
});

test('without GSC rows overlap retires a passing receipt first and keeps a blocking one',async t => {
  const ws = workspace(t);
  const file = ws.write('draft.md',readFileSync(example,'utf8').replace('Synthetic example','Best Dog Training Treats'));
  const legacy = ws.write('legacy.json',{results:[]});
  const current = ws.write('current.json',{gsc_query_page_rows:[]});
  const receipt = overlapReceiptPath(readDraft(file).contentHash,ws.dir);
  const statuses:boolean[] = [];
  const answer = (relationship: Relationship, probability: number, oneResult: number) => async (state:unknown) => {
    statuses.push((state as {gsc_available:boolean}).gsc_available);
    return judgement(relationship,probability,oneResult);
  };
  const distinct = {api:readPages(otherTreats),ask:answer('distinct',.90,.10)};
  const input = {file,receipt:ws.dir};
  const missing = await overlap({...input,gsc:legacy},distinct);
  assert.equal(missing.data.receipt,null);
  assert.equal(existsSync(receipt),false);
  assert.equal(missing.notices[0].code,'OVERLAP_GSC_UNAVAILABLE');
  assert.match(missing.notices[0].next,/Run audit first/);

  // A passing receipt is removed before the run, so neither a clear rerun nor a Jev
  // failure part-way through can leave an approval the run didn't confirm.
  assert.equal((await overlap({...input,gsc:current},distinct)).data.receipt,receipt);
  const unavailableAgain = await overlap({...input,gsc:legacy},distinct);
  assert.equal(unavailableAgain.data.receipt,null);
  assert.equal(existsSync(receipt),false,'a passing receipt is retired without GSC rows');
  await assert.rejects(stage(file,true,empty,{receipt:ws.dir}),{code:'OVERLAP_RECEIPT_REQUIRED'});
  assert.equal((await overlap({...input,gsc:current},distinct)).data.receipt,receipt);
  await assert.rejects(overlap({...input,gsc:legacy},{api:readPages(otherTreats),ask:async () => { throw new Error('timeout'); }}),{code:'OVERLAP_JEV_FAILED'});
  assert.equal(existsSync(receipt),false,'a failed run without GSC rows leaves no approval');
  await assert.rejects(stage(file,true,empty,{receipt:ws.dir}),{code:'OVERLAP_RECEIPT_REQUIRED'});

  // A blocking receipt is kept, so the block can't turn into an overridable missing receipt.
  const sameIntent = {api:readPages(otherTreats),ask:answer('same_intent',.95,.95)};
  assert.equal((await overlap({...input,gsc:current},sameIntent)).data.receipt,receipt);
  await assert.rejects(stage(file,true,empty,{receipt:ws.dir}),{code:'INTENT_OVERLAP'});
  const blockedRerun = await overlap({...input,gsc:legacy},sameIntent);
  assert.ok(blockedRerun.notices.some(notice => notice.code === 'INTENT_OVERLAP'));
  assert.equal(existsSync(receipt),true,'a blocking receipt survives a run without GSC rows');
  await assert.rejects(stage(file,true,empty,{receipt:ws.dir}),{code:'INTENT_OVERLAP'});
  setEnv(t,'FLYBALL_ALLOW_NO_OVERLAP','1');
  await assert.rejects(stage(file,true,empty,{receipt:ws.dir,noOverlapReceipt:true,reason:'Recovery approval'}),{code:'INTENT_OVERLAP'},
    'the override cannot clear a kept blocking receipt');

  const missingFile = await overlap({...input,gsc:join(ws.dir,'missing.json')},distinct);
  assert.equal(missingFile.notices.at(-1)?.code,'OVERLAP_GSC_UNAVAILABLE');
  assert.deepEqual(statuses,[false,true,false,true,true,false,false]);
});

test('a receipt is replaced after seven days and is refused by stage while expired',async t => {
  const ws = workspace(t);
  const file = ws.write('draft.md',readFileSync(example,'utf8').replace('Synthetic example','Best Dog Training Treats'));
  const gsc = ws.write('gsc.json',{rows:[]});
  const input = {file,gsc,receipt:ws.dir};
  let calls = 0;
  const deps = {api:readPages(otherTreats),ask:async()=>{calls++;return judgement('distinct',.90,.10);}};
  const first = await overlap(input,deps);
  const receiptFile = first.data.receipt!;
  const receipt = JSON.parse(readFileSync(receiptFile,'utf8'));
  receipt.checkedAt = new Date(Date.now() - 8 * 86_400_000).toISOString();
  writeFileSync(receiptFile,JSON.stringify(receipt));
  await assert.rejects(stage(file,true,empty,{receipt:ws.dir}),{code:'OVERLAP_RECEIPT_REQUIRED'});
  const rerun = await overlap(input,deps);
  assert.equal(rerun.data.cached,false);
  assert.equal(rerun.data.receipt,receiptFile);
  assert.equal(calls,2);
  assert.notEqual(JSON.parse(readFileSync(receiptFile,'utf8')).checkedAt,receipt.checkedAt);
  assert.equal((await stage(file,true,empty,{receipt:ws.dir})).dryRun,true);
});

test('new rivals and revisions invalidate a receipt while identical evidence reuses it',async t => {
  const ws = workspace(t);
  const file = ws.write('draft.md',readFileSync(example,'utf8').replace('Synthetic example','Best Dog Training Treats'));
  const gsc = ws.write('gsc.json',{rows:[]});
  const input = {file,gsc,receipt:ws.dir};
  const original = {...otherTreats,_rev:'r1',_updatedAt:'2026-12-06T12:00:00Z'};
  let calls = 0;
  const ask:Jev = async()=>{calls++;return judgement('distinct',.90,.10);};
  const first = await overlap(input,{api:readPages(original),ask});
  assert.equal((await overlap(input,{api:readPages(original),ask})).data.cached,true);
  const oldFingerprint = JSON.parse(readFileSync(first.data.receipt!,'utf8')).rivalFingerprint;
  assert.match(oldFingerprint,/^[a-f0-9]{64}$/);
  const revised = {...original,_rev:'r2',_updatedAt:'2026-12-06T12:01:00Z'};
  assert.equal((await overlap(input,{api:readPages(revised),ask})).data.cached,false);
  assert.notEqual(JSON.parse(readFileSync(first.data.receipt!,'utf8')).rivalFingerprint,oldFingerprint);
  const expanded = await overlap(input,{api:readPages(revised,treats),ask});
  assert.equal(expanded.data.cached,false);
  assert.equal(expanded.data.judgements!.length,2);
  assert.equal(calls,4);
  assert.equal((await overlap(input,{api:readPages(treats,revised),ask})).data.cached,true);
  await assert.rejects(overlap(input,{api:readPages({...treats,_rev:'new revision'},revised),ask:async()=>{
    throw new Error('model unavailable during recheck');
  }}),{code:'OVERLAP_JEV_FAILED'});
  await assert.rejects(stage(file,true,empty,{receipt:ws.dir}),{code:'OVERLAP_RECEIPT_REQUIRED'});
});

test('plan self-exclusion resolves symlinks and uses date plus draft field when a draft has moved',async t => {
  const ws = workspace(t);
  const file = ws.write('current.md','---\ntitle: Crufts 2027 flyball spectator guide\ndraft: drafts/previous.md\nslot_date: 2027-01-28\nprimary_query: crufts flyball\n---\n## How to watch\n');
  const alias = join(ws.dir,'symlink.md');
  symlinkSync(file,alias);
  const gsc = ws.write('gsc.json',{rows:[]});
  const plan = ws.write('plan.json',{slots:[
    {title:'Crufts 2027 flyball schedule',date:'2027-01-20',draft:'symlink.md'},
    {title:'Crufts 2027 flyball guidance',date:'2027-01-28',draft:'drafts/previous.md'},
    {title:'Crufts 2027 flyball teams',date:'2027-01-28',draft:'drafts/other.md'},
  ]});
  const result = await overlap({file,gsc,plan,receipt:ws.dir},{api:empty,ask:async()=>judgement('distinct',.90,.10)});
  assert.deepEqual(result.data.judgements?.map(j=>j.rival.title),['Crufts 2027 flyball teams']);
});

test('a failed Jev request never yields a distinct verdict or a partial receipt',async t => {
  const ws = workspace(t);
  const file = ws.write('draft.md',readFileSync(example,'utf8').replace('Synthetic example','Best Dog Training Treats'));
  const gsc = ws.write('gsc.json',{rows:[]});
  let calls = 0;
  await assert.rejects(overlap({file,gsc,receipt:ws.dir},{api:readPages(otherTreats,treats),ask:async()=>{
    if (++calls === 2) throw new Error('mock upstream outage');
    return judgement('distinct',.90,.10);
  }}), {code:'OVERLAP_JEV_FAILED',message:/mock upstream outage/});
  assert.equal(calls,2);
  assert.equal(existsSync(overlapReceiptPath(readDraft(file).contentHash,ws.dir)),false);
  await assert.rejects(stage(file,true,empty,{receipt:ws.dir}),{code:'OVERLAP_RECEIPT_REQUIRED'});
});

test('an inconsistent Choice or malformed Noul fails the check and writes no receipt',async t => {
  const ws = workspace(t);
  const file = ws.write('draft.md',readFileSync(example,'utf8').replace('Synthetic example','Best Dog Training Treats'));
  const gsc = ws.write('gsc.json',{rows:[]});
  const badChoice = judgement('distinct',.90,.10);
  badChoice.answers.relationship.probabilities!.same_intent = .99;
  for (const badAnswers of [badChoice, judgement('distinct',.90,1.2)]) {
    await assert.rejects(overlap({file,gsc,receipt:ws.dir},{api:readPages(otherTreats),ask:async()=>badAnswers}),{code:'OVERLAP_JEV_FAILED'});
  }
  assert.equal(existsSync(overlapReceiptPath(readDraft(file).contentHash,ws.dir)),false);
});

test('Jev enforces zero and rejects invalid caps before any attempt to fetch',t => {
  const ws = workspace(t);
  const script = `
    let requests = 0;
    globalThis.fetch = async () => { requests++; throw new Error('fetch must not be called'); };
    const {jev} = await import(${JSON.stringify(jevModule)});
    let error;
    try { await jev({}, {one_result:{type:'noul',instructions:'Fixture'}}); }
    catch (failure) { error = failure.message; }
    console.log(JSON.stringify({requests,error}));
  `;
  for (const [cap,message] of [['0',/exceed the configured run cap/],['invalid',/Invalid Jev spend cap/]] as const) {
    const run = spawnSync(process.execPath,['--import','tsx','--input-type=module','--eval',script],{
      encoding:'utf8',env:{...process.env,FLYBALL_JEV_SPEND_CAP:cap,FLYBALL_JEV_LEDGER:join(ws.dir,'ledger.json'),TYPESAFE_API_KEY:'fixture'},
    });
    assert.equal(run.status,0,run.stderr);
    const result = JSON.parse(run.stdout);
    assert.equal(result.requests,0);
    assert.match(result.error,message);
  }
});

test('Jev receives bounded headings, descriptions and shared query evidence',async t => {
  const ws = workspace(t);
  const longHeading = 'Training '.repeat(25).trim();
  const file = ws.write('draft.md',`---\ntitle: Training treats\nprimary_query: dog training treats\ndescription: ${'x'.repeat(450)}\n---\n${Array.from({length:23},()=>`## ${longHeading}`).join('\n\n')}\n`);
  const gsc = ws.write('gsc.json',{rows:Array.from({length:25},(_,index)=>({
    keys:[`dog training treats ${index}`,treats.slug],impressions:index + 1,
  }))});
  const api = readPages({...treats,description:'y'.repeat(450),headings:Array.from({length:25},()=>[longHeading])});
  const result = await overlap({file,gsc,receipt:ws.dir},{api,ask:async(state:any)=>{
    for (const page of [state.candidate,state.rival]) {
      assert.equal(page.description.length,300);
      assert.equal(page.h2s.length,20);
      assert.ok(page.h2s.every((h2:string)=>h2.length === 120));
    }
    assert.equal(state.shared_queries.length,20);
    assert.equal(state.shared_queries[0].impressions,25);
    return judgement('distinct',.90,.10);
  }});
  assert.equal(result.data.judgements?.[0].rival.sharedQueries.length,25);
});

test('audit saves query/page rows to its returned dated cache and overlap can read them',async t => {
  const ws = workspace(t);
  setEnv(t,'FLYBALL_CONTENT_DIR',ws.dir);
  const row = {keys:['dog training treats',treats.slug],impressions:42,clicks:1,position:12};
  const result = await audit({
    readSite:async()=>[treats.slug],
    readGsc:()=>({start:'2026-09-08',end:'2026-12-06',rows:[{...row,keys:[treats.slug]}],query_page_rows:[row]}),
    api:{async query<T>() {return [{...treats,slug:{current:treats.slug}}] as T;}},
    ask:async(_state,questions)=>({
      model:'mock',usage:{input_tokens:0,output_tokens:0},
      answers:Object.fromEntries(Object.entries(questions).map(([key,question])=>[key,question.type === 'score' ? {type:'score',score:2} : {type:'noul',noul:.1}])),
    }),
    readLedger:()=>({requests:0,input_tokens:0,output_tokens:0,cost_usd:0}),
  });
  assert.equal(result.queryPageRows,1);
  assert.equal(result.output,join(ws.dir,'pipeline',`audit-${today()}.json`));
  assert.deepEqual(JSON.parse(readFileSync(result.output,'utf8')).gsc_query_page_rows,[row]);
  assert.equal(loadQueryCache(result.output).rows[0].impressions,42);
});

test('publish preview requires an authorised override for an unchecked staged document and records the reason',async t => {
  const ws = workspace(t);
  const draft = {_id:'drafts.blog-x',_rev:'r1',_type:'blog',title:'Draft article',slug:{current:'/blog/x'}};
  const api: Sanity = {...empty,async query<T>(groq:string) {
    return (groq.includes('slug.current in') ? [draft] : null) as T;
  }};
  const options = {receipt:ws.dir,noOverlapReceipt:true,reason:'Recovery approval'};
  setEnv(t,'FLYBALL_ALLOW_NO_OVERLAP','0');
  await assert.rejects(publish('x',true,undefined,api,options),{code:'OVERLAP_BYPASS_DENIED'});
  process.env.FLYBALL_ALLOW_NO_OVERLAP = '1';
  await assert.rejects(publish('x',true,undefined,api,{...options,reason:undefined}),{code:'OVERLAP_BYPASS_DENIED'});
  const result = await publish('x',true,undefined,api,options);
  assert.ok('overlapReceiptOverride' in result);
  assert.deepEqual(result.overlapReceiptOverride,{reason:'Recovery approval'});
});

test('a corrupt receipt fails stage with its path and is replaced by an overlap run with GSC rows',async t => {
  const ws = workspace(t);
  const file = ws.write('draft.md',readFileSync(example,'utf8').replace('Synthetic example','Best Dog Training Treats'));
  const current = ws.write('current.json',{gsc_query_page_rows:[]});
  const legacy = ws.write('legacy.json',{results:[]});
  const receipt = overlapReceiptPath(readDraft(file).contentHash,ws.dir);
  const deps = {api:readPages(otherTreats),ask:async () => judgement('distinct',.90,.10)};
  assert.equal((await overlap({file,receipt:ws.dir,gsc:current},deps)).data.receipt,receipt);
  const valid = JSON.parse(readFileSync(receipt,'utf8'));
  const corrupt = ['{not json',JSON.stringify({...valid,judgements:valid.judgements.map((j: object) => ({...j,answers:{}}))})];
  for (const content of corrupt) {
    writeFileSync(receipt,content);
    await assert.rejects(stage(file,true,empty,{receipt:ws.dir}),(error:{code:string;message:string;next:string}) =>
      error.code === 'OVERLAP_RECEIPT_INVALID' && error.message.includes(receipt) && /replaces the receipt/.test(error.next) && /stage <file> again/.test(error.next));
    const outage = await overlap({file,receipt:ws.dir,gsc:legacy},deps);
    assert.equal(outage.notices.at(-1)?.code,'OVERLAP_GSC_UNAVAILABLE');
    assert.equal(readFileSync(receipt,'utf8'),content,'a run without GSC rows leaves a corrupt receipt in place');
    const ready = await overlap({file,receipt:ws.dir,gsc:current},deps);
    assert.equal(ready.data.receipt,receipt);
    assert.equal(JSON.parse(readFileSync(receipt,'utf8')).version,2);
  }
});

test('restaging replaces a corrupt staged binding',async t => {
  const ws = workspace(t);
  const file = ws.write('draft.md',readFileSync(example,'utf8').replace('Synthetic example','Best Dog Training Treats'));
  const current = ws.write('current.json',{gsc_query_page_rows:[]});
  const {contentHash} = readDraft(file);
  await overlap({file,receipt:ws.dir,gsc:current},{api:readPages(otherTreats),ask:async () => judgement('distinct',.90,.10)});
  const doc = {_id:'drafts.blog-x',_type:'blog',title:'Draft article',slug:{current:'/blog/x'}};
  recordStagedOverlap(doc,contentHash,ws.dir);
  const [binding] = readdirSync(join(ws.dir,'staged')).map(name => join(ws.dir,'staged',name));
  writeFileSync(binding,'{not json');
  assert.throws(() => requireStagedOverlap(doc,ws.dir),{code:'OVERLAP_RECEIPT_INVALID'});
  recordStagedOverlap(doc,contentHash,ws.dir);
  assert.equal(requireStagedOverlap(doc,ws.dir)?.contentHash,contentHash);
});
