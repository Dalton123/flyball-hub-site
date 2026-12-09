import { test } from 'node:test';
import assert from 'node:assert/strict';
import { toBlocks, toMarkdown, validate } from '../src/content.js';
import { classifyLink, publishMutations } from '../src/operations.js';
import { deployStatus, dispatchPublish } from '../src/deploy.js';
import { refreshCandidate, refresh } from '../src/refresh.js';
import { chooseAsset, pickImages } from '../src/images.js';
import type { Sanity } from '../src/sanity.js';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const api: Sanity = {async query<T>() {return [] as T}, async mutate() {throw new Error('unexpected write')}};
const live = {_id:'post',_type:'blog',_rev:'rev1',title:'Old',description:'Before',richText:[],image:{asset:{_ref:'image-1'}},authors:[{_ref:'a'}]};
const data = {sanity_id:'post', fields:['title'], title:'New'};
test('refresh selects explicit fields and preserves untouched fields',()=>{const r=refreshCandidate(live,data,''); assert.equal(r.mutation[0].create.title,'New'); assert.deepEqual(r.mutation[0].create.image,live.image); assert.equal(r.mutation[0].create._id,'drafts.post');});
test('refresh requires published revision',()=>assert.throws(()=>refreshCandidate({...live,_rev:''},data,''),/revision/));
test('refresh refuses moved revision',()=>assert.throws(()=>refreshCandidate(live,{...data,sanity_revision:'old'},''),/moved/));
test('refresh blocks arbitrary fields',()=>assert.throws(()=>refreshCandidate(live,{sanity_id:'post',fields:['authors'],authors:[]},''),/not allowed/));
test('refresh requires selected field values',()=>assert.throws(()=>refreshCandidate(live,{sanity_id:'post',fields:['title']},''),/Missing selected/));
test('refresh refuses omitted field list',()=>assert.throws(()=>refreshCandidate(live,{sanity_id:'post'},''),/fields/));
test('refresh refuses extra frontmatter',()=>assert.throws(()=>refreshCandidate(live,{...data,authors:[]},''),/Unselected/));
test('refresh rejects replacing a protected block',()=>assert.throws(()=>refreshCandidate({...live,richText:[{_type:'image',_key:'x',asset:{_ref:'x'}}]},{sanity_id:'post',fields:['richText']},'new body'),/Protected/));
test('refresh refuses no-op',()=>assert.throws(()=>refreshCandidate(live,{...data,title:'Old'},''),/no-op/));
test('refresh fails closed for live mode',async()=>{const dir=mkdtempSync(join(tmpdir(),'refresh-test-')); try {const file=join(dir,'x.md');writeFileSync(file,'---\nsanity_id: post\nfields: [title]\ntitle: New\n---\n');const mock:Sanity={async query<T>(q:string){return (q.includes('slug.current')?[live]:null) as T},async mutate(){throw Error('write')}}; await assert.rejects(refresh(file,false,mock),/Live refresh disabled/);} finally {rmSync(dir,{recursive:true,force:true});}});
test('refresh refuses existing draft',async()=>{const dir=mkdtempSync(join(tmpdir(),'refresh-test-')); try {const file=join(dir,'x.md');writeFileSync(file,'---\nsanity_id: post\nfields: [title]\ntitle: New\n---\n');const mock:Sanity={async query<T>(q:string){return (q.includes('slug.current')?[live]:{_id:'drafts.post'}) as T},async mutate(){throw Error('write')}}; await assert.rejects(refresh(file,true,mock),/Existing draft/);} finally {rmSync(dir,{recursive:true,force:true});}});
for(const [url,status,state] of [
 ['https://www.amazon.co.uk/dp/B123?tag=flyballhub-21',200,'pass'],
 ['https://www.amazon.co.uk/dp/B123',200,'fail'],
 ['https://www.amazon.co.uk/s?k=dog&tag=flyballhub-21',200,'fail'],
 ['https://www.amazon.co.uk/dp/B123?tag=flyballhub-21',503,'unverified'],
 ['https://www.awin1.com/cread.php?awinaffid=1',200,'pass'],
 ['https://www.awin1.com/cread.php',200,'fail'],
 ['https://example.com/',404,'fail']
] as const) test(`link ${url} ${status}: ${state}`,()=>assert.equal(classifyLink(url,status).state,state));
test('publish refuses absent draft revision',()=>assert.throws(()=>publishMutations({_id:'drafts.a',_type:'blog',title:'x'}),/revision/));
test('publish refuses absent published revision',()=>assert.throws(()=>publishMutations({_id:'drafts.a',_rev:'1',_type:'blog',title:'x'},{_id:'a',_type:'blog'}),/revision/));
test('publish refuses mismatched types',()=>assert.throws(()=>publishMutations({_id:'drafts.a',_rev:'1',_type:'blog',title:'x'},{_id:'a',_rev:'2',_type:'page'}),/types/));
test('dispatch sends unique correlation id',()=>{let payload:any; const id=dispatchPublish((_args,input)=>{payload=JSON.parse(input!);return ''});assert.equal(payload.event_type,'sanity-publish');assert.equal(payload.client_payload.publish_id,id);assert.notEqual(id,dispatchPublish(()=>''));});
test('deploy matches exact display title',async()=>{const result=await deployStatus(true,1,'target',()=>JSON.stringify([{displayTitle:'deploy unrelated',status:'completed',conclusion:'success'},{displayTitle:'deploy target',status:'completed',conclusion:'success'}]));assert.equal(result.run.displayTitle,'deploy target');});
test('deploy fails when matching run fails',async()=>{await assert.rejects(deployStatus(true,1,'target',()=>JSON.stringify([{displayTitle:'deploy target',status:'completed',conclusion:'failure',url:'example'}])),/failure/)});
test('deploy does not accept unrelated success',async()=>{await assert.rejects(deployStatus(false,1,'target',()=>JSON.stringify([{displayTitle:'deploy other',status:'completed',conclusion:'success'}])),/No matching/)});
test('image selection excludes child-face hold',()=>{assert.equal(chooseAsset([{_id:'held',tags:['flyball','hold-child-face']},{_id:'safe',tags:['flyball']}],'flyball',['flyball'])._id,'safe')});
test('image selection requires all explicit tags',()=>{assert.equal(chooseAsset([{tags:['flyball']}],'flyball',['flyball','breed-border-collie']),undefined)});
test('image selection prefers flyball',()=>{assert.equal(chooseAsset([{_id:'other',tags:['moment-hurdle-run']},{_id:'flyball',tags:['moment-hurdle-run','flyball']}],'dog',['moment-hurdle-run'])._id,'flyball')});
test('image lookup uses library before stock',async()=>{const mock:Sanity={...api,async query<T>(){return [{_id:'x',tags:['flyball']}] as T}};const result=await pickImages('flyball',[],mock,(()=>{throw Error('unexpected stock call')}) as typeof fetch,{unsplash:'x'});assert.equal(result.source,'sanity')});
test('image lookup falls through Unsplash to Pexels',async()=>{const calls:string[]=[];const request=(async (u:any)=>{calls.push(String(u));return new Response(JSON.stringify(calls.length===1?{results:[]}:{photos:[{url:'https://pexels.test',alt:'dog',photographer:'Name'}]}),{status:200})}) as typeof fetch;const result=await pickImages('dog',[],api,request,{unsplash:'x',pexels:'y'});assert.equal(result.source,'pexels');assert.match(calls[0],/unsplash/);assert.match(calls[1],/pexels/)});
test('image lookup reports missing keys and cover limitation',async()=>{const result=await pickImages('dog',[],api,fetch,{});assert.equal(result.source,'cover');assert.deepEqual(result.status,['Unsplash: no key','Pexels: no key'])});
test('custom affiliate annotations round trip unchanged',()=>{const block={_type:'block',_key:'p',children:[{_type:'span',_key:'s',text:'Buy',marks:['m']}],markDefs:[{_type:'customLink',_key:'m',customLink:{external:'https://example.com',isAffiliate:true}}]}; assert.deepEqual(toBlocks(toMarkdown([block])),[block])});
test('table round trip preserves cell text',()=>{const blocks=toBlocks('| Dog | Sport |\n| --- | --- |\n| Collie | Flyball |');assert.deepEqual(toBlocks(toMarkdown(blocks))[0].rows.map((x:any)=>x.cells),[['Dog','Sport'],['Collie','Flyball']])});
test('validation rejects affiliate without disclosure',async()=>{const r=await validate({title:'Example',slug:'example',description:'Example',publishedAt:'2026-01-01',image:{asset:{_ref:'x'},alt:'Dog'}},'## Heading\n[Buy](https://amazon.co.uk/dp/B123)',api);assert.ok(r.issues.some(i=>i.rule==='AFFILIATE_DISCLOSURE'))});
