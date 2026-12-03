// Tests for the pure helpers behind repeating cards, time tracking, the timeline,
// dependencies, import/export and webhook checks. Run: node --test tests/
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const ts = require('typescript');

// Load a TypeScript module (type-only imports are erased). `stubs` replaces imports by name.
function load(file, stubs = {}) {
  const out = ts.transpileModule(fs.readFileSync(file, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const mod = { exports: {} };
  const req = (name) => (name in stubs ? stubs[name] : require(name));
  new Function('module', 'exports', 'require', out)(mod, mod.exports, req);
  return mod.exports;
}

const recurrence = load('src/utils/recurrence.ts');
const time = load('src/utils/time.ts');
const timeline = load('src/utils/timeline.ts');
const deps = load('src/utils/dependencies.ts');
const io = load('src/utils/importExport.ts');
const webhooks = load('src/lib/webhooks.ts', { 'next/server': { after: () => {} }, '@/lib/prisma': { prisma: {} } });

const iso = (d) => d.toISOString();

// ── Repeating cards ─────────────────────────────────────────────────────────

test('nextOccurrence steps each rule and keeps the time of day', () => {
  const mon = new Date('2026-03-02T09:30:00Z'); // a Monday
  assert.equal(iso(recurrence.nextOccurrence(mon, 'daily')), '2026-03-03T09:30:00.000Z');
  assert.equal(iso(recurrence.nextOccurrence(mon, 'weekly')), '2026-03-09T09:30:00.000Z');
  assert.equal(iso(recurrence.nextOccurrence(mon, 'biweekly')), '2026-03-16T09:30:00.000Z');
  assert.equal(iso(recurrence.nextOccurrence(mon, 'yearly')), '2027-03-02T09:30:00.000Z');
  assert.equal(recurrence.nextOccurrence(mon, ''), null);
});

test('weekdays skips Saturday and Sunday', () => {
  const fri = new Date('2026-03-06T09:00:00Z');
  assert.equal(iso(recurrence.nextOccurrence(fri, 'weekdays')), '2026-03-09T09:00:00.000Z');
});

test('monthly falls back to the last day of a short month, and the anchor restores it', () => {
  const jan31 = new Date('2026-01-31T12:00:00Z');
  const feb = recurrence.nextOccurrence(jan31, 'monthly');
  assert.equal(iso(feb), '2026-02-28T12:00:00.000Z');
  assert.equal(iso(recurrence.nextOccurrence(feb, 'monthly', 31)), '2026-03-31T12:00:00.000Z');
  assert.equal(iso(recurrence.nextOccurrence(new Date('2026-12-15T00:00:00Z'), 'monthly')), '2027-01-15T00:00:00.000Z');
});

test('shiftForNextOccurrence moves start and reminder by the same amount', () => {
  const next = recurrence.shiftForNextOccurrence(
    'weekly',
    { dueDate: new Date('2026-03-06T17:00:00Z'), startDate: new Date('2026-03-04T09:00:00Z'), reminderAt: new Date('2026-03-06T16:00:00Z') },
    new Date('2026-03-05T10:00:00Z'),
  );
  assert.equal(iso(next.dueDate), '2026-03-13T17:00:00.000Z');
  assert.equal(iso(next.startDate), '2026-03-11T09:00:00.000Z');
  assert.equal(iso(next.reminderAt), '2026-03-13T16:00:00.000Z');
});

test('a repeating card completed late comes back in the future, not overdue', () => {
  const next = recurrence.shiftForNextOccurrence(
    'daily',
    { dueDate: new Date('2026-03-01T09:00:00Z'), startDate: null, reminderAt: null },
    new Date('2026-03-05T12:00:00Z'),
  );
  assert.equal(iso(next.dueDate), '2026-03-06T09:00:00.000Z');
});

test('with no due date the next copy is due one period after completion', () => {
  const next = recurrence.shiftForNextOccurrence('weekly', { dueDate: null, startDate: null, reminderAt: null }, new Date('2026-03-05T12:00:00Z'));
  assert.equal(iso(next.dueDate), '2026-03-12T12:00:00.000Z');
});

test('weekdays follow the user’s calendar, not UTC', () => {
  // Friday 23:00 in New York (UTC-5, offset +300) is already Saturday in UTC
  const next = recurrence.shiftForNextOccurrence(
    'weekdays',
    { dueDate: new Date('2026-03-07T04:00:00Z'), startDate: null, reminderAt: null },
    new Date('2026-03-06T20:00:00Z'),
    300,
  );
  // Next weekday in New York is Monday 23:00 local = Tuesday 04:00 UTC
  assert.equal(iso(next.dueDate), '2026-03-10T04:00:00.000Z');
});

test('isRecurrence accepts only known rules', () => {
  assert.equal(recurrence.isRecurrence('monthly'), true);
  assert.equal(recurrence.isRecurrence(''), true);
  assert.equal(recurrence.isRecurrence('hourly'), false);
  assert.equal(recurrence.isRecurrence(3), false);
});

// ── Time tracking ───────────────────────────────────────────────────────────

test('parseDuration reads the ways people type durations', () => {
  assert.equal(time.parseDuration('90'), 90);
  assert.equal(time.parseDuration('90m'), 90);
  assert.equal(time.parseDuration('1.5h'), 90);
  assert.equal(time.parseDuration('1h 30m'), 90);
  assert.equal(time.parseDuration('1:30'), 90);
  assert.equal(time.parseDuration('2d'), 960);
  assert.equal(time.parseDuration('2 hours 5 mins'), 125);
  assert.equal(time.parseDuration(''), null);
  assert.equal(time.parseDuration('soon'), null);
  assert.equal(time.parseDuration('1h banana'), null);
  assert.equal(time.parseDuration('1:75'), null);
});

test('formatMinutes and formatElapsed', () => {
  assert.equal(time.formatMinutes(0), '0m');
  assert.equal(time.formatMinutes(45), '45m');
  assert.equal(time.formatMinutes(90), '1h 30m');
  assert.equal(time.formatMinutes(600), '10h');
  assert.equal(time.formatMinutes(-5), '0m');
  assert.equal(time.formatElapsed(249_000), '0:04:09');
  assert.equal(time.formatElapsed(3_661_000), '1:01:01');
});

test('isTempId recognises browser-made UUIDs only', () => {
  assert.equal(time.isTempId('3f2b8c1e-4a5d-4e6f-9a0b-1c2d3e4f5a6b'), true);
  assert.equal(time.isTempId('clx1abc2300001'), false);
});

// ── Timeline ────────────────────────────────────────────────────────────────

test('cardSpan handles one date, both dates and a start after the due date', () => {
  assert.equal(timeline.cardSpan({ startDate: null, dueDate: null }), null);
  const one = timeline.cardSpan({ startDate: null, dueDate: new Date(2026, 2, 10, 17).toISOString() });
  assert.equal(timeline.daysBetween(one.start, one.end), 0);
  const both = timeline.cardSpan({ startDate: new Date(2026, 2, 8).toISOString(), dueDate: new Date(2026, 2, 10, 17).toISOString() });
  assert.equal(timeline.daysBetween(both.start, both.end), 2);
  const backwards = timeline.cardSpan({ startDate: new Date(2026, 2, 12).toISOString(), dueDate: new Date(2026, 2, 10).toISOString() });
  assert.equal(timeline.daysBetween(backwards.start, backwards.end), 0);
});

test('draggedDates moves a bar, keeps the due time and never lets the ends cross', () => {
  const card = { startDate: new Date(2026, 2, 8).toISOString(), dueDate: new Date(2026, 2, 10, 17, 30).toISOString() };
  const moved = timeline.draggedDates(card, 'move', 3);
  assert.equal(new Date(moved.startDate).getDate(), 11);
  const due = new Date(moved.dueDate);
  assert.deepEqual([due.getDate(), due.getHours(), due.getMinutes()], [13, 17, 30]);

  const shrunk = timeline.draggedDates(card, 'start', 10); // past the end: stops at the due day
  assert.equal(new Date(shrunk.startDate).getDate(), 10);
  const stretched = timeline.draggedDates(card, 'end', -10);
  assert.equal(new Date(stretched.dueDate).getDate(), 8);
  assert.equal(timeline.draggedDates(card, 'move', 0), null);
});

test('dragging a due-only card keeps it due-only', () => {
  const r = timeline.draggedDates({ startDate: null, dueDate: new Date(2026, 2, 10, 9).toISOString() }, 'move', 1);
  assert.equal(r.startDate, null);
  assert.equal(new Date(r.dueDate).getDate(), 11);
});

// ── Dependencies ────────────────────────────────────────────────────────────

function depBoard() {
  const cards = {
    a: { id: 'a', title: 'A', completedAt: null },
    b: { id: 'b', title: 'B', completedAt: null },
    c: { id: 'c', title: 'C', completedAt: '2026-01-01T00:00:00Z' },
    d: { id: 'd', title: 'D', completedAt: null },
  };
  const relations = [
    { id: 'r1', type: 'blocks', fromCardId: 'a', toCardId: 'b' }, // A blocks B
    { id: 'r2', type: 'blocks', fromCardId: 'c', toCardId: 'd' }, // C (done) blocks D
    { id: 'r3', type: 'relates', fromCardId: 'a', toCardId: 'd' },
    { id: 'r4', type: 'blocks', fromCardId: 'gone', toCardId: 'a' }, // deleted card
  ];
  return { cards, relations };
}

test('cardLinks resolves both directions and skips deleted cards', () => {
  const links = deps.cardLinks(depBoard(), 'a');
  assert.deepEqual(links.blocks.map((l) => l.card.id), ['b']);
  assert.deepEqual(links.blockedBy, []);
  assert.deepEqual(links.related.map((l) => l.card.id), ['d']);
});

test('only unfinished blockers block', () => {
  const board = depBoard();
  assert.deepEqual([...deps.blockedCardIds(board)], ['b']);
  assert.equal(deps.openBlockerCount(board, 'b'), 1);
  assert.equal(deps.openBlockerCount(board, 'd'), 0);
});

// ── Import / export ─────────────────────────────────────────────────────────

test('CSV import: quoted fields, header aliases, labels and checklists', () => {
  const csv = [
    'Title,List,Description,Priority,Due Date,Labels,Checklist,Done',
    '"Write ""spec""",To Do,"line one',
    'line two",High,2026-03-10,"bug, ui",step 1; step 2,no',
    'Ship it,Done,,low,,,,yes',
  ].join('\r\n');
  const board = io.parseImportFile('tasks.csv', csv);
  assert.deepEqual(board.columns.map((c) => c.title), ['To Do', 'Done']);
  const first = board.columns[0].cards[0];
  assert.equal(first.title, 'Write "spec"');
  assert.equal(first.description, 'line one\nline two');
  assert.equal(first.priority, 'high');
  assert.ok(first.dueDate.startsWith('2026-03-10'));
  assert.deepEqual(first.labels.map((l) => l.name), ['bug', 'ui']);
  assert.equal(first.checklist.length, 2);
  assert.equal(board.columns[1].cards[0].completed, true);
  assert.equal(io.countImportedCards(board), 2);
});

test('Trello import keeps list order, skips closed items and maps label colours', () => {
  const trello = {
    name: 'Trello board',
    lists: [
      { id: 'l2', name: 'Doing', pos: 2, closed: false },
      { id: 'l1', name: 'Backlog', pos: 1, closed: false },
      { id: 'l3', name: 'Old', pos: 3, closed: true },
    ],
    cards: [
      { id: 'c1', name: 'First', idList: 'l1', pos: 1, desc: 'hello', due: '2026-04-01T12:00:00.000Z', labels: [{ name: 'Bug', color: 'red' }], idChecklists: ['k1'], closed: false },
      { id: 'c2', name: 'Archived', idList: 'l1', pos: 2, closed: true },
      { id: 'c3', name: 'Second', idList: 'l2', pos: 1, closed: false, dueComplete: true },
    ],
    checklists: [{ id: 'k1', idCard: 'c1', checkItems: [{ name: 'a', state: 'complete', pos: 1 }, { name: 'b', state: 'incomplete', pos: 2 }] }],
  };
  const board = io.parseImportFile('export.json', JSON.stringify(trello));
  assert.equal(board.title, 'Trello board');
  assert.deepEqual(board.columns.map((c) => c.title), ['Backlog', 'Doing']);
  const first = board.columns[0].cards[0];
  assert.equal(board.columns[0].cards.length, 1);
  assert.equal(first.labels[0].color, '#FF5630');
  assert.deepEqual(first.checklist.map((i) => i.done), [true, false]);
});

test('Kordit export → import round-trips columns and cards', () => {
  const board = {
    id: 'b1', title: 'Roadmap', slug: 'roadmap', color: '#0052CC',
    columns: [{ id: 'col1', title: 'Now', color: '#36B37E', cardIds: ['k1'] }],
    cards: { k1: { id: 'k1', title: 'Launch', description: 'go', priority: 'urgent', labels: [{ id: 'x', name: 'Q2', color: '#6554C0' }], checklist: [{ id: 'i', text: 'tweet', done: false }], dueDate: '2026-05-01T09:00:00.000Z', startDate: null, completedAt: null, assigneeIds: ['secret-user'] } },
    members: [{ id: 'secret-user', name: 'Private Person' }],
  };
  const json = io.exportBoardJson(board);
  assert.ok(!json.includes('Private Person'), 'exports carry no member data');
  const back = io.parseImportFile('roadmap.kordit.json', json);
  assert.equal(back.title, 'Roadmap');
  assert.equal(back.columns[0].title, 'Now');
  const card = back.columns[0].cards[0];
  assert.equal(card.title, 'Launch');
  assert.equal(card.priority, 'urgent');
  assert.equal(card.labels[0].name, 'Q2');
});

test('CSV export neutralises spreadsheet formulas', () => {
  const board = {
    id: 'b', title: 'x', slug: 'x',
    columns: [{ id: 'c', title: 'Col', color: '#000', cardIds: ['k'] }],
    cards: { k: { id: 'k', title: '=HYPERLINK("http://evil")', description: '', priority: 'none', labels: [], checklist: [], assigneeIds: [], dueDate: null, startDate: null, completedAt: null } },
    members: [],
  };
  const csv = io.exportBoardCsv(board);
  assert.ok(!/(^|,)"?=HYPERLINK/m.test(csv), csv);
});

test('unreadable files give a readable error', () => {
  assert.throws(() => io.parseImportFile('x.json', '{ nope'), /could not be read/);
  assert.throws(() => io.parseImportFile('x.csv', '   '), /empty/);
});

// ── Webhooks ────────────────────────────────────────────────────────────────

test('signPayload is HMAC-SHA256 of "timestamp.body"', () => {
  const { createHmac } = require('node:crypto');
  const expected = createHmac('sha256', 'whsec_test').update('1700000000.{"a":1}').digest('hex');
  assert.equal(webhooks.signPayload('whsec_test', '1700000000', '{"a":1}'), expected);
});

test('webhook URLs must be public https addresses', () => {
  assert.equal(webhooks.webhookUrlProblem('https://hooks.example.com/kordit'), null);
  for (const bad of [
    'http://hooks.example.com',
    'https://localhost/x',
    'https://127.0.0.1/x',
    'https://10.1.2.3/x',
    'https://169.254.169.254/latest/meta-data',
    'https://[::1]/x',
    'https://[::ffff:127.0.0.1]/x',
    'https://[::ffff:a9fe:a9fe]/x',
    'https://user:pass@example.com/x',
    'https://printer.local/x',
    'not a url',
  ]) {
    assert.notEqual(webhooks.webhookUrlProblem(bad), null, bad);
  }
});

test('isPrivateAddress covers private, mapped and NAT64 ranges', () => {
  for (const ip of ['10.0.0.1', '172.16.5.4', '192.168.1.1', '100.64.0.1', '0.0.0.0', '::1', 'fd00::1', 'fe80::1', '::ffff:7f00:1', '64:ff9b::a00:1']) {
    assert.equal(webhooks.isPrivateAddress(ip), true, ip);
  }
  for (const ip of ['8.8.8.8', '1.1.1.1', '2606:4700:4700::1111', '::ffff:808:808']) {
    assert.equal(webhooks.isPrivateAddress(ip), false, ip);
  }
});
