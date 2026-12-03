import type { Card } from '@/types';

export const DAY_MS = 86_400_000;

/** Local midnight of the day `date` falls on */
export function startOfDay(date: Date | string | number): Date {
  const d = new Date(date);
  d.setHours(0, 0, 0, 0);
  return d;
}

export function addDays(date: Date, days: number): Date {
  const d = new Date(date);
  d.setDate(d.getDate() + days);
  return d;
}

/** Whole calendar days from a to b (DST-safe) */
export function daysBetween(a: Date, b: Date): number {
  return Math.round((startOfDay(b).getTime() - startOfDay(a).getTime()) / DAY_MS);
}

/**
 * The days a card covers on the timeline, or null when it has no dates.
 * One date alone makes a one-day bar. A start after the due date is shown as just the due day.
 */
export function cardSpan(card: Pick<Card, 'startDate' | 'dueDate'>): { start: Date; end: Date } | null {
  const due = card.dueDate ? startOfDay(card.dueDate) : null;
  const start = card.startDate ? startOfDay(card.startDate) : null;
  if (!due && !start) return null;
  if (due && start) return start <= due ? { start, end: due } : { start: due, end: due };
  const only = (due ?? start)!;
  return { start: only, end: only };
}

/**
 * New dates after dragging a bar. `mode` says which part moved: the whole bar, or one end.
 * Keeps the due time of day, and only sets a start date when the bar spans several days
 * (or the card already had one).
 */
export function draggedDates(
  card: Pick<Card, 'startDate' | 'dueDate'>,
  mode: 'move' | 'start' | 'end',
  deltaDays: number,
): { startDate: string | null; dueDate: string | null } | null {
  const span = cardSpan(card);
  if (!span || deltaDays === 0) return null;
  let start = span.start;
  let end = span.end;
  if (mode === 'move') { start = addDays(start, deltaDays); end = addDays(end, deltaDays); }
  if (mode === 'start') start = addDays(start, Math.min(deltaDays, daysBetween(start, end)));
  if (mode === 'end') end = addDays(end, Math.max(deltaDays, -daysBetween(start, end)));

  // Due keeps its time of day; a card with only a start date stays that way when moved
  const withDueTime = (day: Date) => {
    if (!card.dueDate) return day;
    const old = new Date(card.dueDate);
    const d = new Date(day);
    d.setHours(old.getHours(), old.getMinutes(), 0, 0);
    return d;
  };
  const multiDay = daysBetween(start, end) > 0;
  const keepStart = !!card.startDate || multiDay;
  const keepDue = !!card.dueDate || multiDay;
  return {
    startDate: keepStart ? start.toISOString() : null,
    dueDate: keepDue ? withDueTime(end).toISOString() : null,
  };
}
