import { readFileSync } from 'node:fs';
import { normal } from '../overlap/gsc.js';
import { MeasurementError } from './errors.js';

type PlanFields = {
  id?: string;
  candidate_id?: string;
  date?: string;
  status?: string;
  type?: string;
  title?: string;
  published_at?: string;
  slug?: string;
  target_slug?: string;
  target_url?: string;
  url?: string;
  draft?: string;
};

type PlanSlot = PlanFields & {candidate?: PlanFields};

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value));
}

const slotFields = ['id', 'candidate_id', 'date', 'status', 'type', 'title', 'published_at', 'slug', 'target_slug', 'target_url', 'url', 'draft'] as const;

function readSlots(value: unknown): PlanFields[] {
  if (!Array.isArray(value)) throw new Error('Expected slots');
  return value.map(slot => {
    if (!isRecord(slot)) throw new Error('Expected a slot object');
    const parsed: PlanFields = {};
    for (const field of slotFields) {
      const entry = slot[field];
      if (entry == null) continue;
      if (typeof entry !== 'string') throw new Error('Expected text in slot');
      parsed[field] = entry.trim() || undefined;
    }
    return parsed;
  });
}

export function readMeasurementPlan(file: string, optional = false) {
  try {
    const value: unknown = JSON.parse(readFileSync(file, 'utf8'));
    if (!isRecord(value)) throw new Error('Expected a plan object');
    const slots = Array.isArray(value.weeks)
      ? value.weeks.flatMap(week => readSlots(isRecord(week) && week.slots))
      : readSlots(value.slots);
    const candidates = new Map(readSlots(value.candidates ?? []).flatMap(candidate =>
      candidate.id ? [[candidate.id, candidate] as const] : []));
    return slots.map(slot => ({...slot, candidate:candidates.get(slot.candidate_id ?? slot.id ?? '')}));
  } catch (error) {
    if (optional && (error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw new MeasurementError('MEASUREMENT_PLAN_INVALID', 'The measurement plan could not be read.');
  }
}

export const planSlotLabel = (slot: PlanSlot) =>
  slot.id ?? slot.candidate_id ?? slot.target_slug ?? slot.title ?? slot.date ?? 'Unidentified plan slot';

export const planTargets = (slot: PlanSlot) => [slot, slot.candidate].flatMap(source =>
  [source?.url, source?.target_url, source?.target_slug, source?.slug].filter(target => target !== undefined));

export const matchesPlanSlot = (slot: PlanSlot, path: string) =>
  planTargets(slot).some(target => matchesPlanTarget(target, path));

export function matchesPlanTarget(target: string, path: string) {
  if (!target.includes('/')) return path.split('/').at(-1) === target;
  try {
    const url = new URL(target, 'https://www.flyballhub.com');
    return ['flyballhub.com', 'www.flyballhub.com'].includes(url.hostname) && normal(url.href) === path;
  } catch {
    return false;
  }
}
