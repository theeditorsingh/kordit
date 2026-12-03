import type { Recurrence } from '@/types';

export const RECURRENCES: { value: Recurrence; label: string }[] = [
  { value: '', label: 'Does not repeat' },
  { value: 'daily', label: 'Every day' },
  { value: 'weekdays', label: 'Every weekday (Mon–Fri)' },
  { value: 'weekly', label: 'Every week' },
  { value: 'biweekly', label: 'Every 2 weeks' },
  { value: 'monthly', label: 'Every month' },
  { value: 'yearly', label: 'Every year' },
];

export function isRecurrence(value: unknown): value is Recurrence {
  return typeof value === 'string' && RECURRENCES.some((r) => r.value === value);
}

export function recurrenceLabel(value: Recurrence | undefined | null): string {
  return RECURRENCES.find((r) => r.value === (value ?? ''))?.label ?? '';
}

/** Days in the month of `year`/`month` (month is 0-based). */
function daysInMonth(year: number, month: number) {
  return new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
}

/**
 * The next date after `from` for a repeat rule, keeping the time of day.
 * Monthly and yearly repeats stay on the same day number, falling back to the
 * month's last day when it is shorter (Jan 31 → Feb 28 → Mar 31 keeps the 31st
 * only when `anchorDay` is given).
 */
export function nextOccurrence(from: Date, rule: Recurrence, anchorDay?: number): Date | null {
  if (!rule) return null;
  const next = new Date(from.getTime());
  switch (rule) {
    case 'daily':
      next.setUTCDate(next.getUTCDate() + 1);
      return next;
    case 'weekdays': {
      do { next.setUTCDate(next.getUTCDate() + 1); } while (next.getUTCDay() === 0 || next.getUTCDay() === 6);
      return next;
    }
    case 'weekly':
      next.setUTCDate(next.getUTCDate() + 7);
      return next;
    case 'biweekly':
      next.setUTCDate(next.getUTCDate() + 14);
      return next;
    case 'monthly':
    case 'yearly': {
      const day = anchorDay ?? from.getUTCDate();
      const months = rule === 'monthly' ? 1 : 12;
      const total = from.getUTCMonth() + months;
      const year = from.getUTCFullYear() + Math.floor(total / 12);
      const month = total % 12;
      next.setUTCDate(1);
      next.setUTCFullYear(year, month, Math.min(day, daysInMonth(year, month)));
      return next;
    }
    default:
      return null;
  }
}

/**
 * Dates for the next copy of a repeating card. Everything moves by the same
 * amount the due date moves, so a start date or reminder keeps its distance.
 * With no due date the next copy is due one period after `completedAt`.
 */
export function shiftForNextOccurrence(
  rule: Recurrence,
  dates: { dueDate: Date | null; startDate: Date | null; reminderAt: Date | null },
  completedAt: Date,
  /** The user's `Date#getTimezoneOffset()`, so weekdays and month days follow their calendar */
  tzOffsetMinutes = 0,
): { dueDate: Date; startDate: Date | null; reminderAt: Date | null } | null {
  const offsetMs = (Number.isFinite(tzOffsetMinutes) ? Math.max(-840, Math.min(840, tzOffsetMinutes)) : 0) * 60_000;
  // Work in "wall clock" time: UTC fields of these dates read as the user's local time
  const toWall = (d: Date) => new Date(d.getTime() - offsetMs);
  const fromWall = (d: Date) => new Date(d.getTime() + offsetMs);

  const base = dates.dueDate ?? completedAt;
  const wallBase = toWall(base);
  const wallDone = toWall(completedAt);
  let wallNext = nextOccurrence(wallBase, rule);
  if (!wallNext) return null;
  // A card completed late should not come back already overdue: skip forward to the future
  let guard = 0;
  while (wallNext.getTime() <= wallDone.getTime() && guard++ < 1000) {
    wallNext = nextOccurrence(wallNext, rule, wallBase.getUTCDate())!;
  }
  const nextDue = fromWall(wallNext);
  const delta = nextDue.getTime() - base.getTime();
  const move = (d: Date | null) => (d ? new Date(d.getTime() + delta) : null);
  return { dueDate: nextDue, startDate: move(dates.startDate), reminderAt: move(dates.reminderAt) };
}
