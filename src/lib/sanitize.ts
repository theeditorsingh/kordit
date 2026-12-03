import { isHexColor } from '@/utils/boardBackground';
import type { CustomFieldDef, CustomFieldValue } from '@/types';

// Card fields arrive straight from the client (or the REST API), so shape-check
// everything before storing it. Shared by server actions and route handlers.

export const MAX_CARD_TITLE = 500;
export const MAX_DESCRIPTION = 20000;
export const MAX_LIST_ITEMS = 50;
export const SAFE_IMAGE_URL = /^https:\/\/[^\s"'()<>\\]+$/;
export const ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;
export const PRIORITIES = ['none', 'urgent', 'high', 'medium', 'low'];
export const MAX_MINUTES = 100000; // ~70 days of effort: plenty, and keeps sums in range

export function isId(value: unknown): value is string {
  return typeof value === 'string' && ID_PATTERN.test(value);
}

export function cleanString(value: unknown, max: number): string {
  return typeof value === 'string' ? value.slice(0, max) : '';
}

/** A date from client input, or null when empty. Throws on anything unparseable. */
export function parseOptionalDate(value: unknown): Date | null {
  if (value === null || value === undefined || value === '') return null;
  if (typeof value !== 'string' && typeof value !== 'number') throw new Error("Invalid date");
  const date = new Date(value);
  if (isNaN(date.getTime())) throw new Error("Invalid date");
  return date;
}

export function cleanLabels(value: unknown) {
  if (!Array.isArray(value)) return [];
  return value.slice(0, MAX_LIST_ITEMS)
    .filter((l): l is Record<string, unknown> => !!l && typeof l === 'object')
    .map((l) => ({
      id: cleanString(l.id, 64),
      name: cleanString(l.name, 50),
      color: typeof l.color === 'string' && isHexColor(l.color) ? l.color : '#0052CC',
    }));
}

export function cleanChecklist(value: unknown) {
  if (!Array.isArray(value)) return [];
  return value.slice(0, 200)
    .filter((i): i is Record<string, unknown> => !!i && typeof i === 'object')
    .map((i) => ({ id: cleanString(i.id, 64), text: cleanString(i.text, 500), done: i.done === true }));
}

// An image attachment used as a card cover (served by /api/attachments/[id])
export const ATTACHMENT_COVER_URL = /^\/api\/attachments\/[A-Za-z0-9_-]{1,64}\?inline=1$/;

export function isSafeCoverImage(url: string) {
  return url.length <= 500 && (SAFE_IMAGE_URL.test(url) || ATTACHMENT_COVER_URL.test(url));
}

export function cleanCoverImage(value: unknown): string {
  const url = typeof value === 'string' ? value.trim() : '';
  if (url && !isSafeCoverImage(url)) throw new Error("Cover image must be an https:// URL");
  return url;
}

export function cleanCoverColor(value: unknown): string {
  const color = typeof value === 'string' ? value : '';
  if (color && !isHexColor(color)) throw new Error("Invalid colour");
  return color;
}

/** Whole minutes in 0..MAX_MINUTES. Throws on anything else. */
export function cleanMinutes(value: unknown): number {
  const n = Math.round(Number(value));
  if (!Number.isFinite(n) || n < 0 || n > MAX_MINUTES) throw new Error("Time must be between 0 and 100000 minutes");
  return n;
}

/**
 * Keeps only values for fields that exist on the board, each checked against its
 * field's type. Empty values are dropped rather than stored.
 */
export function cleanCustomFieldValues(value: unknown, defs: CustomFieldDef[]): Record<string, CustomFieldValue> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  const input = value as Record<string, unknown>;
  const out: Record<string, CustomFieldValue> = {};
  for (const def of defs) {
    const raw = input[def.id];
    if (raw === undefined || raw === null || raw === '') continue;
    switch (def.type) {
      case 'text':
        if (typeof raw === 'string' && raw.trim()) out[def.id] = raw.slice(0, 1000);
        break;
      case 'number': {
        const n = Number(raw);
        if (Number.isFinite(n) && Math.abs(n) < 1e12) out[def.id] = n;
        break;
      }
      case 'date': {
        const d = parseOptionalDate(raw);
        if (d) out[def.id] = d.toISOString();
        break;
      }
      case 'select':
        if (typeof raw === 'string' && def.options.some((o) => o.id === raw)) out[def.id] = raw;
        break;
      case 'checkbox':
        if (raw === true) out[def.id] = true;
        break;
    }
  }
  return out;
}

/** Field definitions as stored (options is JSON), shaped for checking values. */
export function toFieldDefs(rows: { id: string; name: string; type: string; options: unknown }[]): CustomFieldDef[] {
  return rows.map((r) => ({
    id: r.id,
    name: r.name,
    type: r.type as CustomFieldDef['type'],
    options: Array.isArray(r.options) ? (r.options as CustomFieldDef['options']) : [],
  }));
}
