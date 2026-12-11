import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import matter from 'gray-matter';
import { imageLayout, inlinePlacement } from '../src/image-layout.js';
import { findImageGaps, lintContent } from '../src/lint.js';
import { judgeImages } from '../src/image-judge.js';
import { readDraft } from '../src/content.js';
import { saveOverlapReceipt } from '../src/overlap/receipt.js';
import type { Jev } from '../src/planning/jev.js';

const assetId = `image-${'a'.repeat(40)}-600x400-jpg`;
const hero = { asset: { _ref: assetId }, alt: 'A dog jumps for a ball' };
const post = { title: 'Dog gifts', slug: 'dog-gifts', description: 'Gift ideas for dogs and their people who spend weekends training together.', image: hero, contains_affiliates: true };
const photo = `<!-- flyball:block ${JSON.stringify({ _type: 'image', asset: hero.asset, alt: hero.alt })} -->`;
const prose = (count: number) => Array.from({ length: count }, () => 'walk').join(' ');
const rule = (body: string) => {
  const notices: { code: string; message: string }[] = [];
  lintContent(post, body, (code, message) => notices.push({ code, message }));
  return notices.filter(({ code }) => code === 'IMAGE_SPACING' || code === 'PRODUCT_RUN_NO_IMAGE');
};
const gaps = (body: string, data = post) => findImageGaps(imageLayout(data, body));

test('image spacing starts above 600 body words and flags only stretches over 400', () => {
  const split = (before: number, after: number) => `## First\n\n${prose(before)}\n\n${photo}\n\n## Second\n\n${prose(after)}`;
  assert.deepEqual(rule(split(401, 199)), []);
  assert.deepEqual(rule(split(400, 201)), []);
  assert.deepEqual(rule(split(401, 200)), [{ code: 'IMAGE_SPACING', message: '"First": 401 body words without an image' }]);
  assert.deepEqual(rule(split(200, 401)), [{ code: 'IMAGE_SPACING', message: '"Second": 401 body words without an image' }]);
  assert.deepEqual(gaps(split(400, 400)), []);
});

test('counts body text and link labels, and resets spacing at each Portable Text image', () => {
  const body = `## First\n\n[label](https://example.com/a/long/path) ${prose(199)}\n\n${prose(201)}\n\n${photo}\n\n${prose(401)}\n\n${photo}`;
  const result = gaps(body);
  assert.deepEqual(result.map(gap => [gap.startHeading, gap.after, gap.wordCount]), [
    ['First', 'First', 401],
    ['First', null, 401],
  ]);
});

const affiliate = '[a toy](https://www.amazon.co.uk/dp/EXAMPLE?tag=example)';
const h3 = (label: string, content = affiliate) => `### ${label}\n\n${content}\n\n`;

test('requires three consecutive affiliate H3 sections and names the run boundaries', () => {
  const pair = h3('One') + h3('Two');
  const three = pair + h3('Three');
  assert.deepEqual(rule(pair), []);
  assert.deepEqual(gaps(three, { ...post, contains_affiliates: false }), []);
  assert.deepEqual(rule(three), [{ code: 'PRODUCT_RUN_NO_IMAGE', message: '"One" through "Three": 3 consecutive product sections without an image' }]);
  assert.deepEqual(rule(pair + '## New group\n\n' + h3('Three')), []);
  assert.deepEqual(rule(pair + h3('An aside', 'General advice.') + h3('Three')), []);
  assert.deepEqual(rule(pair + h3('Three', `${affiliate}\n\n${photo}`)), []);
  assert.deepEqual(rule(h3('Illustrated', `${affiliate}\n\n${photo}`) + three), rule(three));
});

test('detects a Portable Text affiliate mark in a product subsection', () => {
  const special = {
    _type: 'block', style: 'normal', children: [{ _type: 'span', text: 'Partner shop', marks: ['partner'] }],
    markDefs: [{ _key: 'partner', customLink: { isAffiliate: true, external: 'https://example.com/product' } }],
  };
  const body = h3('One') + h3('Two') + '### Three\n\n#### Where to buy\n\n' + `<!-- flyball:block ${JSON.stringify(special)} -->`;
  assert.equal(gaps(body)[0].endHeading, 'Three');
  assert.equal(gaps(body)[0].productCount, 3);
});

