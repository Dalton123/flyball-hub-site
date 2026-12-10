import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import matter from 'gray-matter';
import { useImage, resolveImage } from '../src/upload.js';

const draft = () => { const dir = mkdtempSync(join(tmpdir(), 'use-')); const file = join(dir, 'post.md'); writeFileSync(file, '---\ntitle: Gifts for dogs\nslug: gifts\n---\n\n## Intro\n\n<!-- flyball:block {"_type":"sponsorPlacement","_key":"s1"} -->\n\nBody.\n'); return { dir, file }; };
const pexelsFetch = (async (url: string) => {
  if (String(url).includes('api.pexels.com')) return new Response(JSON.stringify({ src: { large2x: 'https://images.pexels.com/photos/1/a.jpeg' }, photographer: 'Ann' }), { status: 200 });
  return new Response(new Uint8Array([1, 2, 3]), { status: 200, headers: { 'content-type': 'image/jpeg' } });
}) as typeof fetch;

test('uploads a Pexels photo, records credit and alt, and keeps the body intact', async () => {
  const { dir, file } = draft(); const mutations: any[] = []; let uploaded = 0;
  const api = { query: async () => [], mutate: async (m: any[]) => { mutations.push(...m); return {}; } } as any;
  const r = await useImage(file, 'https://www.pexels.com/photo/dog-by-tree-123/', { alt: 'Puppy beside a tree' }, api, pexelsFetch, async () => { uploaded++; return 'image-' + 'a'.repeat(40) + '-10x10-jpg'; });
  assert.equal(uploaded, 1); assert.equal(r.credit, 'Ann / Pexels, Pexels licence');
  assert.equal(mutations[0].patch.set.altText, 'Puppy beside a tree');
  const saved = matter(readFileSync(file, 'utf8'));
  assert.equal(saved.data.image.asset._ref, r.assetId); assert.equal(saved.data.image.alt, 'Puppy beside a tree');
  assert.ok(saved.content.includes('<!-- flyball:block {"_type":"sponsorPlacement","_key":"s1"} -->'));
  rmSync(dir, { recursive: true });
});

test('reuses a Sanity asset without uploading, and dry runs write nothing', async () => {
  const { dir, file } = draft(); const id = 'image-' + 'b'.repeat(40) + '-1100x572-webp';
  const before = readFileSync(file, 'utf8');
  const dry = await useImage(file, id, { alt: 'Dogs racing', dryRun: true }, {} as any, pexelsFetch, async () => { throw new Error('no upload'); });
  assert.equal(dry.wouldUpload, false); assert.equal(readFileSync(file, 'utf8'), before);
  assert.deepEqual(await resolveImage(id), { assetId: id });
  rmSync(dir, { recursive: true });
});

test('refuses alt text that repeats the title and outside images without credit', async () => {
  const { dir, file } = draft();
  await assert.rejects(useImage(file, 'https://example.com/a.jpg', { alt: 'Gifts for dogs' }, {} as any, pexelsFetch), /repeats the title/);
  await assert.rejects(useImage(file, 'https://example.com/a.jpg', { alt: 'A dog' }, {} as any, pexelsFetch), /--credit/);
  rmSync(dir, { recursive: true });
});
