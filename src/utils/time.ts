/** Cards being created have a temporary browser-made UUID until the server answers. */
export function isTempId(id: string) {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id);
}

/**
 * Reads a duration as people type it: "90", "90m", "1.5h", "1h 30m", "1:30", "2d".
 * A bare number is minutes. A day is 8 working hours. Returns null when unreadable.
 */
export function parseDuration(text: string): number | null {
  const s = text.trim().toLowerCase();
  if (!s) return null;
  const clock = s.match(/^(\d+):([0-5]\d)$/);
  if (clock) return Number(clock[1]) * 60 + Number(clock[2]);
  if (/^\d+(\.\d+)?$/.test(s)) return Math.round(Number(s));
  let total = 0;
  let matched = '';
  // Longer unit names first, so "hours" is not read as "h" + "ours"
  for (const m of s.matchAll(/(\d+(?:\.\d+)?)\s*(days?|d|hours?|hrs?|h|minutes?|mins?|m)/g)) {
    const n = Number(m[1]);
    const unit = m[2][0];
    total += unit === 'd' ? n * 8 * 60 : unit === 'h' ? n * 60 : n;
    matched += m[0];
  }
  // Everything typed must have been understood
  if (!matched || matched.replace(/\s/g, '') !== s.replace(/\s/g, '')) return null;
  return Math.round(total);
}

/** 0 → "0m", 45 → "45m", 90 → "1h 30m", 600 → "10h" */
export function formatMinutes(total: number): string {
  const m = Math.max(0, Math.round(total || 0));
  const h = Math.floor(m / 60);
  const rest = m % 60;
  if (!h) return `${rest}m`;
  return rest ? `${h}h ${rest}m` : `${h}h`;
}

/** Elapsed time for a running timer: "0:04:09" */
export function formatElapsed(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}
