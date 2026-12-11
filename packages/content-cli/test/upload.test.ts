import { test } from 'node:test';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import matter from 'gray-matter';
import { toBlocks } from '../src/content.js';
import { useImage, resolveImage } from '../src/upload.js';
import type { Sanity, Upload } from '../src/sanity.js';

const body = '\n## Intro\n\n<!-- flyball:block {"_type":"sponsorPlacement","_key":"s1"} -->\n\nBody.\n';
const draft = (t: {after: (callback: () => void) => void}, candidates?: unknown[]) => {
  const dir = mkdtempSync(join(tmpdir(), 'use-'));
  t.after(() => rmSync(dir, {recursive:true, force:true}));
  const file = join(dir, 'post.md');
  writeFileSync(file, matter.stringify(body, {title:'Gifts for dogs', slug:'gifts', ...(candidates && {image_candidates:candidates})}));
  return file;
};
const photo = 'https://www.pexels.com/photo/dog-by-tree-123/';
const direct = 'https://images.pexels.com/photos/1/a.jpeg';
const pexelsFetch: typeof fetch = async url => {
  if (String(url).startsWith('https://api.pexels.com/')) {
    return new Response(JSON.stringify({src:{large2x:direct}, photographer:'Ann'}), {status:200});
  }
  return new Response(new Uint8Array([1, 2, 3]), {status:200, headers:{'content-type':'image/jpeg'}});
};
const assetId = 'image-' + 'b'.repeat(40) + '-1100x572-webp';
const assetCandidate = {asset:assetId, alt:'Dogs racing', credit:'Sample Photographer / used with permission'};
const external = 'https://images.unsplash.com/photo-test-candidate';
const candidate = {url:external, alt:'Dog running', credit:'Sample Photographer', licence:'Original artwork'};
const checked = {model:'stub', result:'on_topic', at:'2026-12-11T00:00:00Z'};
// A check bound to what it was run on: source, alt, placement, post subject and image bytes.
const sourceOf = (candidate: {url?: string; asset?: string; [field: string]: unknown}) => candidate.url ?? candidate.asset ?? '';
const recorded = (candidate: {url?: string; asset?: string; [field: string]: unknown}, after: string, alt: string) => ({
  ...candidate, after, alt,
  checked: {...checked, subject: 'Gifts for dogs', imageSha256: createHash('sha256').update(new Uint8Array([1, 2, 3])).digest('hex'), source: sourceOf(candidate), alt, after},
});
const rejectFetch: typeof fetch = async () => { throw new Error('unexpected fetch'); };
const rejectUpload: Upload = async () => { throw new Error('unexpected upload'); };
const apiWith = (value: unknown): Sanity => ({
  query: async <T>() => value as T,
  mutate: async () => { throw new Error('unexpected mutation'); },
});

test('uploads a Pexels photo, records credit and alt, and keeps the body intact', async t => {
  const previousKey = process.env.PEXELS_API_KEY;
  process.env.PEXELS_API_KEY = 'test-key';
  t.after(() => {
    if (previousKey === undefined) delete process.env.PEXELS_API_KEY;
    else process.env.PEXELS_API_KEY = previousKey;
  });
  const file = draft(t, [{...candidate, tags:['permission-unconfirmed']}]);
  const mutations: any[] = [];
  let uploaded = 0;
  const api: Sanity = {...apiWith([]), mutate: async changes => { mutations.push(...changes); return {}; }};
  const result = await useImage(file, photo, {alt:'Puppy beside a tree'}, api, pexelsFetch, async () => { uploaded++; return assetId; });
  assert.equal(uploaded, 1);
  assert.equal(result.credit, 'Ann / Pexels, Pexels licence');
  assert.equal(mutations[0].patch.set.altText, 'Puppy beside a tree');
  const saved = matter(readFileSync(file, 'utf8'));
  assert.equal(saved.data.image.asset._ref, result.assetId);
  assert.equal(saved.data.image.alt, 'Puppy beside a tree');
  assert.equal(saved.content, body);
});

