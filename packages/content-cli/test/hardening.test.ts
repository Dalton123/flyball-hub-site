import { test } from 'node:test';
import assert from 'node:assert/strict';
import matter from 'gray-matter';
import { readDraft, toBlocks, toMarkdown, validate } from '../src/content.js';
import { classifyLink, publish, publishMutations } from '../src/operations.js';
import { deployStatus, dispatchPublish } from '../src/deploy.js';
import { refreshCandidate, refresh } from '../src/refresh.js';
import { draftHash, loadReceipt, receiptForDocument } from '../src/receipt.js';
import { chooseAsset, pickImages } from '../src/images.js';
import { useImage } from '../src/upload.js';
import type { Doc, Sanity } from '../src/sanity.js';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const api: Sanity = {async query<T>() {return [] as T}, async mutate() {throw new Error('unexpected write')}};
const live = {_id:'post',_type:'blog',_rev:'rev1',slug:{current:'/blog/test-post'},title:'Old',description:'Before',richText:[],image:{asset:{_ref:'image-1'}},authors:[{_ref:'a'}]};
const data = {sanity_id:'post', fields:['title'], title:'New'};
test('refresh selects explicit fields and preserves untouched fields',()=>{const r=refreshCandidate(live,data,''); assert.equal(r.mutation[0].create.title,'New'); assert.deepEqual(r.mutation[0].create.image,live.image); assert.equal(r.mutation[0].create._id,'drafts.post');});
test('refresh requires published revision',()=>assert.throws(()=>refreshCandidate({...live,_rev:''},data,''),/revision/));
test('refresh refuses moved revision',()=>assert.throws(()=>refreshCandidate(live,{...data,sanity_revision:'old'},''),/moved/));
test('refresh blocks arbitrary fields',()=>assert.throws(()=>refreshCandidate(live,{sanity_id:'post',fields:['authors'],authors:[]},''),/not allowed/));
test('refresh requires selected field values',()=>assert.throws(()=>refreshCandidate(live,{sanity_id:'post',fields:['title']},''),/Missing selected/));
test('refresh refuses omitted field list',()=>assert.throws(()=>refreshCandidate(live,{sanity_id:'post'},''),/fields/));
test('refresh refuses extra frontmatter',()=>assert.throws(()=>refreshCandidate(live,{...data,authors:[]},''),/Unselected/));

const richTextSpec = { target_slug: 'test-post', fields: ['richText'], sanity_revision: live._rev };
const imageAsset = (digit: string) => `image-${digit.repeat(40)}-1200x800-jpg`;
const reference = (_ref: string) => ({ _type: 'reference', _ref });
const image = { _type: 'image', _key: 'original-photo', asset: reference(imageAsset('a')), alt: 'Dog beside a cone' };
const sponsor = { _type: 'sponsorPlacement', _key: 'sponsor', sponsor: reference('sponsor-1') };
const custom = { _type: 'callout', _key: 'callout', title: 'Training tips' };
const blockComments = (blocks: Doc[]) => blocks.map(block => `<!-- flyball:block ${JSON.stringify(block)} -->`).join('\n\n');
const protectedBlocksError = /Protected rich text blocks or annotations changed/;
const protectedRefsError = /Protected references changed/;
const replaceBody = (before: Doc[], after: Doc[]) => refreshCandidate({ ...live, richText: before }, richTextSpec, blockComments(after));

