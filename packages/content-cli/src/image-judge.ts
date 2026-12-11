import { imageLayout, imageOutline } from './image-layout.js';
import { findImageGaps } from './lint.js';
import { key } from './images.js';
import { jev, type Jev } from './planning/jev.js';
import type { Notice } from './overlap/decisions.js';
import type { Doc } from './sanity.js';

const rhythmQuestion = {
  visual_rhythm: {
    type: 'score',
    instructions: 'How well do the image positions pace this article? The hero appears before the body. Each section lists its word count and the word offsets of images within it. Consider long stretches without an image, runs of product sections and images crowded together. Headings are generic labels.',
    criteria: [
      'Very uneven pacing, with long stretches or product runs lacking visual breaks.',
      'Uneven pacing, with multiple sections that would benefit from a visual break.',
      'Mostly balanced pacing, with a few clearly weak spots.',
      'Well-paced throughout, with visual breaks where they help the reader.',
    ],
  },
};

export const imageJudgeFixes = {
  IMAGE_JEV_UNAVAILABLE: 'Review images gaps locally, or check the Jev key and service before retrying images judge.',
};

export async function judgeImages(data: Doc, body: string, deps: { ask?: Jev; hasKey?: () => boolean } = {}) {
  const layout = imageLayout(data, body);
  const weakestSpots = findImageGaps(layout)
    .sort((a, b) => b.wordCount - a.wordCount || b.productCount - a.productCount)
    .slice(0, 3);
  const unavailable = (message: string) => ({
    data: { score: null, probabilities: null, model: null, weakestSpots },
    notices: [{ code: 'IMAGE_JEV_UNAVAILABLE', severity: 'warning', message, next: imageJudgeFixes.IMAGE_JEV_UNAVAILABLE }] satisfies Notice[],
  });
  const hasKey = deps.hasKey ?? (() => Boolean(key('TYPESAFE_API_KEY', 'typesafe/api-key')));
  if (!deps.ask && !hasKey()) return unavailable('No Jev key is configured.');
  try {
    const result = await (deps.ask ?? jev)(imageOutline(layout), rhythmQuestion);
    const answer = result.answers.visual_rhythm;
    const probabilities = answer?.probabilities;
    const scale = rhythmQuestion.visual_rhythm.criteria.map((_, index) => index);
    if (answer?.type !== 'score' || typeof answer.score !== 'number' || !Number.isFinite(answer.score) || answer.score < 0 || answer.score > scale.length - 1 ||
        typeof result.model !== 'string' || !result.model.trim() || !probabilities ||
        !scale.every(index => Number.isFinite(probabilities[index]) && probabilities[index] >= 0 && probabilities[index] <= 1) ||
        Math.abs(scale.reduce((total, index) => total + probabilities[index], 0) - 1) > 0.025) {
      return unavailable('Jev returned an incomplete visual rhythm score.');
    }
    return { data: { score: answer.score, probabilities, model: result.model, weakestSpots }, notices: [] };
  } catch {
    return unavailable('Jev could not score the layout.');
  }
}