test('chooses a licensed candidate after the first one and preserves its matching credit', async t => {
  const file = draft(t, [{...candidate, url:'https://example.org/hold.jpg', tags:['permission-unconfirmed']}, candidate]);
  const result = await useImage(file, external, {alt:'A dog running', credit:candidate.credit, dryRun:true}, apiWith([]), pexelsFetch, rejectUpload);
  assert.equal(result.credit, candidate.credit);
  assert.equal(result.wouldUpload, true);
});

test('reuses a permission-cleared Sanity asset and dry runs write nothing', async t => {
  const file = draft(t, [assetCandidate]);
  const before = readFileSync(file, 'utf8');
  const result = await useImage(file, assetId, {alt:'Dogs racing', dryRun:true}, apiWith({tags:[]}), rejectFetch, rejectUpload);
  assert.equal(result.wouldUpload, false);
  assert.equal(result.credit, assetCandidate.credit);
  assert.equal(readFileSync(file, 'utf8'), before);
  assert.deepEqual(await resolveImage(assetId), {assetId});
});

test('accepts an outside Unsplash download with a credit', async t => {
  const file = draft(t, [candidate]);
  const result = await useImage(file, 'https://images.unsplash.com/photo-example', {alt:'Dog running', credit:'Sample Photographer', dryRun:true}, apiWith([]), pexelsFetch, rejectUpload);
  assert.equal(result.wouldUpload, true);
});

const refusals = [
  {name:'a candidate with no positive licence or permission', item:{...candidate, licence:''}, error:/needs a licence/},
  {name:'a candidate with a licence placeholder', item:{...candidate, licence:'unknown'}, error:/needs a licence/},
  {name:'a candidate with an unverified licence', item:{...candidate, licence:'unverified; confirm permission before use'}, error:/permission is unconfirmed/},
  {name:'a candidate with an unconfirmed permission note', item:{...candidate, note:'permission unconfirmed'}, error:/permission is unconfirmed/},
  {name:'a candidate with no credit even with a credit override', item:{...candidate, credit:''}, credit:'Other Photographer', error:/alt text and credit/},
  {name:'a candidate with no alt text', item:{...candidate, alt:''}, error:/alt text and credit/},
  {name:'a candidate tagged permission-unconfirmed', item:{...candidate, tags:['permission-unconfirmed']}, error:/permission is unconfirmed/},
  {name:'a different credit for a candidate', item:candidate, credit:'Other Photographer', error:/must match the candidate credit/},
  {name:'an outside source with a provider name in its credit', source:'https://pexels.com.example.org/dog.jpg', credit:'Sample Photographer / Pexels', error:/draft image candidate/},
  {name:'an outside source when the draft has no candidate list', source:'https://example.com/a.jpg', credit:'Sample Photographer / used with permission', error:/draft image candidate/},
  {name:'a licensed outside image without credit', source:direct, error:/--credit/},
  {name:'an image with only whitespace for alt', item:candidate, alt:'  ', error:/Alt text is required/},
  {name:'alt text that repeats the title', item:candidate, alt:'Gifts for dogs', error:/repeats the title/},
];

for (const refusal of refusals) test(`refuses ${refusal.name} before fetch or upload`, async t => {
  const file = draft(t, refusal.item ? [refusal.item] : undefined);
  const before = readFileSync(file, 'utf8');
  await assert.rejects(useImage(file, refusal.source ?? external, {alt:refusal.alt ?? 'A dog', credit:refusal.credit}, {
    ...apiWith(null), query: async () => { throw new Error('unexpected query'); },
  }, rejectFetch, rejectUpload), {code:'IMAGE_UNSAFE', message:refusal.error});
  assert.equal(readFileSync(file, 'utf8'), before);
});

test('refuses a Sanity asset tagged permission-unconfirmed before upload', async t => {
  const file = draft(t, [assetCandidate]);
  await assert.rejects(useImage(file, assetId, {alt:'Dogs racing'}, apiWith({tags:['permission-unconfirmed']}), rejectFetch, rejectUpload), {code:'IMAGE_UNSAFE', message:/Sanity asset permission is unconfirmed/});
});