test('a separate richText spec accepts a checked inline image and reports its position in the dry run', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'refresh-image-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const originalFile = join(dir, 'new-post.md');
  const refreshFile = join(dir, 'refresh.md');
  const assetRef = imageAsset('b');
  const alt = 'Dog clearing a jump';
  const after = 'Training';
  const credit = 'Sample photographer / used with permission';
  const liveBlocks = [...toBlocks(`## ${after}\n\nKeep sessions short.`), sponsor, image];
  writeFileSync(originalFile, matter.stringify(blockComments(liveBlocks), {
    ...richTextSpec, title: live.title, description: live.description,
    image_candidates: [{ asset: assetRef, alt, after, credit, checked: {
      source: assetRef, alt, after, subject: live.title, imageSha256: 'a'.repeat(64),
      model: 'stub', result: 'on_topic', at: '2026-12-11T00:00:00Z',
    } }],
  }));
  const imageApi: Sanity = {
    async query<T>() { return { creditLine: credit } as T; },
    async mutate() { return {}; },
  };
  const attached = await useImage(originalFile, assetRef, { alt, after }, imageApi);
  assert.equal(attached.status, 'inserted');

  const { content } = readDraft(originalFile);
  const refreshApi: Sanity = {
    async query<T>(query: string) {
      if (query.includes('sanity.imageAsset')) return [assetRef] as T;
      return (query.includes('slug.current') ? [{ ...live, richText: liveBlocks }] : null) as T;
    },
    async mutate() { assert.fail('dry run attempted a write'); },
  };
  writeFileSync(refreshFile, matter.stringify(content, { ...richTextSpec, title: 'Different title' }));
  await assert.rejects(refresh(refreshFile, true, refreshApi), /Unselected frontmatter field: title/);
  writeFileSync(refreshFile, matter.stringify(content, richTextSpec));
  const preview = await refresh(refreshFile, true, refreshApi);
  assert.deepEqual(preview.addedImages, [{ assetRef, after: { index: 1, key: liveBlocks[1]._key, type: 'block' } }]);
  assert.ok('fields' in preview);
  assert.deepEqual(preview.fields.map(field => field.field), ['richText']);
  const [heading, paragraph, added, keptSponsor, keptImage] = preview.fields[0].after;
  assert.deepEqual([heading, paragraph, keptSponsor, keptImage], liveBlocks);
  assert.deepEqual(added, { _type: 'image', _key: added._key, asset: reference(assetRef), alt, caption: credit });
});

test('refresh refuses to remove an existing image', () => {
  assert.throws(() => replaceBody([sponsor, image], [sponsor]), protectedBlocksError);
});

test('refresh refuses to replace the asset of an existing image', () => {
  assert.throws(() => replaceBody([image], [{ ...image, asset: reference(imageAsset('b')) }]), protectedBlocksError);
});

test('refresh refuses to reorder a sponsor and another custom block', () => {
  assert.throws(() => replaceBody([sponsor, custom], [custom, sponsor]), protectedBlocksError);
});

test('refresh refuses a new image reusing an existing image block key', () => {
  assert.throws(() => replaceBody([image], [image, { ...image, asset: reference(imageAsset('b')) }]), protectedBlocksError);
});

for (const [label, alt] of [['missing', undefined], ['blank', '  '], ['zero-width', '\u200b']] as const) {
  test(`refresh refuses a new image with ${label} alt text`, () => {
    assert.throws(() => replaceBody([], [{ ...image, alt }]), /New inline image requires alt text/);
  });
}

for (const [label, asset] of [['missing', undefined], ['non-Sanity', reference('image-not-a-sanity-id')]] as const) {
  test(`refresh refuses a new image with a ${label} asset reference`, () => {
    assert.throws(() => replaceBody([], [{ ...image, asset }]), /New inline image requires a Sanity image asset reference/);
  });
}

test('refresh refuses a new reference in an ordinary text block', () => {
  const [paragraph] = toBlocks('Keep sessions short.');
  assert.throws(() => replaceBody([paragraph], [{ ...paragraph, related: reference('blog-1') }, image]), protectedRefsError);
});

test('refresh refuses a second reference hidden inside a new image asset', () => {
  const asset = { ...image.asset, related: reference('blog-1') };
  assert.throws(() => replaceBody([], [{ ...image, asset }]), /New inline image requires a Sanity image asset reference/);
});

const newImage = { _type: 'image', _key: 'new-photo', asset: reference(imageAsset('c')), alt: 'Dog with a ball', caption: 'Photographer / Pexels' };

test('refresh accepts a new image with exactly the fields images use writes', () => {
  const result = replaceBody([sponsor], [sponsor, newImage]);
  assert.deepEqual(result.addedImages, [{ assetRef: newImage.asset._ref, after: { index: 0, key: 'sponsor', type: 'sponsorPlacement' } }]);
});

for (const [label, extra] of [
  ['an affiliate link', { link: 'https://www.amazon.co.uk/dp/B000?tag=x-21' }],
  ['mark definitions', { markDefs: [{ _key: 'm', customLink: { isAffiliate: true } }] }],
  ['a smuggled reference', { smuggled: reference('sponsor-1') }],
  ['a crop', { crop: { top: 0 } }],
] as const) {
  test(`refresh refuses a new image carrying ${label}`, () => {
    assert.throws(() => replaceBody([], [{ ...newImage, ...extra }]), /fields other than/);
  });
}

