# Kordit

Kordit is a Kanban board and task manager for small teams. It is built with Next.js
(App Router), Prisma on PostgreSQL, NextAuth and Supabase Realtime.

## Features

- **Boards, columns and cards.** Cards have labels, checklists, priorities, start and due
  dates, reminders, cover images and comments with @mentions. Columns can have WIP
  limits and sort rules, and can mark cards complete when they arrive.
- **Views.** Board, Table, Calendar and Timeline (a Gantt chart where you drag bars to
  change dates). Filters and `/` search work in every view.
- **Search everything:** press <kbd>Ctrl</kbd>/<kbd>⌘</kbd>+<kbd>K</kbd> to search cards,
  comments and boards across all your boards, or to run a command.
- **Repeating cards.** Repeat daily, on weekdays, weekly, every two weeks, monthly or
  yearly. When you complete a repeating card, the next copy is created with its dates
  moved forward and its checklist cleared.
- **Custom fields.** Each board can define text, number, date, dropdown and checkbox fields.
- **Dependencies.** A card can be "blocked by" or "related to" other cards. Blocked cards
  show a badge until their blockers are done.
- **Attachments.** Upload files to cards (up to 4 MB each), and use an image as the card cover.
- **Time tracking.** Use a start/stop timer or log time by hand ("1h 30m", "1:30", "2d").
  Set an estimate and see progress against it.
- **Automations.** "When X happens, do Y" rules.
  - Triggers: card moved, created, completed, assigned, label added, priority changed,
    checklist completed.
  - Actions: move, set priority, assign, add or remove a label, set a due date, complete,
    comment, notify.
- **Sharing.**
  - Board members have roles: Admin, Member, or Guest (read-only).
  - Workspaces group boards and people.
  - An admin can create a **read-only public link** that anyone can open without signing in.
- **Import and export.**
  - Import from Trello (JSON export), CSV, or Kordit JSON.
  - Export any board as JSON (re-importable) or CSV (opens in Excel and Google Sheets).
