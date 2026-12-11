import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import matter from 'gray-matter';
import sharp from 'sharp';
import { recordImageCandidate } from '../src/image-candidate.js';
import { useImage } from '../src/upload.js';
import type { Sanity } from '../src/sanity.js';
import type { Jev } from '../src/planning/jev.js';

const source = 'https://images.pexels.com/photos/345/example.jpeg';
const credit = 'Test Photographer / Pexels';
const opts = { alt: 'Two dogs looking at a treat', after: 'Play ideas', credit };
const bin = fileURLToPath(new URL('../bin/flyball.js', import.meta.url));
const makePhoto = (background = 'orange') => sharp({
  create: {width:500, height:300, channels:3, background},
}).jpeg().toBuffer();
const body = '\n## Play ideas\n\nChoose a toy the dog enjoys.\n';
function draft(t: TestContext, data: Record<string,unknown> = {}) {
  const directory = mkdtempSync(join(tmpdir(), 'image-candidate-'));
  t.after(() => rmSync(directory, {recursive:true, force:true}));
  const file = join(directory, 'draft.md');
  writeFileSync(file, matter.stringify(body, {
    title: 'Gift ideas', primary_query: 'gifts for active dogs', author_email: 'private@example.test', ...data,
  }));
  return file;
}
function decision(choice: string): Awaited<ReturnType<Jev>> {
  return {
    model:'jev-stub', answers:{relevance:{type:'choice', choice}}, usage:{input_tokens:1, output_tokens:1},
  };
}
const response = (photo: Buffer) => new Response(new Uint8Array(photo), {headers:{'content-type':'image/jpeg'}});
const noSanity: Sanity = {
  query:async () => { throw new Error('unexpected Sanity query'); },
  mutate:async () => { throw new Error('unexpected Sanity mutation'); },
};

test('records only an on-topic choice and sends the actual photo with the subject and alt', async t => {
  const file = draft(t);
  const photo = await makePhoto();
  let checked = 0;
  const result = await recordImageCandidate(file, source, opts, {
    ask:async (state, questions, assets) => {
      checked++;
      const [reference] = Object.keys(assets ?? {});
      assert.deepEqual(state, {subject:'gifts for active dogs', alt:opts.alt, photo:reference});
      const metadata = await sharp(assets![reference]).metadata();
      assert.equal(metadata.format, 'jpeg');
      assert.equal(metadata.width, 768);
      assert.equal(questions.relevance.type, 'choice');
      assert.deepEqual(Object.keys(questions.relevance.criteria as object), ['on_topic','off_topic','unclear']);
      return decision('on_topic');
    },
    request:async () => response(photo), api:noSanity,
  });
  assert.equal(result.status, 'recorded');
  assert.equal(checked, 1);
  const written = matter(readFileSync(file, 'utf8'));
  assert.equal(written.content, body);
  assert.deepEqual(written.data.image_candidates[0], {
    url:source, alt:opts.alt, after:opts.after, credit, licence:'Pexels License: https://www.pexels.com/license/',
    checked:result.checked,
  });
  assert.equal(result.checked?.result, 'on_topic');
  assert.equal(result.checked?.model, 'jev-stub');
  assert.ok(Number.isFinite(Date.parse(result.checked!.at)));

  const changed = await makePhoto('blue');
  await assert.rejects(useImage(file, source, opts, noSanity, async () => response(changed)),
    {code:'IMAGE_CANDIDATE_CHANGED'});
});

test('refuses off-topic, unclear, and unavailable decisions without editing the draft', async t => {
  const file = draft(t);
  const original = readFileSync(file, 'utf8');
  const photo = await makePhoto();
  for (const judgement of ['off_topic', 'unclear', 'offline', 'invalid']) {
    const result = await recordImageCandidate(file, source, opts, {
      request:async () => response(photo), ask:async () => {
        if (judgement === 'offline') throw new Error('unavailable');
        return decision(judgement);
      },
    });
    if (judgement === 'offline' || judgement === 'invalid') {
      assert.equal(result.status, 'unavailable');
      assert.equal(result.checked, null);
    } else {
      assert.equal(result.status, 'off_topic');
      assert.equal(result.checked?.result, judgement);
    }
    assert.equal(readFileSync(file, 'utf8'), original);
  }
  const result = await recordImageCandidate(file, source, opts, {
    hasKey:() => false, request:async () => { throw new Error('unexpected download'); },
  });
  assert.equal(result.status, 'unavailable');
  assert.equal(readFileSync(file, 'utf8'), original);
});

