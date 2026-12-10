export type DateRange = {start: string; end: string};

export const gscLagDays = 3;
const dayMs = 86_400_000;
const pacificDate = new Intl.DateTimeFormat('en-CA', {
  timeZone:'America/Los_Angeles', year:'numeric', month:'2-digit', day:'2-digit',
});

export const searchDate = (date: Date) => pacificDate.format(date);
export const shiftDate = (day: string, days: number) =>
  new Date(Date.parse(day) + days * dayMs).toISOString().slice(0, 10);

export function isDay(value: unknown): value is string {
  return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)
    && Number.isFinite(Date.parse(value)) && shiftDate(value, 0) === value;
}

export function sourceDate(value?: string) {
  if (isDay(value)) return value;
  const timestamp = new Date(value ?? '');
  return Number.isFinite(timestamp.getTime()) ? searchDate(timestamp) : undefined;
}

export function rangeEnding(end: string, days: number): DateRange {
  return {start:shiftDate(end, 1 - days), end};
}

export function oldestSearchDate(today: string) {
  const date = new Date(today);
  const day = date.getUTCDate();
  date.setUTCDate(1);
  date.setUTCMonth(date.getUTCMonth() - 16);
  const monthEnd = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 0)).getUTCDate();
  date.setUTCDate(Math.min(day, monthEnd));
  return date.toISOString().slice(0, 10);
}