- **REST API and webhooks.** Personal API tokens, and signed outgoing webhooks for each
  board. See [below](#rest-api).
- **Live updates.** Changes show up for everyone on a board through Supabase Realtime. If
  Realtime is not configured, the app falls back to polling.
- **Installable app (PWA).** Pages you have opened still load offline. Use *Install app*
  from the account menu.
- **AI helpers** (optional, through Groq): break a card down into a checklist, and get a
  weekly digest.

## Getting started

Requirements: Node.js 20 or later, and a PostgreSQL database (Supabase works well).

```bash
npm install                    # also runs `prisma generate`
cp .env.example .env.local     # then fill in the values below
npx prisma migrate deploy      # create or upgrade the database tables
npm run dev                    # http://localhost:3000
```

Other scripts:

| Command | What it does |
|---|---|
| `npm run build` / `npm start` | Production build and server |
| `npm run lint` | ESLint |
| `npm test` | Unit tests (Node's built-in test runner) |

### Environment variables

| Variable | Required | Purpose |
|---|---|---|
| `DATABASE_URL` | yes | PostgreSQL connection string used by the app (a pooled connection is fine) |
| `DIRECT_URL` | no | Direct (non-pooled) connection for `prisma migrate`; falls back to `DATABASE_URL` |
| `NEXTAUTH_SECRET` | yes | Random string that signs sessions (`openssl rand -base64 32`) |
| `NEXTAUTH_URL` | yes | The site's public URL, e.g. `https://kordit.example.com`; used in emails and links |
| `RESEND_API_KEY` | for email | Sends sign-in links, invitations and password resets through [Resend](https://resend.com) |
| `EMAIL_FROM` | for email | Sender address, e.g. `Kordit <noreply@example.com>` |
| `NEXT_PUBLIC_SUPABASE_URL` | for live updates and file storage | Your Supabase project URL |
| `NEXT_PUBLIC_SUPABASE_ANON_KEY` | for live updates | Supabase anon key, used for Realtime |
| `SUPABASE_SERVICE_ROLE_KEY` | no | Turns on Supabase Storage for attachments (see below). **Server only: never expose it to the browser.** |
| `SUPABASE_STORAGE_BUCKET` | no | Storage bucket for attachments (default `attachments`) |
| `GROQ_API_KEY` | for AI | Turns on the AI features |

**Where attachments are stored.** If `SUPABASE_SERVICE_ROLE_KEY` is set, files go to a
**private** Supabase Storage bucket. Create the bucket first, and keep it private.
Downloads use short-lived signed URLs. Without the key, files are stored in the database,
which is fine for small teams.

**Live updates.** Turn on Supabase Realtime for these tables: `Board`, `Column`, `Card`,
`Comment`, `Member`, `CustomField` and `CardRelation`.

### Database migrations

The migrations in `prisma/migrations` are plain SQL and can safely be run again. After
pulling changes, run:

```bash
npx prisma migrate deploy
```

## REST API

You can create a personal token in **Board menu → API & webhooks** (or press
<kbd>Ctrl</kbd>+<kbd>K</kbd> and type "API").

- The token is shown once. Only a hash of it is stored.
- Requests act as you, with your role on each board.
- The limit is 600 requests an hour per user.

```bash
curl https://your-kordit/api/v1/boards -H "Authorization: Bearer kdt_…"
```

| Method | Path | Notes |
|---|---|---|
| `GET` | `/api/v1/boards` | Your boards (not archived) with their columns |
| `GET` | `/api/v1/boards/:id` | One board: columns, cards, custom fields and members. Add `?completed=false` to leave out completed cards |
| `POST` | `/api/v1/cards` | Create a card (see the body below) |
| `GET` | `/api/v1/cards/:id` | Read a card |
| `PATCH` | `/api/v1/cards/:id` | Change any of the card fields below. `{ "columnId": "…", "position": 0 }` moves the card; without `position` it goes to the end of the column |
| `DELETE` | `/api/v1/cards/:id` | Delete a card (returns `204`) |

The `POST /api/v1/cards` body takes these fields:

- `boardId` (required)
- `title` (required)
- `columnId`: defaults to the board's first column
- `description`, `priority` (`urgent`, `high`, `medium`, `low` or `none`)
- `dueDate`, `startDate`, `reminderAt`: ISO 8601 dates
- `labels`: `[{ "name", "color" }]`
- `checklist`: `[{ "text", "done" }]`
- `assigneeIds`: user ids of board members
- `customFields`: `{ "<fieldId>": value }`
- `recurrence`: `daily`, `weekdays`, `weekly`, `biweekly`, `monthly` or `yearly`
- `estimateMinutes`
- `completed` (`true` or `false`), or `completedAt`

`PATCH` accepts the same fields, except `boardId`.

Errors come back as `{ "error": "message" }` with one of these statuses:

| Status | Meaning |
|---|---|
| `400` | Bad input |
| `401` | The token is missing or not valid |
| `403` | Not allowed. Guests are read-only |
| `404` | Not found, or not visible to you |
| `429` | Rate limit reached |

## Webhooks

Board admins can add up to 10 webhooks for each board in **Board menu → API & webhooks →
Webhooks**.

- Kordit sends a `POST` with a JSON body to your HTTPS URL when one of these events happens:
  `card.created`, `card.updated`, `card.moved`, `card.completed`, `card.deleted` or
  `comment.added`.
- You can choose which events a webhook receives. If you choose none, it receives all of them.
- URLs must be public. Private and internal addresses are refused.

Every delivery has these headers:

```
X-Kordit-Event: card.moved
X-Kordit-Timestamp: 1767225600
X-Kordit-Signature: sha256=<hex HMAC-SHA256 of "<timestamp>.<raw body>" with your secret>
```

To verify a delivery, use the signing secret you were shown when you created the webhook.
For example, in Node.js:

```js
import { createHmac, timingSafeEqual } from 'node:crypto';

function isFromKordit(req, rawBody, secret) {
  const ts = req.headers['x-kordit-timestamp'];
  const sig = String(req.headers['x-kordit-signature'] || '').replace(/^sha256=/, '');
  if (Math.abs(Date.now() / 1000 - Number(ts)) > 300) return false; // older than 5 minutes
  const expected = createHmac('sha256', secret).update(`${ts}.${rawBody}`).digest('hex');
  return sig.length === expected.length && timingSafeEqual(Buffer.from(sig), Buffer.from(expected));
}
```

Your endpoint must reply within 5 seconds. Redirects are not followed. The last status
code is shown next to each webhook, and **Send test** sends a sample delivery.

## Project layout

```
prisma/              schema and SQL migrations
public/sw.js         service worker (offline pages, static caching)
src/app/             routes: board pages, /share/[token], /api/* and /api/v1/*
src/actions/         server actions called by the UI
src/lib/             server code: card service, automations, webhooks, auth, storage
src/components/      React components
src/context/         BoardContext: board state, optimistic updates, undo/redo, sync
src/utils/           pure helpers (import/export, recurrence, timeline…), covered by tests/
tests/               node:test unit tests
```

The card changes made from the UI and from the REST API go through the same code in
`src/lib/cardService.ts`, so both apply the same validation, automations, notifications
and webhooks.

## Known gaps

- The **"Due date passed"** automation trigger does not run yet, because it needs a
  scheduled job.
- AI features depend on the Groq model configured in `src/app/api/ai/route.ts`. Check
  that the model is still offered by Groq.
