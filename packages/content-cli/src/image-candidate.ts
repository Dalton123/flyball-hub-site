import { createHash, randomUUID } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import matter from 'gray-matter';
import sharp from 'sharp';
import { imageSubject, inlinePlacement } from './image-layout.js';
import {
  ASSET_ID, ImageSafetyError, LICENSED_CREDIT, UNCONFIRMED, UNKNOWN_LICENCE, downloadSanityImage,
  permissionUnconfirmed, providerLicence, readLicensedAsset, requireLicensedSource, resolveImage, text,
} from './image-source.js';
import { key } from './images.js';
import { jev, type Jev } from './planning/jev.js';
import { client, type Sanity } from './sanity.js';

const criteria = {
  on_topic: 'The actual photo shows the article subject or a clearly related activity, and the alt text accurately describes the photo.',
  off_topic: 'The actual photo shows a different subject, the wrong animal or activity, or conflicts with the alt text.',
  unclear: 'The actual photo is too generic or unclear to establish that it fits the subject and alt text.',
} as const;
type Relevance = keyof typeof criteria;
type Check = {
  model: string; result: Relevance; at: string; subject?: string; imageSha256?: string;
  // What the check was run on. A copied or edited candidate no longer matches and needs a fresh check.
  source?: string; alt?: string; after?: string;
};
export type Candidate = {
  url?: string; imageUrl?: string; asset?: string; assetRef?: string; path?: string; after?: string;
  alt?: string; credit?: string; licence?: string; tags?: string[]; note?: string; checked?: Check;
};

export const candidateFixes = {
  IMAGE_OFF_TOPIC: 'Choose a photo that depicts the post subject, supply descriptive alt text, and retry during drafting.',
  IMAGE_RELEVANCE_UNAVAILABLE: 'Check Jev access or retry during drafting. Record the candidate after the relevance check succeeds.',
};

export function candidateMatches(candidate: Candidate, source: string, after?: string) {
  return candidate && candidate.after === after &&
    [candidate.asset, candidate.assetRef, candidate.url, candidate.imageUrl, candidate.path].includes(source);
}

export function checkedOnTopic(candidate: Candidate) {
  const checked = candidate.checked;
  return checked?.result === 'on_topic' && Boolean(text(checked.model)) && Number.isFinite(Date.parse(checked.at));
}

// True only when the stored check was made for exactly this source, alt text, placement and post subject.
export function checkBinds(candidate: Candidate, source: string, alt: string, after: string | undefined, subject: string) {
  const checked = candidate.checked;
  if (!checked || !checkedOnTopic(candidate)) return false;
  if (candidate.url && (candidate.asset || candidate.assetRef)) return false;
  return checked.source === source && checked.alt === alt && (checked.after ?? undefined) === after &&
    checked.subject === subject && Boolean(checked.imageSha256);
}

export function imageDigest(bytes: Uint8Array) {
  return createHash('sha256').update(bytes).digest('hex');
}

const assetPhoto = async (source: string, api: Sanity, request: typeof fetch) => {
  const asset = await readLicensedAsset(api, source);
  const licence = text(asset.source?.license) || providerLicence(asset.source?.url || '');
  const image = await downloadSanityImage(text(asset.url), request);
  return { ...image, credit: text(asset.creditLine), licence };
};

export async function recordImageCandidate(file: string, source: string, opts: {
  alt: string; after?: string; credit?: string; licence?: string;
}, deps: { ask?: Jev; hasKey?: () => boolean; request?: typeof fetch; api?: Sanity } = {}) {
  requireLicensedSource(source);
  const original = readFileSync(file, 'utf8');
  const draft = matter(original, {});
  const alt = opts.alt.trim();
  if (!alt) throw new ImageSafetyError('Alt text is required');
  if (alt.toLowerCase() === text(draft.data.title).toLowerCase()) {
    throw new ImageSafetyError('Alt text repeats the title; describe what the image shows');
  }
  const subject = imageSubject(draft.data);
  if (!subject) throw new ImageSafetyError('The draft needs a title or primary query for the relevance check');
  const after = opts.after === undefined ? undefined : inlinePlacement(draft.data, draft.content, opts.after).heading;
  const candidates: Candidate[] = Array.isArray(draft.data.image_candidates) ? draft.data.image_candidates : [];
  const matching = candidates.filter(candidate => candidateMatches(candidate, source, after));
  if (matching.some(candidate => permissionUnconfirmed(candidate.tags) || UNCONFIRMED.test([candidate.licence, candidate.credit, candidate.note].join(' ')))) {
    throw new ImageSafetyError('Candidate permission is unconfirmed');
  }

  const unavailable = { status: 'unavailable', file, source, checked: null } as const;
  const hasKey = deps.hasKey ?? (() => Boolean(key('TYPESAFE_API_KEY', 'typesafe/api-key')));
  if (!deps.ask && !hasKey()) return unavailable;

  const request = deps.request ?? fetch;
  const previous = matching[0];
  const image = ASSET_ID.test(source) ? await assetPhoto(source, deps.api ?? client(), request)
    : { ...await resolveImage(source, request, undefined, true), licence: providerLicence(source) };
  if (opts.credit && image.credit && opts.credit.trim() !== image.credit) {
    throw new ImageSafetyError('--credit must match the source credit');
  }
  const credit = image.credit || text(opts.credit) || text(previous?.credit);
  const licence = image.licence || text(opts.licence) || text(previous?.licence) || (LICENSED_CREDIT.test(credit) ? credit : '');
  if (!credit || !licence || UNKNOWN_LICENCE.test(licence) || UNCONFIRMED.test(`${licence} ${credit}`)) {
    throw new ImageSafetyError('Candidate needs a licence or confirmed permission and a credit');
  }
  const bytes = image.bytes;
  if (!bytes) throw new ImageSafetyError('Could not read the image for the relevance check');
  const imageSha256 = imageDigest(bytes);
  let thumbnail: Buffer;
  try {
    thumbnail = await sharp(bytes).rotate().resize(768, 768, { fit: 'contain', background: '#ffffff' }).jpeg().toBuffer();
  } catch {
    throw new ImageSafetyError('Could not decode the image for the relevance check');
  }

  let checked: Check;
  const reference = randomUUID();
  try {
    const decision = await (deps.ask ?? jev)({ subject, alt, photo: reference }, {
      relevance: {
        type: 'choice',
        instructions: 'Judge the actual photograph against the post subject and alt text. Use unclear whenever the fit or the depicted subject is uncertain.',
        criteria,
      },
    }, { [reference]: thumbnail });
    const answer = decision.answers.relevance;
    if (answer?.type !== 'choice' || !Object.hasOwn(criteria, answer.choice ?? '') || !text(decision.model)) return unavailable;
    checked = {
      model: decision.model, result: answer.choice as Relevance, at: new Date().toISOString(), subject, imageSha256,
      source, alt, ...(after && { after }),
    };
  } catch {
    return unavailable;
  }
  if (checked.result !== 'on_topic') return { status: 'off_topic', file, source, checked } as const;
  if (readFileSync(file, 'utf8') !== original) {
    throw new ImageSafetyError('Draft changed while checking the image candidate', 'IMAGE_DRAFT_CHANGED');
  }
  const candidate = {
    ...(ASSET_ID.test(source) ? { asset: source } : { url: source }),
    alt, credit, licence, ...(after && { after }), checked,
  };
  draft.data.image_candidates = [...candidates.filter(item => !matching.includes(item)), candidate];
  writeFileSync(file, matter.stringify(draft.content, draft.data));
  return { status: 'recorded', file, source, candidate, checked } as const;
}
