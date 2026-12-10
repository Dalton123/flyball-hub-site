import { test } from 'node:test';
import assert from 'node:assert/strict';
import { headingSlug, lintContent } from '../src/lint.js';

const run = (data: Record<string, any>, body: string) => { const out: string[] = []; lintContent(data, body, r => out.push(r)); return out; };
const ok = { title: 'Short title', description: 'A description that is long enough to sit inside the seventy to one sixty range.' };

test('heading slugs match the site ids', () => {
  assert.equal(headingSlug('Tractive vs Weenect: which GPS tracker should you buy?'), 'tractive-vs-weenect-which-gps-tracker-should-you-buy');
});

test('a clean post raises nothing', () => {
  assert.deepEqual(run(ok, '## Is flyball safe?\n\nFlyball is safe for fit dogs when the club warms them up.\n\n[Learn flyball](/learn-flyball)'), []);
});

test('flags long titles, brand prefixes and description length', () => {
  const r = run({ title: 'Flyball Hub and a very long title that keeps going well past the limit', description: 'Too short' }, '## A\n\nText.');
  assert.ok(r.includes('SEO_TITLE_LENGTH')); assert.ok(r.includes('SEO_TITLE_BRAND')); assert.ok(r.includes('META_DESCRIPTION_LENGTH'));
});

test('question headings need a named, short answer', () => {
  assert.ok(run(ok, '## Can dogs eat grapes?\n\nThey are toxic to dogs.').includes('ANSWER_FIRST'));
  assert.ok(run(ok, '## Can dogs eat grapes?\n\n- No').includes('ANSWER_FIRST'));
});

test('flags US spellings and mixed quotes', () => {
  const r = run(ok, "## A\n\nGood behavior and a favorite toy. Don't mix ‘quotes’.");
  assert.ok(r.includes('UK_SPELLING')); assert.ok(r.includes('MIXED_QUOTES'));
});

test('flags anchor conflicts, repeated targets and broken in-page anchors', () => {
  const r = run({ ...ok, slug: 'post' }, '## Real heading\n\n[flyball](/what-is-flyball) and [flyball](/learn-flyball) and [again](/learn-flyball) and [jump](#missing) and [ok](#real-heading)');
  assert.ok(r.includes('ANCHOR_CONFLICT')); assert.ok(r.includes('INTERNAL_LINK_REPEAT'));
  assert.equal(r.filter(x => x === 'BROKEN_ANCHOR').length, 1);
});

test('flags heavy keyword repetition and alt text that repeats the title', () => {
  const r = run({ ...ok, image: { alt: 'Short title' } }, '## A\n\n' + 'Crate crate crate crate crate crate crate crate crate crate. '.repeat(3) + 'Other words fill the rest of this sentence nicely.');
  assert.ok(r.includes('KEYWORD_DENSITY')); assert.ok(r.includes('IMAGE_ALT_REDUNDANT'));
});
