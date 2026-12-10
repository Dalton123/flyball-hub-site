import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import matter from 'gray-matter';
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
const external = 'https://example.com/a.jpg';
const candidate = {url:external, alt:'Dog running', credit:'Sample Photographer', licence:'Original artwork'};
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
  {name:'an outside source when the draft has no candidate list', source:external, credit:'Sample Photographer / used with permission', error:/draft image candidate/},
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
  const file = draft(t, [{url:external, alt:'Dog running', credit:'Jo / Pexels'}]);
  await assert.rejects(useImage(file, external, {alt:'A dog running', dryRun:true}, apiWith([]), rejectFetch, rejectUpload), /licence/);
});
test('--credit cannot replace a Sanity asset\'s stored credit', async t => {
  const file = draft(t);
  const asset = {tags:[], creditLine:'Jo / Pexels', source:{url:'https://www.pexels.com/photo/dog-1/'}};
  await assert.rejects(useImage(file, assetId, {alt:'Dogs racing', credit:'Anything I like', dryRun:true}, apiWith(asset), rejectFetch, rejectUpload), /stored credit/);
});
test('a Pexels page credit does not license an off-site imageUrl that is actually fetched', async t => {
  const offsite = 'https://cdn.example.net/dog.jpg';
  const file = draft(t, [{url:photo, imageUrl:offsite, alt:'Dog running', credit:'Jo / Pexels'}]);
  await assert.rejects(useImage(file, offsite, {alt:'A dog running', dryRun:true}, apiWith([]), rejectFetch, rejectUpload), /only counts for an image from that site/);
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
