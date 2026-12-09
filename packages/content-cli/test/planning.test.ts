import test from 'node:test';
import assert from 'node:assert/strict';
import {bumpDecision,verdict,topicQuestions} from '../src/planning/questions.js';
import {calculateTopic} from '../src/planning/jev.js';
import {scoreTopics} from '../src/planning/commands.js';
import type {Jev,Result} from '../src/planning/jev.js';
const answers=Object.fromEntries(Object.entries(topicQuestions).map(([key,q])=>[key,q.type==='score'?{type:'score',score:2,probabilities:{'0':0,'1':0,'2':1}}:{type:'noul',noul:key==='duplicate'?0.1:0.9}]));
const mock:Jev=async()=>({model:'mock',answers,usage:{input_tokens:5,output_tokens:1}});
test('all 27 bump truth table rows including uncertain cases',()=>{for(const d of ['yes','no','uncertain'] as const)for(const o of ['yes','no','uncertain'] as const)for(const dup of ['yes','no','uncertain'] as const){const expected=dup==='yes'?'ineligible':dup==='uncertain'?'review':d==='no'||o==='no'?'ineligible':d==='uncertain'||o==='uncertain'?'review':'eligible';assert.equal(bumpDecision(d,o,dup),expected,`${d}/${o}/${dup}`)}});
test('Noul threshold boundaries hold for review',()=>{assert.equal(verdict(.3),'uncertain');assert.equal(verdict(.7),'uncertain');assert.throws(()=>verdict(NaN));});
test('weighted scores and event bonus are applied to mocked results',async()=>{const r=await mock({},topicQuestions);assert.equal(calculateTopic(r,1).score,11);assert.equal(calculateTopic(r,.4).bump,'eligible');const scored=await scoreTopics([{title:'Example',event_id:null}], '2027-01-01',mock);assert.equal(scored[0].jev.score,10);});
test('missing score is an error',async()=>{const r=await mock({},topicQuestions);const broken:Result={...r,answers:{...r.answers}};delete broken.answers.seo;assert.throws(()=>calculateTopic(broken,0),/Missing score/)});

test('bump enforces protected slots and records a reviewed swap',async()=>{
 const {mkdtempSync,mkdirSync,writeFileSync,readFileSync,rmSync}=await import('node:fs');
 const {tmpdir}=await import('node:os');const {join}=await import('node:path');
 const {plan}=await import('../src/planning/commands.js');const dir=mkdtempSync(join(tmpdir(),'flyball-plan-'));const old=process.env.FLYBALL_CONTENT_DIR;
 try { process.env.FLYBALL_CONTENT_DIR=dir;mkdirSync(join(dir,'pipeline'));const path=join(dir,'pipeline','plan.json');writeFileSync(path,JSON.stringify({weeks:[{slots:[{date:'2027-01-05',title:'Evergreen',type:'evergreen'},{date:'2027-01-07',title:'Crufts',tier:1,type:'event'}]}]}));
 await assert.rejects(plan(['bump','2027-01-07','News','evidence'],mock),/Tier 1/);
 await assert.rejects(plan(['bump','2027-01-05','News','evidence'],async()=>({...await mock({},topicQuestions),answers:{dated:{type:'noul',noul:.5},official:{type:'noul',noul:.9},duplicate:{type:'noul',noul:.1}}})),/review/);
 await plan(['bump','2027-01-05','News','official dated source; no duplicate'],mock);const slot=JSON.parse(readFileSync(path,'utf8')).weeks[0].slots[0];assert.equal(slot.status,'needs-dalton-ok');assert.equal(slot.previous.title,'Evergreen');
 } finally {if(old===undefined)delete process.env.FLYBALL_CONTENT_DIR;else process.env.FLYBALL_CONTENT_DIR=old;rmSync(dir,{recursive:true,force:true})}
});