test('refuses an upload that would reuse an existing unconfirmed asset', async t => {
  const file = draft(t, [candidate]);
  const api: Sanity = {...apiWith([]), query: async <T>(_q: string, params?: Record<string, unknown>) => {
    assert.equal(params?.sha1, '7037807198c22a7d2b0807371d763779a84fdfcf');
    return [{tags:['permission-unconfirmed']}] as T;
  }};
  await assert.rejects(useImage(file, external, {alt:'Dog running'}, api, pexelsFetch, rejectUpload), {code:'IMAGE_UNSAFE', message:/Matching Sanity asset/});
});

test('a Pexels credit is not a licence when the image is hosted elsewhere', async t => {
  const offsite = 'https://example.com/a.jpg';
  const file = draft(t, [{url:offsite, alt:'Dog running', credit:'Jo / Pexels'}]);
  await assert.rejects(useImage(file, offsite, {alt:'A dog running', dryRun:true}, apiWith([]), rejectFetch, rejectUpload),
    {code:'IMAGE_SOURCE_NOT_ALLOWED'});
});
test('--credit cannot replace a Sanity asset\'s stored credit', async t => {
  const file = draft(t);
  const asset = {tags:[], creditLine:'Jo / Pexels', source:{url:'https://www.pexels.com/photo/dog-1/'}};
  await assert.rejects(useImage(file, assetId, {alt:'Dogs racing', credit:'Anything I like', dryRun:true}, apiWith(asset), rejectFetch, rejectUpload), /stored credit/);
});
test('a Pexels page credit does not license an off-site imageUrl that is actually fetched', async t => {
  const offsite = 'https://cdn.example.net/dog.jpg';
  const file = draft(t, [{url:photo, imageUrl:offsite, alt:'Dog running', credit:'Jo / Pexels'}]);
  await assert.rejects(useImage(file, offsite, {alt:'A dog running', dryRun:true}, apiWith([]), rejectFetch, rejectUpload), {code:'IMAGE_SOURCE_NOT_ALLOWED'});
});
test('a candidate credit never overwrites a Sanity asset\'s stored credit', async t => {
  const file = draft(t, [{asset:assetId, url:photo, alt:'Dogs racing', credit:'Someone Else / Pexels, Pexels licence'}]);
  const mutations: any[] = [];
  const asset = {tags:[], creditLine:'Jo / Pexels', source:{url:'https://www.pexels.com/photo/dog-1/'}};
  const api: Sanity = {query: async <T>() => asset as T, mutate: async changes => { mutations.push(...changes); return {}; }};
  const result = await useImage(file, photo, {alt:'Dogs racing'}, api, rejectFetch, rejectUpload);
  assert.equal(result.credit, 'Jo / Pexels');
  assert.equal(mutations[0].patch.set.creditLine, undefined);
});
test('an upload that Sanity deduplicates keeps the existing asset\'s credit', async t => {
  const previousKey = process.env.PEXELS_API_KEY; process.env.PEXELS_API_KEY = 'test-key';
  t.after(() => { if (previousKey === undefined) delete process.env.PEXELS_API_KEY; else process.env.PEXELS_API_KEY = previousKey; });
  const file = draft(t);
  const mutations: any[] = [];
  const api: Sanity = {query: async <T>() => [{tags:[], creditLine:'Jo / Pexels'}] as T, mutate: async changes => { mutations.push(...changes); return {}; }};
  const upload: Upload = async () => assetId;
  await assert.rejects(useImage(file, photo, {alt:'A dog by a tree', credit:'Anything I like'}, api, pexelsFetch, upload), /stored credit/);
  const result = await useImage(file, photo, {alt:'A dog by a tree'}, api, pexelsFetch, upload);
  assert.equal(result.credit, 'Jo / Pexels');
  assert.equal(mutations[0].patch.set.creditLine, undefined);
});
test('a Pexels-credit-only candidate is refused when the download redirects off-site', async t => {
  const previousKey = process.env.PEXELS_API_KEY; process.env.PEXELS_API_KEY = 'test-key';
  t.after(() => { if (previousKey === undefined) delete process.env.PEXELS_API_KEY; else process.env.PEXELS_API_KEY = previousKey; });
  const file = draft(t, [{url:photo, alt:'Dog by a tree', credit:'Jo / Pexels'}]);
  const redirecting: typeof fetch = async url => {
    if (String(url).startsWith('https://api.pexels.com/')) return new Response(JSON.stringify({src:{large2x:direct}, photographer:'Jo'}), {status:200});
    const res = new Response(new Uint8Array([1]), {status:200, headers:{'content-type':'image/jpeg'}});
    Object.defineProperty(res, 'url', {value:'https://cdn.example.net/x.jpg'});
    return res;
  };
  await assert.rejects(useImage(file, photo, {alt:'A dog by a tree', dryRun:true}, apiWith([]), redirecting, rejectUpload), /outside the licensed source/);
});
test('a credit saved by someone else after the lookup is kept, not overwritten', async t => {
  const previousKey = process.env.PEXELS_API_KEY; process.env.PEXELS_API_KEY = 'test-key';
  t.after(() => { if (previousKey === undefined) delete process.env.PEXELS_API_KEY; else process.env.PEXELS_API_KEY = previousKey; });
  const file = draft(t);
  const mutations: any[] = []; let patched = false;
  const api: Sanity = {
    query: async <T>(groq: string) => (groq.includes('sha1hash') ? [] : patched ? {creditLine:'Raced / Pexels'} : null) as T,
    mutate: async changes => { patched = true; mutations.push(...changes); return {}; },
  };
  const result = await useImage(file, photo, {alt:'A dog by a tree'}, api, pexelsFetch, async () => assetId);
  assert.equal(mutations[0].patch.set.creditLine, undefined);
  assert.ok(mutations[0].patch.setIfMissing.creditLine);
  assert.equal(result.credit, 'Raced / Pexels');
});