for (const [label, asset] of [
  ['weak', { ...reference(imageAsset('c')), _weak: true }],
  ['cross-dataset', { ...reference(imageAsset('c')), _dataset: 'other' }],
  ['non-reference', { _type: 'image', _ref: imageAsset('c') }],
] as const) {
  test(`refresh refuses a new image with a ${label} asset`, () => {
    assert.throws(() => replaceBody([], [{ ...newImage, asset }]), /New inline image requires a Sanity image asset reference/);
  });
}

test('refresh refuses a reference moved from a removed text block into a new image', () => {
  const [paragraph] = toBlocks('Keep sessions short.');
  const withRef = { ...paragraph, related: reference('sponsor-1') };
  assert.throws(() => replaceBody([withRef], [{ ...newImage, smuggled: reference('sponsor-1') }]), /fields other than/);
});

test('refresh refuses a new non-image custom block with a fresh key', () => {
  const fresh = { _type: 'callout', _key: 'fresh', asset: reference(imageAsset('c')), alt: 'x' };
  assert.throws(() => replaceBody([], [fresh]), protectedBlocksError);
});

test('refresh refuses a new image without a _key', () => {
  const { _key, ...keyless } = newImage;
  assert.throws(() => replaceBody([], [keyless]), /unique _key/);
});

test('refresh refuses two new images sharing a _key', () => {
  assert.throws(() => replaceBody([], [newImage, { ...newImage, asset: reference(imageAsset('d')) }]), /unique _key/);
});

test('refresh refuses a new image whose _key matches a new text block', () => {
  const [paragraph] = toBlocks('Keep sessions short.');
  assert.throws(() => replaceBody([], [{ ...paragraph, _key: newImage._key }, newImage]), /unique _key/);
});

test('refresh refuses a new image whose asset is missing from Sanity', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'refresh-missing-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, 'spec.md');
  writeFileSync(file, matter.stringify(blockComments([sponsor, newImage]), richTextSpec));
  const mock: Sanity = {
    async query<T>(query: string) {
      if (query.includes('sanity.imageAsset')) return [] as T;
      return (query.includes('slug.current') ? [{ ...live, richText: [sponsor] }] : null) as T;
    },
    async mutate() { assert.fail('refresh wrote with a missing asset'); },
  };
  await assert.rejects(refresh(file, true, mock), /asset not found in Sanity/);
});

test('refresh refuses to reorder existing references across ordinary text blocks', () => {
  const [first, second] = toBlocks('One.\n\nTwo.');
  const before = [{ ...first, related: reference('blog-1') }, { ...second, related: reference('blog-2') }];
  assert.throws(() => replaceBody(before, [...before].reverse()), protectedRefsError);
});

for (const [label, link] of [
  ['affiliate', { type: 'external', isAffiliate: true, external: 'https://example.com/?tag=example' }],
  ['internal', { type: 'internal', internal: reference('blog-1') }],
] as const) {
  test(`refresh refuses to edit an existing ${label} annotation when adding an image`, () => {
    const [paragraph] = toBlocks('Original text.');
    const mark = { _key: 'link', _type: 'customLink', customLink: link };
    const before = { ...paragraph, markDefs: [mark] };
    const changed = { ...mark, customLink: { ...link, openInNewTab: true } };
    assert.throws(() => replaceBody([before], [{ ...before, markDefs: [changed] }, image]), protectedBlocksError);
  });
}

