import type { Result } from '../planning/jev.js';
import { relationshipCriteria, verdict, type Relationship } from '../planning/questions.js';
import type { Rival } from './retrieval.js';

export const overlapFixes = {
  INTENT_OVERLAP: 'Refresh the existing page, or merge the coverage and redirect a redundant URL.',
  INTENT_OVERLAP_REVIEW: 'Give each page a distinct angle and add links in both directions. Ask for an editorial decision if the angles still overlap.',
  LINK_SUGGESTED: 'Add links in both directions.',
  OVERLAP_RECEIPT_REQUIRED: 'Run overlap <file> using the same receipt directory, then retry.',
  OVERLAP_RECEIPT_INVALID: 'Run overlap <file> with Search Console query/page rows available; it replaces the receipt named in the message. If the file is under staged/, also run stage <file> again.',
  OVERLAP_GSC_UNAVAILABLE: 'Run audit first to cache Search Console query/page rows, then rerun overlap.',
  OVERLAP_JEV_FAILED: 'Check the Jev response or service configuration, then rerun overlap.',
  OVERLAP_BYPASS_DENIED: 'Run overlap <file> to obtain a valid receipt.',
  OVERLAP_GSC_REQUIRED: 'Run audit to cache query/page rows or pass --gsc <file> with those rows.',
  POSSIBLE_OVERLAP: 'Run overlap <file> and review the rival evidence.',
} as const;

export type Judgement = {rival: Rival; model: string; answers: Result['answers']};
type Code = 'INTENT_OVERLAP' | 'INTENT_OVERLAP_REVIEW' | 'LINK_SUGGESTED';
export type Notice = {code: string; severity: 'error' | 'warning' | 'info'; message: string; next: string; rival?: string};

export function decide({rival, answers}: Judgement): Notice | undefined {
  const choice = answers.relationship;
  const oneResult = answers.one_result;
  if (choice?.type !== 'choice' || typeof choice.choice !== 'string' || !Object.hasOwn(relationshipCriteria, choice.choice) ||
      oneResult?.type !== 'noul' || typeof oneResult.noul !== 'number') throw new Error('Invalid Jev overlap answers');
  const relationship = choice.choice as Relationship;
  const probabilities = Object.keys(relationshipCriteria).map(option => choice.probabilities?.[option]);
  const probability = choice.probabilities?.[relationship];
  if (typeof probability !== 'number' || probabilities.some(value =>
      typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > probability || value > 1)) {
    throw new Error('Invalid Jev relationship probabilities');
  }
  const choiceVerdict = verdict(probability);
  verdict(oneResult.noul);
  const code: Code | undefined =
    relationship === 'same_intent' && choiceVerdict === 'yes' ? 'INTENT_OVERLAP'
    : relationship === 'overlapping' || relationship === 'same_intent' || choiceVerdict !== 'yes' ? 'INTENT_OVERLAP_REVIEW'
    : relationship === 'complementary' ? 'LINK_SUGGESTED'
    : undefined;
  if (!code) return undefined;
  const name = rival.path || (rival.date ? `the ${rival.date} slot (${rival.title})` : rival.title);
  const next = code === 'INTENT_OVERLAP' && rival.path ? `Refresh ${name} instead, or merge coverage and redirect a redundant URL.`
    : code === 'INTENT_OVERLAP' ? `Combine this coverage with ${name}.`
    : code === 'INTENT_OVERLAP_REVIEW' ? `Give this draft and ${name} distinct angles, then link both ways. Ask Dalton to review if the angles still overlap.`
    : `Add links between the draft and ${name}.`;
  return {
    code, next, rival:rival.id,
    severity:code === 'INTENT_OVERLAP' ? 'error' : code === 'INTENT_OVERLAP_REVIEW' ? 'warning' : 'info',
    message:`Jev classified ${name} as ${relationship.replaceAll('_',' ')}.`,
  };
}

export class OverlapError extends Error {
  next: string;
  constructor(public code: keyof typeof overlapFixes, message: string, next: string = overlapFixes[code]) {
    super(message);
    this.next = next;
  }
}