test('inserts a captioned image after the first paragraph and keeps the hero, source formatting and links', async t => {
  const file = draft(t, [recorded(assetCandidate, 'A dog?', 'Dog running around a cone')]);
  const original = matter.stringify(
    '## **A dog**?\n\n[Find a team][team] for play.\nContinued on the next line.\n\nA second paragraph.\n\n## Next\n\nText.\n\n[team]: /find-a-team\n',
    { ...matter(readFileSync(file, 'utf8')).data, image: { asset: { _ref: 'existing-hero' }, alt: 'Existing hero' } },
  ).replaceAll('\n', '\r\n');
  writeFileSync(file, original);
  const asset = { tags: [], creditLine: assetCandidate.credit };
  let patches = 0;
  const api: Sanity = { ...apiWith(asset), mutate: async () => { patches++; return {}; } };
  const opts = { alt: 'Dog running around a cone', after: 'A dog?' };
  const preview = await useImage(file, assetId, { ...opts, dryRun: true }, api, rejectFetch, rejectUpload);
  assert.equal(preview.status, 'planned');
  assert.equal(preview.after, 'A dog?');
  assert.equal(preview.wouldUpload, false);
  assert.equal(patches, 0);
  assert.equal(readFileSync(file, 'utf8'), original);

  const result = await useImage(file, assetId, opts, api, rejectFetch, rejectUpload);
  assert.equal(result.status, 'inserted');
  const saved = readFileSync(file, 'utf8');
  assert.equal(saved.replace(/\r\n\r\n<!-- flyball:block .* -->/, ''), original);
  const { data, content } = matter(saved);
  assert.equal(data.image.asset._ref, 'existing-hero');
  const blocks = toBlocks(content);
  assert.ok(blocks[1].markDefs.some((mark: { customLink: { external: string } }) => mark.customLink.external === '/find-a-team'));
  assert.equal(blocks[2]._type, 'image');
  assert.equal(blocks[2].asset._ref, assetId);
  assert.equal(blocks[2].alt, opts.alt);
  assert.equal(blocks[2].caption, assetCandidate.credit);
  assert.equal(blocks[3].children[0].text, 'A second paragraph.');

  const repeated = await useImage(file, assetId, opts, api, rejectFetch, rejectUpload);
  assert.equal(repeated.status, 'already_present');
  assert.equal(patches, 1);
  assert.equal(readFileSync(file, 'utf8'), saved);
});