const bin = fileURLToPath(new URL('../bin/flyball.js', import.meta.url));
function run(t: TestContext, body: string, command: (file: string) => string[]) {
  const dir = mkdtempSync(join(tmpdir(), 'imagery-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, 'draft.md');
  writeFileSync(file, matter.stringify(body, post));
  const child = spawnSync(process.execPath, [bin, ...command(file), '--json'], { encoding: 'utf8' });
  assert.ifError(child.error);
  return { file, status: child.status, output: JSON.parse(child.stdout) };
}

test('images gaps returns the gift guide anchors and suggests product boundaries and names the post subject', t => {
  // Public headings and paragraph counts from the gift guide, with synthetic prose and links.
  const fixture = new URL('fixtures/december/christmas-gifts-image-layout.json', import.meta.url);
  const outline = JSON.parse(readFileSync(fixture, 'utf8')) as [number, string, number[], boolean?][];
  const body = outline.map(([depth, heading, paragraphs, product]) => {
    const content = paragraphs.map((count, index) => product && index === 0
      ? `[dog toy](https://www.amazon.co.uk/dp/EXAMPLE?tag=example) ${prose(count - 2)}`
      : prose(count)).join('\n\n');
    return `${'#'.repeat(depth)} ${heading}\n\n${content}`;
  }).join('\n\n');
  const { status, output } = run(t, body, file => ['images', 'gaps', file]);
  assert.equal(status, 0);
  assert.deepEqual(output.data.gaps.map((gap: { after: string; wordCount: number; productRun: boolean }) =>
    [gap.after, gap.wordCount, gap.productRun]), [
    ['A puzzle feeder for a rainy day', 1355, false],
    ['KONG Puppy, medium', 482, true],
    ['A puzzle feeder for a rainy day', 184, true],
    ['Tractive smart dog tracker, black', 226, true],
  ]);
  assert.ok(output.data.gaps.every((gap: {position: string}) => gap.position === 'between-products'));
  assert.match(output.data.gaps[0].query, /^dog gifts puzzle feeder/);
  assert.doesNotMatch(output.data.gaps[0].query, /amazon|example|http/);
  const noAnchor = run(t, `## One long paragraph\n\n${prose(601)}`, file => ['images', 'gaps', file]).output;
  assert.equal(noAnchor.data.gaps[0].after, null);
  assert.equal(noAnchor.warnings[0].code, 'IMAGE_GAP_NO_ANCHOR');
  assert.match(noAnchor.next[0], /Keep the approved wording/);
  assert.deepEqual(run(t, '## Short\n\nAn easy walk.', file => ['images', 'gaps', file]).output.data, { gaps: [] });
});

test('validate keeps image spacing advisory in the envelope and help describes the recovery', t => {
  const { file, status, output } = run(t, `## A long section\n\n${prose(601)}\n\n*This post contains affiliate links.*`,
    file => {
      const directory = `${file}.receipts`;
      saveOverlapReceipt({
        version: 2, checkedAt: new Date().toISOString(), rivalFingerprint: 'a'.repeat(64),
        contentHash: readDraft(file).contentHash, model: 'stub', judgements: [], gsc: { available: true },
      }, directory);
      return ['validate', file, '--receipt', directory];
    });
  assert.equal(status, 0);
  assert.equal(output.ok, true);
  const warning = output.warnings.find((item: { code: string }) => item.code === 'IMAGE_SPACING');
  assert.equal(warning.severity, 'warning');
  assert.match(warning.next, /During drafting.*images candidate add/);
  assert.ok(output.next.includes(warning.next));
  const staged = spawnSync(process.execPath, [bin, 'stage', file, '--receipt', `${file}.receipts`, '--dry-run', '--json'],
    { encoding: 'utf8' });
  assert.equal(staged.status, 0);
  assert.equal(JSON.parse(staged.stdout).data.dryRun, true);
  const help = run(t, '', () => ['help']).output.data.commands;
  for (const command of ['images gaps', 'images use', 'images judge', 'images candidate add']) {
    assert.ok(help.find((item: { command: string }) => item.command === command));
  }
  assert.match(help.find((item: { command: string }) => item.command === 'images use').arguments, /--after/);
});

test('asks Jev one Score question with structural data only and returns its fractional score', async () => {
  let calls = 0;
  const probabilities = { '0': 0.1, '1': 0.4, '2': 0.4, '3': 0.1 };
  const ask: Jev = async (state, questions) => {
    calls++;
    assert.deepEqual(state, {
      hero: true,
      sections: [
        { heading: 'Heading 1', level: 3, wordCount: 3, imagesAfterWords: [2], product: true },
        { heading: 'Heading 2', level: 2, wordCount: 605, imagesAfterWords: [], product: false },
      ],
    });
    assert.equal(Object.keys(questions).length, 1);
    assert.equal(questions.visual_rhythm.type, 'score');
    return { model: 'stub', answers: { visual_rhythm: { type: 'score', score: 1.5, probabilities } }, usage: { input_tokens: 1, output_tokens: 1 } };
  };
  const body = h3('Private heading', `${affiliate}\n\n${photo}\n\nSecret\n\n## Private second section\n\n${prose(302)}\n\n${prose(303)}`);
  const result = await judgeImages({ ...post, private_note: 'Keep local' }, body, { ask });
  assert.equal(calls, 1);
  assert.equal(result.data.score, 1.5);
  assert.deepEqual(result.data.probabilities, probabilities);
  assert.equal(result.data.weakestSpots[0].after, 'Private second section');
  assert.deepEqual(result.notices, []);
});

test('returns an advisory warning and local weak spots when Jev is unavailable', async () => {
  const body = `## Long stretch\n\n${prose(650)}`;
  for (const deps of [{ hasKey: () => false }, { ask: async () => { throw new Error('offline response with private diagnostics'); } }]) {
    const result = await judgeImages(post, body, deps);
    assert.equal(result.data.score, null);
    assert.equal(result.data.probabilities, null);
    assert.equal(result.data.weakestSpots[0].wordCount, 650);
    assert.equal(result.notices[0].code, 'IMAGE_JEV_UNAVAILABLE');
    assert.match(result.notices[0].next, /images gaps/);
    assert.doesNotMatch(result.notices[0].message, /private diagnostics/);
  }
});


test('ignores affiliate links in FAQs and filters filler from subject and section queries', () => {
  const questions = h3("Do they need it?") + h3("Can I buy one?") + h3("How much does it cost?");
  for (const heading of ['Frequently asked questions', 'FAQ', 'Gift FAQs']) {
    assert.deepEqual(rule(`## ${heading}\n\n${questions}`), []);
  }
  const body = "## They're really Pugs, yes\n\n" + prose(303) + "\n\n" + prose(303);
  const [gap] = gaps(body, { ...post, title: "Small dogs that don't shed" });
  assert.equal(gap.query, 'small dogs shed pugs');
});

test('allows an H2 before a product run and refuses a placement inside a lone product', () => {
  const body = '## Treats\n\n' + h3('Stick') + h3('Pouch');
  const position = inlinePlacement(post, body, 'Treats');
  assert.equal(position.position, 'before-products');
  assert.match(body.slice(position.offset), /^\n\n### Stick/);
  assert.throws(() => inlinePlacement(post, body, 'Pouch'), {code:'IMAGE_HEADING_NO_PARAGRAPH'});
});

test('judge warns when the Score probability spread is incomplete', async () => {
  const incomplete: Jev = async () => ({
    model: 'stub', answers: { visual_rhythm: { type: 'score', score: 1, probabilities: {'0':0, '1':0.5, '2':0, '3':0} } },
    usage: {input_tokens:1, output_tokens:1},
  });
  const result = await judgeImages(post, '## First\n\nSome text.', {ask:incomplete});
  assert.equal(result.data.score, null);
  assert.equal(result.notices[0].code, 'IMAGE_JEV_UNAVAILABLE');
  assert.match(result.notices[0].next, /retrying images judge/);
});
