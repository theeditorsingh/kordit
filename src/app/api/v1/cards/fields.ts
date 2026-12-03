/** The card fields the REST API accepts in a create or update body. */
const UPDATABLE = [
  'title', 'description', 'priority', 'dueDate', 'startDate', 'reminderAt', 'labels', 'checklist',
  'assigneeIds', 'customFields', 'recurrence', 'estimateMinutes', 'coverColor', 'coverImage',
] as const;

/**
 * Keeps only known fields. `completed: true|false` is accepted as a shortcut for
 * completedAt (now / null).
 */
export function pickCardUpdates(body: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const key of UPDATABLE) if (body[key] !== undefined) out[key] = body[key];
  if (body.completedAt !== undefined) out.completedAt = body.completedAt;
  else if (typeof body.completed === 'boolean') out.completedAt = body.completed ? new Date().toISOString() : null;
  return out;
}