test('repeating a downloaded image under the same heading skips a second upload', async t => {
  const file = draft(t, [recorded(candidate, 'Intro', 'Dog running')]);
  const hash = createHash('sha1').update(Uint8Array.of(1, 2, 3)).digest('hex');
  const id = `image-${hash}-1100x572-jpg`;
  let uploads = 0;
  const api: Sanity = { ...apiWith([]), mutate: async () => ({}) };
  const upload: Upload = async () => { uploads++; return id; };
  const opts = { after: 'Intro', alt: 'Dog running' };
  assert.equal((await useImage(file, external, opts, api, pexelsFetch, upload)).status, 'inserted');
  assert.equal((await useImage(file, external, opts, api, pexelsFetch, upload)).status, 'already_present');
  assert.equal(uploads, 1);
});

test('rejects missing, duplicate and paragraph-free insertion headings before touching Sanity', async t => {
  const file = draft(t, [assetCandidate]);
  writeFileSync(file, '# Empty\n\n## Intro\n\nA paragraph.\n\n## Intro\n\nA different paragraph.\n');
  const bin = fileURLToPath(new URL('../bin/flyball.js', import.meta.url));
  for (const [heading, code] of [
    ['Missing', 'IMAGE_HEADING_NOT_FOUND'],
    ['Intro', 'IMAGE_HEADING_AMBIGUOUS'],
    ['Empty', 'IMAGE_HEADING_NO_PARAGRAPH'],
  ]) {
    const result = spawnSync(process.execPath, [bin, 'images', 'use', file, assetId, '--after', heading, '--alt', 'A dog running', '--json'], { encoding: 'utf8' });
    assert.ifError(result.error);
    assert.equal(result.status, 1);
    const output = JSON.parse(result.stdout);
    assert.equal(output.code, code);
    assert.equal(output.ok, false);
    assert.ok(output.next[0]);
  }
});

test('inline placement uses the same permission check as hero placement', async t => {
  const file = draft(t, [recorded({...candidate, tags:['permission-unconfirmed']}, 'Intro', 'Dog running')]);
  const original = readFileSync(file, 'utf8');
  await assert.rejects(useImage(file, external, { after: 'Intro', alt: 'Dog running' }, apiWith(null), rejectFetch, rejectUpload),
    { code: 'IMAGE_UNSAFE', message: /permission is unconfirmed/ });
  assert.equal(readFileSync(file, 'utf8'), original);
});


test('requires a candidate with the exact inline source, heading and on-topic check', async t => {
  for (const [items, code] of [
    [[candidate], 'IMAGE_CANDIDATE_REQUIRED'],
    [[recorded(candidate, 'Another heading', 'Dog running')], 'IMAGE_CANDIDATE_REQUIRED'],
    [[{...candidate, after:'Intro'}], 'IMAGE_CHECK_REQUIRED'],
    [[{...recorded(candidate, 'Intro', 'Dog running'), checked:{...checked, result:'off_topic'}}], 'IMAGE_CHECK_REQUIRED'],
    [[recorded(candidate, 'Intro', 'Different alt')], 'IMAGE_CHECK_REQUIRED'],
  ] as const) {
    const file = draft(t, [...items]);
    await assert.rejects(useImage(file, external, {after:'Intro', alt:'Dog running'}, apiWith(null), rejectFetch, rejectUpload), {code});
  }
});

