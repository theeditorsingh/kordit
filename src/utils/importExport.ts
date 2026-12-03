/**
 * Board import and export. Everything here is pure (no React, no server), so the
 * browser can parse a file before anything is sent and tests can run it directly.
 *
 * Every import format is turned into one plain shape, `ImportedBoard`, which the
 * server checks again before creating anything.
 */
import type { Board, Card, Priority } from '@/types';

export interface ImportedCard {
  title: string;
  description?: string;
  priority?: Priority;
  dueDate?: string | null;
  startDate?: string | null;
  labels?: { name: string; color: string }[];
  checklist?: { text: string; done: boolean }[];
  completed?: boolean;
}

export interface ImportedColumn {
  title: string;
  color?: string;
  cards: ImportedCard[];
}

export interface ImportedBoard {
  title: string;
  columns: ImportedColumn[];
}

// columns matches createBoardAction's limit for a new board
export const IMPORT_LIMITS = { columns: 20, cardsPerColumn: 1000, totalCards: 5000 } as const;

const PRIORITY_VALUES: Priority[] = ['none', 'urgent', 'high', 'medium', 'low'];
const COLUMN_COLORS = ['#0052CC', '#FF991F', '#6554C0', '#36B37E', '#00B8D9', '#FF5630', '#FFC400', '#172B4D'];

// Trello's named label colours → hex
const TRELLO_COLORS: Record<string, string> = {
  green: '#36B37E', yellow: '#FFC400', orange: '#FF991F', red: '#FF5630', purple: '#6554C0',
  blue: '#0052CC', sky: '#00B8D9', lime: '#7AB648', pink: '#E774BB', black: '#172B4D',
};

function asPriority(value: unknown): Priority {
  const v = String(value ?? '').trim().toLowerCase();
  return (PRIORITY_VALUES as string[]).includes(v) ? (v as Priority) : 'none';
}

function asIsoDate(value: unknown): string | null {
  if (value === null || value === undefined || value === '') return null;
  const d = new Date(String(value));
  return isNaN(d.getTime()) ? null : d.toISOString();
}

function str(value: unknown): string {
  return typeof value === 'string' ? value : value === null || value === undefined ? '' : String(value);
}

// ── Detect + parse ──────────────────────────────────────────────────────────

/** Parses a file's text into a board, working out the format from its content. Throws a readable Error. */
export function parseImportFile(fileName: string, text: string): ImportedBoard {
  const trimmed = text.replace(/^﻿/, '').trim();
  if (!trimmed) throw new Error('The file is empty.');
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    let json: unknown;
    try { json = JSON.parse(trimmed); } catch { throw new Error('The file looks like JSON but could not be read.'); }
    if (json && typeof json === 'object' && !Array.isArray(json)) {
      const obj = json as Record<string, unknown>;
      if (obj.format === 'kordit-board') return parseKorditJson(obj);
      if (Array.isArray(obj.lists) && Array.isArray(obj.cards)) return parseTrelloJson(obj);
    }
    throw new Error('Unrecognised JSON. Use a Kordit export or a Trello board export.');
  }
  const baseName = fileName.replace(/\.[^.]+$/, '') || 'Imported board';
  return parseCsv(trimmed, baseName);
}

// Kordit's own export (see exportBoardJson)
function parseKorditJson(obj: Record<string, unknown>): ImportedBoard {
  const board = (obj.board ?? {}) as Record<string, unknown>;
  const columns = Array.isArray(board.columns) ? board.columns : [];
  return {
    title: str(board.title) || 'Imported board',
    columns: columns.map((c) => {
      const col = (c ?? {}) as Record<string, unknown>;
      const cards = Array.isArray(col.cards) ? col.cards : [];
      return {
        title: str(col.title) || 'Untitled',
        color: str(col.color) || undefined,
        cards: cards.map((raw) => {
          const card = (raw ?? {}) as Record<string, unknown>;
          return {
            title: str(card.title),
            description: str(card.description),
            priority: asPriority(card.priority),
            dueDate: asIsoDate(card.dueDate),
            startDate: asIsoDate(card.startDate),
            completed: !!card.completedAt || card.completed === true,
            labels: (Array.isArray(card.labels) ? card.labels : []).map((l) => ({ name: str((l as Record<string, unknown>)?.name), color: str((l as Record<string, unknown>)?.color) || '#0052CC' })),
            checklist: (Array.isArray(card.checklist) ? card.checklist : []).map((i) => ({ text: str((i as Record<string, unknown>)?.text), done: (i as Record<string, unknown>)?.done === true })),
          };
        }),
      };
    }),
  };
}

