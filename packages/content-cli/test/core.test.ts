import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readDraft, toBlocks, toMarkdown, validate } from '../src/content.js';
import { overlap } from '../src/overlap/command.js';
import { classifyLink, publishMutations, stage } from '../src/operations.js';
import type { Sanity } from '../src/sanity.js';
const fixture = new URL('./fixtures/example.md',import.meta.url).pathname;
const mock:Sanity={async query<T>() {return ['/blog/existing'] as T;},async mutate(mutations){return mutations;}};
test('Markdown round trip preserves text, links, tables and custom image and sponsor blocks',() => {
  const body=readDraft(fixture).content+'\n\n<!-- flyball:block {"_type":"sponsorPlacement","_key":"s1","sponsor":{"_ref":"sponsor-1"}} -->';
  const blocks=toBlocks(body); const markdown=toMarkdown(blocks); const again=toBlocks(markdown);
  assert.match(markdown,/\*\*strong text\*\*/); assert.match(markdown,/https:\/\/example.com/);
  assert.deepEqual(again.find(b=>b._type==='table')?.rows.map((r:any)=>r.cells),[['Animal','Activity'],['Dog','Flyball']]);
  assert.deepEqual(again.find(b=>b._type==='image'),blocks.find(b=>b._type==='image'));
  assert.deepEqual(again.find(b=>b._type==='sponsorPlacement'),blocks.find(b=>b._type==='sponsorPlacement'));
});
test('validation fails for missing fields, alt, heading and broken internal links',async () => {
  const r=await validate({slug:'test'},'A [missing page](/blog/missing). ![](https://example.com/dog.jpg)',mock);
  for(const rule of ['SCHEMA','HEADINGS','IMAGE','IMAGE_ALT','LINK_BROKEN_INTERNAL']) assert.ok(r.issues.some(i=>i.rule===rule),rule);
  assert.equal(r.valid,false);
});
test('draft and published revisions both guard promotion',() => {
  const mutations=publishMutations({_id:'drafts.blog-x',_rev:'draft-rev',_type:'blog',title:'New'}, {_id:'blog-x',_rev:'live-rev',_type:'blog',title:'Old',obsolete:'remove'});
  assert.equal(mutations[0].patch.ifRevisionID,'draft-rev'); assert.equal(mutations[1].patch.ifRevisionID,'live-rev'); assert.deepEqual(mutations[1].patch.unset,['obsolete']);
  assert.throws(()=>publishMutations({_id:'drafts.blog-x',_type:'blog'}),/revision/);
});
test('stage creates only a deterministic draft using the mocked client',async t => {
  const dir = mkdtempSync(join(tmpdir(), 'stage-receipt-'));
  t.after(() => rmSync(dir, {recursive:true, force:true}));
  const gsc = join(dir,'gsc.json');
  writeFileSync(gsc,'{"rows":[]}');
  const mutations:any[]=[]; const api:Sanity={async query<T>(){return [] as T},async mutate(m){mutations.push(...m);return {ok:true}}};
  await overlap({file:fixture,gsc,receipt:dir},{api});
  await stage(fixture,false,api,{receipt:dir}); assert.equal(mutations[0].create._id,'drafts.blog-synthetic-example');
  assert.ok(!JSON.stringify(mutations).includes('createOrReplace'));
});
test('classifies affiliate tags, search pages and Amazon bot blocks',() => {
  assert.equal(classifyLink('https://www.amazon.co.uk/dp/abc?tag=flyballhub-21',503).state,'unverified');
  assert.equal(classifyLink('https://www.amazon.co.uk/s?k=dog&tag=flyballhub-21',200).state,'fail');
  assert.equal(classifyLink('https://www.amazon.co.uk/dp/abc',200).state,'fail');
  assert.equal(classifyLink('https://www.awin1.com/cread.php?awinaffid=123',200).state,'pass');
  assert.equal(classifyLink('https://www.awin1.com/cread.php',200).state,'fail');
});

for (const extra of [{target_slug:'brand-new-post', fields:['richText']}, {sanity_id:'abc123'}, {fields:['richText']}]) test(`stage refuses a refresh or change spec (${Object.keys(extra).join('+')})`, async t => {
  const dir = mkdtempSync(join(tmpdir(), 'stage-spec-'));
  t.after(() => rmSync(dir, {recursive:true, force:true}));
  const file = join(dir, 'spec.md');
  const frontmatter = Object.entries({slug:'brand-new-post', description:'A post', ...extra}).map(([k, v]) => `${k}: ${JSON.stringify(v)}`).join('\n');
  writeFileSync(file, `---\n${frontmatter}\n---\n\n## Heading\n\nBody text.\n`);
  const api: Sanity = {async query<T>() { return [] as T; }, async mutate() { throw new Error('unexpected mutation'); }};
  await assert.rejects(stage(file, true, api), (e: any) => e.code === 'STAGE_REFRESH_SPEC');
});