test('refuses a check copied to, or left on, a different source, alt, placement or subject', async t => {
  const otherAsset = 'image-' + 'c'.repeat(40) + '-1100x572-webp';
  const good = recorded(candidate, 'Intro', 'Dog running');
  const swappedAsset = {...recorded(assetCandidate, 'Intro', 'Dogs racing'), asset: otherAsset};
  for (const [item, source, alt, code] of [
    [swappedAsset, otherAsset, 'Dogs racing', 'IMAGE_CHECK_REQUIRED'],
    [{...good, alt:'A cat asleep on a sofa'}, external, 'A cat asleep on a sofa', 'IMAGE_CHECK_REQUIRED'],
    [{...good, checked:{...good.checked, after:'Another heading'}}, external, 'Dog running', 'IMAGE_CHECK_REQUIRED'],
    [{...good, asset: assetId}, external, 'Dog running', 'IMAGE_CHECK_REQUIRED'],
    [{...candidate, after:'Intro', alt:'Dog running', checked}, external, 'Dog running', 'IMAGE_CHECK_REQUIRED'],
    [{...good, checked:{...good.checked, subject:'Cat toys'}}, external, 'Dog running', 'IMAGE_CANDIDATE_CHANGED'],
  ] as const) {
    const file = draft(t, [item]);
    await assert.rejects(useImage(file, source, {after:'Intro', alt}, apiWith(null), rejectFetch, rejectUpload), {code});
  }
});

test('a checked entry is used over an unchecked duplicate, and two checked duplicates are refused', async t => {
  const good = recorded(candidate, 'Intro', 'Dog running');
  const legacy = {...candidate, after:'Intro'};
  // Hero path: the unchecked duplicate listed first must not open the warning-only route for a different alt.
  const {after: _a, ...heroBase} = good;
  const {after: _b, ...heroChecked} = good.checked;
  const heroGood = {...heroBase, checked: heroChecked};
  const heroFile = draft(t, [{...candidate}, heroGood]);
  await assert.rejects(useImage(heroFile, external, {alt:'A cat asleep on a sofa'}, apiWith(null), rejectFetch, rejectUpload),
    {code:'IMAGE_CHECK_REQUIRED'});
  const dupFile = draft(t, [good, {...good}]);
  await assert.rejects(useImage(dupFile, external, {after:'Intro', alt:'Dog running'}, apiWith(null), rejectFetch, rejectUpload),
    {code:'IMAGE_CANDIDATE_AMBIGUOUS'});
  const inlineFile = draft(t, [legacy, {...good, alt:'Cat'}]);
  await assert.rejects(useImage(inlineFile, external, {after:'Intro', alt:'Dog running'}, apiWith(null), rejectFetch, rejectUpload),
    {code:'IMAGE_CHECK_REQUIRED'});
});

test('refuses a candidate whose other image fields point at a retailer', async t => {
  const item = {...recorded(candidate, 'Intro', 'Dog running'), imageUrl:'https://m.media-amazon.com/images/I/example.jpg'};
  const file = draft(t, [item]);
  await assert.rejects(useImage(file, external, {after:'Intro', alt:'Dog running'}, apiWith(null), rejectFetch, rejectUpload),
    {code:'IMAGE_RETAILER_SOURCE'});
});

test('blocks retailer images before any fetch regardless of licence claims', async t => {
  const opts = {alt:'A dog with a toy', dryRun:true};
  for (const host of ['www.amazon.co.uk','images.amazon.com','m.media-amazon.com','images-amazon.com','ssl-images-amazon.com','www.awin1.com','i.ebayimg.com']) {
    const url = `https://${host}/photo.jpg`;
    await assert.rejects(resolveImage(url, rejectFetch, ''), {code:'IMAGE_RETAILER_SOURCE'});
  }
  const url = 'https://m.media-amazon.com/images/I/example.jpg';
  const item = {url, alt:'A dog with a toy', credit:'Amazon', licence:'Amazon product listing image'};
  const file = draft(t, [item, recorded(item, 'Intro', item.alt)]);
  await assert.rejects(useImage(file, url, opts, apiWith(null), rejectFetch, rejectUpload), {code:'IMAGE_RETAILER_SOURCE'});
  await assert.rejects(useImage(file, url, {...opts, after:'Intro'}, apiWith(null), rejectFetch, rejectUpload), {code:'IMAGE_RETAILER_SOURCE'});
});