// Trello: Board menu → Print, export and share → Export as JSON
function parseTrelloJson(obj: Record<string, unknown>): ImportedBoard {
  type TList = { id: string; name: string; closed?: boolean; pos?: number };
  type TLabel = { id: string; name?: string; color?: string | null };
  type TCard = { id: string; name: string; desc?: string; idList: string; closed?: boolean; due?: string | null; start?: string | null; dueComplete?: boolean; pos?: number; idLabels?: string[]; labels?: TLabel[]; idChecklists?: string[] };
  type TChecklist = { id: string; idCard: string; checkItems?: { name: string; state: string; pos?: number }[] };

  const lists = (obj.lists as TList[]).filter((l) => l && !l.closed).sort((a, b) => (a.pos ?? 0) - (b.pos ?? 0));
  const cards = (obj.cards as TCard[]).filter((c) => c && !c.closed).sort((a, b) => (a.pos ?? 0) - (b.pos ?? 0));
  const boardLabels = new Map(((obj.labels as TLabel[]) ?? []).map((l) => [l.id, l]));
  const checklists = ((obj.checklists as TChecklist[]) ?? []);
  const checklistsByCard = new Map<string, TChecklist[]>();
  for (const cl of checklists) {
    if (!checklistsByCard.has(cl.idCard)) checklistsByCard.set(cl.idCard, []);
    checklistsByCard.get(cl.idCard)!.push(cl);
  }

  return {
    title: str(obj.name) || 'Trello board',
    columns: lists.map((list, i) => ({
      title: list.name || 'Untitled',
      color: COLUMN_COLORS[i % COLUMN_COLORS.length],
      cards: cards.filter((c) => c.idList === list.id).map((c) => {
        const labels = (c.labels ?? (c.idLabels ?? []).map((id) => boardLabels.get(id)).filter(Boolean) as TLabel[])
          .map((l) => ({ name: l.name || l.color || 'Label', color: TRELLO_COLORS[l.color ?? ''] ?? '#8993A4' }));
        const checklist = (checklistsByCard.get(c.id) ?? []).flatMap((cl) =>
          [...(cl.checkItems ?? [])].sort((a, b) => (a.pos ?? 0) - (b.pos ?? 0)).map((item) => ({ text: item.name, done: item.state === 'complete' })));
        return {
          title: c.name,
          description: c.desc ?? '',
          dueDate: asIsoDate(c.due),
          startDate: asIsoDate(c.start),
          completed: !!c.dueComplete,
          labels,
          checklist,
        };
      }),
    })),
  };
}

// ── CSV ─────────────────────────────────────────────────────────────────────

/** RFC 4180 CSV: quoted fields, "" escapes, commas and newlines inside quotes. */
export function parseCsvRows(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"') {
        if (text[i + 1] === '"') { field += '"'; i++; } else quoted = false;
      } else if (ch === '\r') {
        // Line breaks inside a cell become plain \n (Excel writes \r\n)
        field += '\n';
        if (text[i + 1] === '\n') i++;
      } else field += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ',') { row.push(field); field = ''; }
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      row.push(field); field = '';
      if (row.some((cell) => cell !== '')) rows.push(row);
      row = [];
    } else field += ch;
  }
  row.push(field);
  if (row.some((cell) => cell !== '')) rows.push(row);
  return rows;
}

const HEADER_ALIASES: Record<string, string[]> = {
  title: ['title', 'name', 'card', 'card name', 'task', 'summary'],
  column: ['column', 'list', 'status', 'stage', 'list name'],
  description: ['description', 'desc', 'details', 'notes'],
  priority: ['priority'],
  dueDate: ['due', 'due date', 'duedate', 'deadline'],
  startDate: ['start', 'start date', 'startdate'],
  labels: ['labels', 'label', 'tags'],
  completed: ['completed', 'done', 'complete'],
  checklist: ['checklist', 'subtasks'],
};

function parseCsv(text: string, fallbackTitle: string): ImportedBoard {
  const rows = parseCsvRows(text);
  if (rows.length < 2) throw new Error('The CSV needs a header row and at least one card.');
  const header = rows[0].map((h) => h.trim().toLowerCase());
  const index: Record<string, number> = {};
  for (const [key, aliases] of Object.entries(HEADER_ALIASES)) {
    const i = header.findIndex((h) => aliases.includes(h));
    if (i !== -1) index[key] = i;
  }
  if (index.title === undefined) throw new Error('The CSV needs a "Title" column (or Name / Card / Task).');

  const columns = new Map<string, ImportedColumn>();
  const cell = (row: string[], key: string) => (index[key] !== undefined ? (row[index[key]] ?? '').trim() : '');
  for (const row of rows.slice(1)) {
    const title = cell(row, 'title');
    if (!title) continue;
    const columnTitle = cell(row, 'column') || 'To Do';
    if (!columns.has(columnTitle)) {
      columns.set(columnTitle, { title: columnTitle, color: COLUMN_COLORS[columns.size % COLUMN_COLORS.length], cards: [] });
    }
    const doneText = cell(row, 'completed').toLowerCase();
    columns.get(columnTitle)!.cards.push({
      title,
      description: cell(row, 'description'),
      priority: asPriority(cell(row, 'priority')),
      dueDate: asIsoDate(cell(row, 'dueDate')),
      startDate: asIsoDate(cell(row, 'startDate')),
      completed: ['yes', 'true', '1', 'done', 'x', 'y'].includes(doneText),
      labels: cell(row, 'labels').split(/[;|,]/).map((s) => s.trim()).filter(Boolean)
        .map((name, i) => ({ name, color: COLUMN_COLORS[i % COLUMN_COLORS.length] })),
      checklist: cell(row, 'checklist').split(/[;|]/).map((s) => s.trim()).filter(Boolean)
        .map((text) => ({ text: text.replace(/^\[x\]\s*/i, '').replace(/^\[ \]\s*/, ''), done: /^\[x\]/i.test(text) })),
    });
  }
  if (columns.size === 0) throw new Error('No cards found in the CSV.');
  return { title: fallbackTitle, columns: [...columns.values()] };
}

