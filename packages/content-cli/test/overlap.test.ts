import test, {type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { overlap } from '../src/overlap/command.js';
import { decide } from '../src/overlap/decisions.js';
import { loadQueryCache } from '../src/overlap/gsc.js';
import { livePages } from '../src/overlap/retrieval.js';
import { scoreTopics } from '../src/planning/commands.js';
import { topicQuestions, type Relationship } from '../src/planning/questions.js';
import { validate } from '../src/content.js';
import { publish, stage } from '../src/operations.js';
import type { Doc, Sanity } from '../src/sanity.js';
import type { Jev } from '../src/planning/jev.js';

const bin = fileURLToPath(new URL('../bin/flyball.js', import.meta.url));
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

function judgement(relationship: Relationship, probability: number, oneResult: number): Awaited<ReturnType<Jev>> {
  return {
    model:'jev-mock',
    answers:{
      relationship:{type:'choice',choice:relationship,probabilities:{[relationship]:probability}},
      one_result:{type:'noul',noul:oneResult},
    },
    usage:{input_tokens:1,output_tokens:1},
  };
}

function readPages(...pages: object[]) {
  return {async query<T>(groq:string, _params?:Record<string,unknown>, drafts?:boolean) {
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
      return judgement('same_intent',.91,.92);
    },
  });
  assert.equal(calls,1);
  assert.equal(result.notices[0].code,'INTENT_OVERLAP');
  assert.equal(result.notices[0].severity,'error');
  assert.match(result.notices[0].next,/Refresh \/blog\/best-dog-treats-uk/);
  const cliRun = spawnSync(process.execPath,[bin,'overlap',file,'--receipt',ws.dir,'--json'],{encoding:'utf8'});
  assert.equal(cliRun.status,1,cliRun.stderr);
  assert.equal(JSON.parse(cliRun.stdout).code,'INTENT_OVERLAP');

  const newFile = ws.write('new.md',readFileSync(example,'utf8').replace('Synthetic example','Best Dog Training Treats UK').replace('---\n','---\nprimary_query: dog training treats\n'));
  await overlap({file:newFile,gsc,receipt:ws.dir},{api:readPages(treats),ask:async()=>judgement('same_intent',.9,.9)});
  await assert.rejects(stage(newFile,true,undefined,{receipt:ws.dir,noOverlapReceipt:true}),{code:'INTENT_OVERLAP'});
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
    const cliRun = spawnSync(process.execPath,[bin,'overlap',file,'--receipt',ws.dir,'--json'],{encoding:'utf8'});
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
  const again = await overlap(input,{api:{query:async()=>assert.fail('Cached receipt read Sanity')},ask:async()=>assert.fail('Cached receipt called Jev')});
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
  assert.equal((await stage(file,true,api,{receipt:ws.dir,noOverlapReceipt:true})).dryRun,true);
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

test('Choice and Noul borderline or conflicting judgements are reviewable',() => {
  const rival = {id:'test',title:'Test page',sources:[],h2s:[],sharedTokens:[],sharedQueries:[],similarity:.5};
  for (const [choice,p,n,expected] of [
    ['same_intent',.7,.9,'INTENT_OVERLAP_REVIEW'],
    ['same_intent',.99,.7,'INTENT_OVERLAP_REVIEW'],
    ['distinct',.95,.92,'INTENT_OVERLAP_REVIEW'],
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