test('blocks a retailer redirect without requesting the retailer host', async () => {
  const calls: string[] = [];
  const request: typeof fetch = async (url, options) => {
    calls.push(String(url));
    assert.equal(options?.redirect, 'manual');
    return new Response(null, {status:302, headers:{location:'https://m.media-amazon.com/photo.jpg'}});
  };
  await assert.rejects(resolveImage(direct, request, ''), {code:'IMAGE_RETAILER_SOURCE'});
  assert.deepEqual(calls, [direct]);
});

test('inserts between products after their existing flyball blocks', async t => {
  const file = draft(t, [recorded(assetCandidate, 'One', 'Dogs racing')]);
  const data = {...matter(readFileSync(file, 'utf8')).data, contains_affiliates:true};
  const product = '[buy the toy](https://www.amazon.co.uk/dp/EXAMPLE?tag=example)';
  const comment = '<!-- flyball:block {"_type":"sponsorPlacement","_key":"kept"} -->';
  writeFileSync(file, matter.stringify(`## Gifts\n\n### One\n\n${product}\n\nMore about this pick.\n\n${comment}\n\n### Two\n\n${product}\n`, data));
  const api = {...apiWith({tags:[], creditLine:assetCandidate.credit}), mutate:async () => ({})};
  const opts = {alt:'Dogs racing', after:'One'};
  const result = await useImage(file, assetId, opts, api, rejectFetch, rejectUpload);
  assert.equal(result.position, 'between-products');
  const saved = readFileSync(file, 'utf8');
  assert.match(saved, /"kept"} -->\n\n<!-- flyball:block .*"_type":"image".* -->\n\n### Two/);
  assert.equal((await useImage(file, assetId, opts, api, rejectFetch, rejectUpload)).status, 'already_present');
  assert.equal(readFileSync(file, 'utf8'), saved);
});

test('Unicode separators in alt and credit survive Portable Text parsing and retries', async t => {
  const alt = 'Dogs racing\u2028across a field\u2029after practice';
  const credit = 'Sample Photographer\u2028with permission\u2029Flyball Hub';
  const file = draft(t, [recorded({...assetCandidate, credit, licence:'Confirmed permission'}, 'Intro', alt)]);
  const api = {...apiWith({tags:[], creditLine:credit}), mutate:async () => ({})};
  const opts = {alt, after:'Intro'};
  await useImage(file, assetId, opts, api, rejectFetch, rejectUpload);
  const saved = readFileSync(file, 'utf8');
  const image = toBlocks(matter(saved).content).find(block => block._type === 'image');
  assert.equal(image?.alt, alt);
  assert.equal(image?.caption, credit);
  assert.equal((await useImage(file, assetId, opts, api, rejectFetch, rejectUpload)).status, 'already_present');
  assert.equal(readFileSync(file, 'utf8'), saved);
});

test('refuses to upload when a draft changes during image preparation', async t => {
  const file = draft(t, [recorded(candidate, 'Intro', 'Dog running')]);
  const updated = readFileSync(file, 'utf8') + '\nNew paragraph.\n';
  const api: Sanity = {...apiWith([]), query:async <T>() => {
    writeFileSync(file, updated);
    return [] as T;
  }};
  await assert.rejects(useImage(file, external, {alt:'Dog running', after:'Intro'}, api, pexelsFetch, rejectUpload),
    {code:'IMAGE_DRAFT_CHANGED'});
  assert.equal(readFileSync(file, 'utf8'), updated);
});

test('preserves a draft edited during the Sanity mutation', async t => {
  const file = draft(t, [recorded(assetCandidate, 'Intro', 'Dogs racing')]);
  const updated = readFileSync(file, 'utf8') + '\nNew paragraph.\n';
  const api: Sanity = {...apiWith({tags:[], creditLine:assetCandidate.credit}), mutate:async () => {
    writeFileSync(file, updated);
    return {};
  }};
  await assert.rejects(useImage(file, assetId, {alt:'Dogs racing', after:'Intro'}, api, rejectFetch, rejectUpload),
    {code:'IMAGE_DRAFT_CHANGED'});
  assert.equal(readFileSync(file, 'utf8'), updated);
});
