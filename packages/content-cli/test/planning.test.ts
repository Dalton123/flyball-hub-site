import test from 'node:test';
import assert from 'node:assert/strict';
import {bumpDecision,verdict,topicQuestions} from '../src/planning/questions.js';
import {calculateTopic} from '../src/planning/jev.js';
import {scoreTopics} from '../src/planning/commands.js';
import type {Jev,Result} from '../src/planning/jev.js';
const answers=Object.fromEntries(Object.entries(topicQuestions).map(([key,q])=>[key,q.type==='score'?{type:'score',score:2,probabilities:{'0':0,'1':0,'2':1}}:{type:'noul',noul:key==='duplicate'?0.1:0.9}]));
const noRivals={readPages:async()=>[],readCache:()=>({rows:[],available:false})};
const mock:Jev=async()=>({model:'mock',answers,usage:{input_tokens:5,output_tokens:1}});
test('all 27 bump truth table rows including uncertain cases',()=>{for(const d of ['yes','no','uncertain'] as const)for(const o of ['yes','no','uncertain'] as const)for(const dup of ['yes','no','uncertain'] as const){const expected=dup==='yes'?'ineligible':dup==='uncertain'?'review':d==='no'||o==='no'?'ineligible':d==='uncertain'||o==='uncertain'?'review':'eligible';assert.equal(bumpDecision(d,o,dup),expected,`${d}/${o}/${dup}`)}});
test('Noul threshold boundaries hold for review',()=>{assert.equal(verdict(.3),'uncertain');assert.equal(verdict(.7),'uncertain');assert.throws(()=>verdict(NaN));});
test('weighted scores and event bonus are applied to mocked results',async()=>{const r=await mock({},topicQuestions);assert.equal(calculateTopic(r,1).score,11);assert.equal(calculateTopic(r,.4).bump,'eligible');const scored=await scoreTopics([{title:'Example',event_id:null}], '2027-01-01',mock,noRivals);assert.equal(scored[0].jev.score,10);});
test('missing score is an error',async()=>{const r=await mock({},topicQuestions);const broken:Result={...r,answers:{...r.answers}};delete broken.answers.seo;assert.throws(()=>calculateTopic(broken,0),/Missing score/)});

test('bump enforces protected slots and records a reviewed swap',async()=>{
 const {mkdtempSync,mkdirSync,writeFileSync,readFileSync,rmSync}=await import('node:fs');
 const {tmpdir}=await import('node:os');const {join}=await import('node:path');
 const {plan}=await import('../src/planning/commands.js');const dir=mkdtempSync(join(tmpdir(),'flyball-plan-'));const old=process.env.FLYBALL_CONTENT_DIR;
 try { process.env.FLYBALL_CONTENT_DIR=dir;mkdirSync(join(dir,'pipeline'));const path=join(dir,'pipeline','plan.json');writeFileSync(path,JSON.stringify({weeks:[{slots:[{date:'2027-01-05',title:'Evergreen',type:'evergreen',draft:'old.md',draft_review:{decision:'approve'}},{date:'2027-01-07',title:'Crufts',tier:1,type:'event'}]}]}));
 await assert.rejects(plan(['bump','2027-01-07','News','evidence'],mock),/Tier 1/);
 await assert.rejects(plan(['bump','2027-01-05','News','evidence'],async()=>({...await mock({},topicQuestions),answers:{dated:{type:'noul',noul:.5},official:{type:'noul',noul:.9},duplicate:{type:'noul',noul:.1}}})),/review/);
 await plan(['bump','2027-01-05','News','official dated source; no duplicate'],mock);const slot=JSON.parse(readFileSync(path,'utf8')).weeks[0].slots[0];assert.equal(slot.status,'needs-dalton-ok');assert.equal(slot.previous.title,'Evergreen');assert.equal(slot.previous.draft,'old.md');assert.equal(slot.previous.draft_review.decision,'approve');assert.equal(slot.draft,undefined);assert.equal(slot.draft_review,undefined);
 } finally {if(old===undefined)delete process.env.FLYBALL_CONTENT_DIR;else process.env.FLYBALL_CONTENT_DIR=old;rmSync(dir,{recursive:true,force:true})}
});