test('candidate add returns an actionable warning and error when Jev is unavailable', async t => {
  const file = draft(t);
  const original = readFileSync(file, 'utf8');
  const photo = (await makePhoto()).toString('base64');
  const mock = `globalThis.fetch = async () => new Response(Buffer.from('${photo}', 'base64'), {headers:{'content-type':'image/jpeg'}})`;
  const child = spawnSync(process.execPath, ['--import', `data:text/javascript,${encodeURIComponent(mock)}`, bin,
    'images', 'candidate', 'add', file, source, '--alt', opts.alt, '--after', opts.after, '--credit', credit, '--json'], {
    encoding:'utf8', env:{...process.env, TYPESAFE_API_KEY:'stub', FLYBALL_JEV_SPEND_CAP:'0'},
  });
  assert.ifError(child.error);
  assert.equal(child.status, 1);
  const result = JSON.parse(child.stdout);
  assert.equal(result.code, 'IMAGE_RELEVANCE_UNAVAILABLE');
  assert.equal(result.warnings[0].code, result.code);
  assert.match(result.warnings[0].next, /during drafting/);
  assert.deepEqual(result.next, [result.warnings[0].next]);
  assert.equal(readFileSync(file, 'utf8'), original);
});

test('allows a legacy hero with a warning', async t => {
  const photo = (await makePhoto()).toString('base64');
  const file = draft(t, {image_candidates:[{url:source, alt:opts.alt, credit, licence:'Pexels License'}]});
  const mock = `globalThis.fetch = async (url) => String(url).startsWith('https://images.pexels.com/')
    ? new Response(Buffer.from('${photo}', 'base64'), {headers:{'content-type':'image/jpeg'}})
    : Response.json({result:[]})`;
  const child = spawnSync(process.execPath, ['--import', `data:text/javascript,${encodeURIComponent(mock)}`, bin,
    'images', 'use', file, source, '--alt', opts.alt, '--dry-run', '--json'], {
    encoding:'utf8', env:{...process.env, SANITY_API_READ_TOKEN:'stub'},
  });
  assert.ifError(child.error);
  assert.equal(child.status, 0);
  const result = JSON.parse(child.stdout);
  assert.equal(result.ok, true);
  assert.equal(result.data.wouldUpload, true);
  assert.equal(result.warnings[0].code, 'IMAGE_HERO_UNCHECKED');
  assert.match(result.warnings[0].next, /images candidate add/);
});

test('stores what the check was run on, so a copied check no longer matches', async t => {
  const file = draft(t);
  const photo = await makePhoto();
  const result = await recordImageCandidate(file, source, opts, {ask:async () => decision('on_topic'), request:async () => response(photo)});
  assert.equal(result.status, 'recorded');
  assert.equal(result.checked?.source, source);
  assert.equal(result.checked?.alt, opts.alt);
  assert.equal(result.checked?.after, opts.after);
});

test('refuses a decision with no model and leaves the draft untouched', async t => {
  const file = draft(t);
  const original = readFileSync(file, 'utf8');
  const photo = await makePhoto();
  const result = await recordImageCandidate(file, source, opts, {
    ask:async () => ({...decision('on_topic'), model:''}), request:async () => response(photo),
  });
  assert.equal(result.status, 'unavailable');
  assert.equal(readFileSync(file, 'utf8'), original);
});

test('refuses to record when the draft changes during the check', async t => {
  const file = draft(t);
  const photo = await makePhoto();
  await assert.rejects(recordImageCandidate(file, source, opts, {
    ask:async () => { writeFileSync(file, readFileSync(file, 'utf8') + '\nEdited.\n'); return decision('on_topic'); },
    request:async () => response(photo),
  }), {code:'IMAGE_DRAFT_CHANGED'});
  assert.match(readFileSync(file, 'utf8'), /Edited\./);
  assert.doesNotMatch(readFileSync(file, 'utf8'), /image_candidates/);
});