test('refresh adds a Sanity table while retaining protected blocks',()=>{
 const image={_type:'image',_key:'x',asset:{_ref:'image-x'}};
 const body=`New text\n\n| Tracker | Cost |\n| --- | --- |\n| One | £5 |\n\n<!-- flyball:block ${JSON.stringify(image)} -->`;
 const result=refreshCandidate({...live,richText:[image]},{sanity_id:'post',fields:['richText'],sanity_revision:'rev1'},body);
 const blocks=result.mutation[0].create.richText;
 assert.deepEqual(blocks.find((b: any)=>b._type==='table').rows.map((row: any)=>row.cells),[['Tracker','Cost'],['One','£5']]);
 assert.deepEqual(blocks.find((b: any)=>b._type==='image'),image);
});
test('refresh refuses no-op',()=>assert.throws(()=>refreshCandidate(live,{...data,title:'Old'},''),/no-op/));
test('refresh creates and receipts a draft and publish guards both revisions',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'refresh-test-')); const old=process.env.FLYBALL_CONTENT_DIR; process.env.FLYBALL_CONTENT_DIR=dir;
 try {
  const file=join(dir,'x.md');writeFileSync(file,'---\nsanity_id: post\nfields: [title]\ntitle: New\n---\n');
  let draft:any; let current:any={...live}; let writes=0;
  const mock:Sanity={async query<T>(q:string){ if(q.includes('slug.current')) return (draft ? [draft] : [current]) as T; if(q.includes('$id')) return (draft ? (q.includes('drafts.') ? draft : current) : null) as T; return null as T; },async mutate(m:any[]){writes++; if(m[0].create){draft={...m[0].create,_rev:'draft-rev'};return {ok:true};} if(m[1].patch.ifRevisionID!==current._rev) throw Error('revision conflict'); return {ok:true};}};
  await refresh(file,false,mock); const receipt=loadReceipt('test-post')!; assert.equal(receipt.baseRevision,'rev1'); assert.equal(receiptForDocument('post','renamed')?.baseRevision,'rev1'); assert.equal(draftHash(draft),receipt.draftHash); assert.equal(writes,1);
  const mutations=publishMutations(draft,current,receipt); assert.equal(mutations[1].patch.ifRevisionID,'rev1'); assert.deepEqual(mutations[1].patch.set,{title:'New'}); assert.equal(mutations[0].patch.ifRevisionID,'draft-rev');
  await mock.mutate(mutations); current={...current,_rev:'rev2'}; await assert.rejects(mock.mutate(publishMutations(draft,current,receipt)),/revision conflict/);
  draft={...draft,title:'Edited in Studio'}; assert.notEqual(draftHash(draft),receipt.draftHash); assert.equal(publishMutations(draft,live,receipt)[1].patch.set.title,'Edited in Studio');
  draft={...draft,image:{asset:{_ref:'changed'}}}; assert.throws(()=>publishMutations(draft,live,receipt),/outside the refresh fields/);
 } finally { if(old===undefined) delete process.env.FLYBALL_CONTENT_DIR; else process.env.FLYBALL_CONTENT_DIR=old; rmSync(dir,{recursive:true,force:true}); }
});
test('refresh refuses existing draft',async()=>{const dir=mkdtempSync(join(tmpdir(),'refresh-test-')); try {const file=join(dir,'x.md');writeFileSync(file,'---\nsanity_id: post\nfields: [title]\ntitle: New\n---\n');const mock:Sanity={async query<T>(q:string){return (q.includes('slug.current')?[live]:{_id:'drafts.post'}) as T},async mutate(){throw Error('write')}}; await assert.rejects(refresh(file,true,mock),/Existing draft/);} finally {rmSync(dir,{recursive:true,force:true});}});
test('publish rejects a stale published revision without deleting the draft',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'publish-test-')); const old=process.env.FLYBALL_CONTENT_DIR; process.env.FLYBALL_CONTENT_DIR=dir;
 try {
  const file=join(dir,'x.md');writeFileSync(file,'---\nsanity_id: post\nfields: [title]\ntitle: New\n---\n'); let draft:any; let liveDoc:any={...live}; let sent:any[]=[];
  const mock:Sanity={async query<T>(q:string, params?:Record<string,unknown>){if(q.includes('slug.current')) return (params?.id==='post' ? [liveDoc] : [draft]) as T; return (params?.id==='drafts.post' ? draft || null : liveDoc) as T;},async mutate(m:any[]){sent=m; if(m[0].create) {draft={...m[0].create,_rev:'draft1'}; return {};} if(m[1].patch.ifRevisionID!==liveDoc._rev) throw Error('revision conflict'); throw Error('unexpected successful publish');}};
  await refresh(file,false,mock); liveDoc={...liveDoc,_rev:'rev2'};
  await assert.rejects(publish('test-post',false,undefined,mock),/revision conflict/);
  assert.equal(sent[1].patch.ifRevisionID,'rev1'); assert.equal(sent[2].delete.id,'drafts.post'); assert.equal(draft.title,'New'); assert.ok(loadReceipt('test-post'));
  draft={...draft,title:'Studio edit',_rev:'draft2'};
  const preview=await publish('test-post',true,undefined,mock); assert.ok('mutations' in preview); assert.match(preview.draftStatus!,/changed since receipt/); assert.equal(preview.mutations![1].patch.set.title,'Studio edit');
 } finally { if(old===undefined) delete process.env.FLYBALL_CONTENT_DIR; else process.env.FLYBALL_CONTENT_DIR=old; rmSync(dir,{recursive:true,force:true}); }
});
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
test('image selection excludes a library asset tagged permission-unconfirmed', () => {
  const assets = [{_id:'held', tags:['flyball',' Permission-Unconfirmed ']}, {_id:'cleared', tags:['flyball']}];
  assert.equal(chooseAsset(assets, 'flyball', [])._id, 'cleared');
});
test('image selection requires all explicit tags',()=>{assert.equal(chooseAsset([{tags:['flyball']}],'flyball',['flyball','breed-border-collie']),undefined)});
test('image selection prefers flyball',()=>{assert.equal(chooseAsset([{_id:'other',tags:['moment-hurdle-run']},{_id:'flyball',tags:['moment-hurdle-run','flyball']}],'dog',['moment-hurdle-run'])._id,'flyball')});
test('image lookup uses library before stock',async()=>{const mock:Sanity={...api,async query<T>(){return [{_id:'x',tags:['flyball']}] as T}};const result=await pickImages('flyball',[],mock,(()=>{throw Error('unexpected stock call')}) as typeof fetch,{unsplash:'x'});assert.equal(result.source,'sanity')});
test('image lookup falls through Unsplash to Pexels',async()=>{const calls:string[]=[];const request=(async (u:any)=>{calls.push(String(u));return new Response(JSON.stringify(calls.length===1?{results:[]}:{photos:[{url:'https://pexels.test',alt:'dog',photographer:'Name'}]}),{status:200})}) as typeof fetch;const result=await pickImages('dog',[],api,request,{unsplash:'x',pexels:'y'});assert.equal(result.source,'pexels');assert.match(calls[0],/unsplash/);assert.match(calls[1],/pexels/)});
test('image lookup reports missing keys and cover limitation',async()=>{const result=await pickImages('dog',[],api,fetch,{});assert.equal(result.source,'cover');assert.deepEqual(result.status,['Unsplash: no key','Pexels: no key'])});
test('custom affiliate annotations round trip unchanged',()=>{const block={_type:'block',_key:'p',children:[{_type:'span',_key:'s',text:'Buy',marks:['m']}],markDefs:[{_type:'customLink',_key:'m',customLink:{external:'https://example.com',isAffiliate:true}}]}; assert.deepEqual(toBlocks(toMarkdown([block])),[block])});
test('table round trip preserves cell text',()=>{const blocks=toBlocks('| Dog | Sport |\n| --- | --- |\n| Collie | Flyball |');assert.deepEqual(toBlocks(toMarkdown(blocks))[0].rows.map((x:any)=>x.cells),[['Dog','Sport'],['Collie','Flyball']])});
test('validation requires the affiliate disclosure at the end',async()=>{const fm={title:'Example',slug:'example',description:'Example',publishedAt:'2026-01-01',image:{asset:{_ref:'x'},alt:'Dog'}};const top='## Heading\n*This post contains affiliate links.*\n\n[Buy](https://amazon.co.uk/dp/B123)\n\n'+'More words here. '.repeat(60);const bad=await validate(fm,top,api);assert.ok(bad.issues.some(i=>i.rule==='AFFILIATE_DISCLOSURE_END'));const good=await validate(fm,top+'\n\n*This post contains affiliate links.*\n\n<!-- note -->\n',api);assert.ok(!good.issues.some(i=>i.rule.startsWith('AFFILIATE_DISCLOSURE')))});
test('validation rejects affiliate without disclosure',async()=>{const r=await validate({title:'Example',slug:'example',description:'Example',publishedAt:'2026-01-01',image:{asset:{_ref:'x'},alt:'Dog'}},'## Heading\n[Buy](https://amazon.co.uk/dp/B123)',api);assert.ok(r.issues.some(i=>i.rule==='AFFILIATE_DISCLOSURE'))});