/** Total card count, for the preview before importing */
export function countImportedCards(board: ImportedBoard) {
  return board.columns.reduce((n, c) => n + c.cards.length, 0);
}

// ── Export ──────────────────────────────────────────────────────────────────

function cardsInOrder(board: Board): { columnTitle: string; card: Card }[] {
  return board.columns.flatMap((col) => col.cardIds.map((id) => board.cards[id]).filter(Boolean).map((card) => ({ columnTitle: col.title, card })));
}

/** A complete, re-importable JSON snapshot of the board (no member data). */
export function exportBoardJson(board: Board): string {
  const fieldName = new Map((board.customFields ?? []).map((f) => [f.id, f]));
  return JSON.stringify({
    format: 'kordit-board',
    version: 1,
    exportedAt: new Date().toISOString(),
    board: {
      title: board.title,
      customFields: (board.customFields ?? []).map((f) => ({ name: f.name, type: f.type, options: f.options })),
      columns: board.columns.map((col) => ({
        title: col.title,
        color: col.color,
        wipLimit: col.wipLimit ?? 0,
        cards: col.cardIds.map((id) => board.cards[id]).filter(Boolean).map((card) => ({
          title: card.title,
          description: card.description,
          priority: card.priority,
          dueDate: card.dueDate,
          startDate: card.startDate ?? null,
          completedAt: card.completedAt ?? null,
          recurrence: card.recurrence ?? '',
          estimateMinutes: card.estimateMinutes ?? 0,
          timeSpentMinutes: card.timeSpentMinutes ?? 0,
          labels: card.labels.map((l) => ({ name: l.name, color: l.color })),
          checklist: card.checklist.map((i) => ({ text: i.text, done: i.done })),
          customFields: Object.fromEntries(Object.entries(card.customFields ?? {})
            .filter(([id]) => fieldName.has(id))
            .map(([id, value]) => [fieldName.get(id)!.name, value])),
        })),
      })),
    },
  }, null, 2);
}

function csvCell(value: unknown): string {
  const s = value === null || value === undefined ? '' : String(value);
  // Leading = + - @ would run as a formula in spreadsheet apps
  const safe = /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
  return /[",\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}

/** One row per card. Opens in Excel / Google Sheets and re-imports into Kordit. */
export function exportBoardCsv(board: Board): string {
  const fields = board.customFields ?? [];
  const header = ['Title', 'Column', 'Description', 'Priority', 'Start date', 'Due date', 'Completed', 'Labels', 'Checklist', 'Assignees', 'Estimate (min)', 'Time spent (min)', ...fields.map((f) => f.name)];
  const memberName = new Map(board.members.map((m) => [m.id, m.name]));
  const lines = [header.map(csvCell).join(',')];
  for (const { columnTitle, card } of cardsInOrder(board)) {
    const custom = fields.map((f) => {
      const v = card.customFields?.[f.id];
      if (f.type === 'select') return f.options.find((o) => o.id === v)?.label ?? '';
      if (f.type === 'checkbox') return v ? 'yes' : '';
      return v ?? '';
    });
    lines.push([
      card.title, columnTitle, card.description, card.priority,
      card.startDate ?? '', card.dueDate ?? '', card.completedAt ? 'yes' : '',
      card.labels.map((l) => l.name).join('; '),
      card.checklist.map((i) => `${i.done ? '[x]' : '[ ]'} ${i.text}`).join('; '),
      card.assigneeIds.map((id) => memberName.get(id) ?? '').filter(Boolean).join('; '),
      card.estimateMinutes ?? 0, card.timeSpentMinutes ?? 0,
      ...custom,
    ].map(csvCell).join(','));
  }
  return lines.join('\r\n');
}