test('page dimension totals combine canonical URL variants with impression-weighted position', async()=>{
 const {aggregatePageRows}=await import('../src/planning/commands.js');
 const rows=[{keys:['https://www.flyballhub.com/blog/gps'],clicks:92,impressions:16758,position:12.6},{keys:['https://flyballhub.com/blog/gps/'],clicks:0,impressions:1,position:1}];
 const result=aggregatePageRows(rows).get('/blog/gps')!;
 assert.equal(result.impressions,16759); assert.equal(result.clicks,92); assert.ok(result.position>12.59);
 assert.throws(()=>aggregatePageRows([{...rows[0],keys:['url','query']}]),/page-dimension/);
});

test('editorial policy reserves early refreshes and rotates eligible breed pages without displacing sprints',async()=>{
 const {scheduleWeeks}=await import('../src/planning/schedule.js');
 const c=(id:string,type:string,score:number,target_url?:string)=>({id,title:id,type,target_url,jev:{score}});
 const candidates=[c('team','refresh',6.1,'https://www.flyballhub.com/find-a-team'),c('gps','refresh',6.2,'https://www.flyballhub.com/blog/best-dog-gps-trackers-uk'),c('breed','breed',7.1),c('one','new',8),c('two','new',7.8),c('other','refresh',8)];
 const weeks=['2026-12-14','2026-12-21','2026-12-28'].map((week,i)=>({week,slots:i===0?[{date:'2026-12-15',title:'Christmas',type:'new',score:null,tier:1,status:'proposed',reason:'event'}]:[]}));
 const result=scheduleWeeks(weeks,candidates);
 assert.equal(result.weeks[0].slots.length,1);assert.equal(result.weeks[1].slots[0].candidate_id,'breed');
 assert.equal(result.weeks[1].slots[1].candidate_id,'team');assert.equal(result.weeks[2].slots[1].candidate_id,'gps');
 assert.equal(result.weeks[2].slots[0].date,'2026-12-29');
});
test('a pinned refresh below six is explained and never promoted',async()=>{
 const {scheduleWeeks}=await import('../src/planning/schedule.js');
 const result=scheduleWeeks([{week:'2026-12-21',slots:[]}],[{id:'gps',title:'GPS',type:'refresh',target_url:'https://flyballhub.com/blog/best-dog-gps-trackers-uk',jev:{score:5.9}}]);
 assert.equal(result.weeks[0].slots.length,0);assert.match(result.pinned_reasons[1],/below 6/);
});

test('new-topic scoring treats absent page metrics as unknown and keeps supplied evidence',async()=>{
 let state:any;const capture:Jev=async(s)=>{state=s;return mock(s,topicQuestions)};
 const candidate={title:'A new topic',event_id:null,evidence:{serp_gap:'Specific gap',search_opportunity:{related_queries:[{query:'related',impressions:40}]}}};
 await scoreTopics([candidate],'2027-01-01',capture,noRivals);
 assert.match(state.search_evidence_interpretation,/unknown demand/);
 assert.equal(state.candidate.evidence.search_opportunity.related_queries[0].impressions,40);
});

test('dated pipeline files use the local calendar day and the GSC folder is configurable', async () => {
  const { today, gscDir } = await import('../src/planning/commands.js');
  assert.equal(today(new Date(2026, 11, 10, 3, 0)), '2026-12-10');
  const before = process.env.FLYBALL_GSC_DIR; process.env.FLYBALL_GSC_DIR = '/tmp/gsc';
  assert.equal(gscDir(), '/tmp/gsc');
  if (before === undefined) delete process.env.FLYBALL_GSC_DIR; else process.env.FLYBALL_GSC_DIR = before;
});
