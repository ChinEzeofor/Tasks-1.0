# Tasks

A self-hosted task manager: multiple task lists, tasks with due dates,
notes, and one level of subtasks, with a real SQLite database behind a REST API.

## Design principles

**Simplicity first.** The app should feel like something anyone can pick up
and use within seconds — Apple/Google-style restraint: a small, obvious
initial surface (lists, tasks, due dates), generous whitespace, and no power
feature in the way. Everything advanced — the recurrence grammar, ICS export,
label filtering, focus mode — is available but revealed one click at a time
(progressive disclosure). New features are judged by whether they keep the
first minute simple, not by how powerful they are.

**Your data, your control.** No analytics, no telemetry, no external requests
(the app's CSP blocks them). Export everything as JSON, wipe it permanently
behind a confirmation, and "Report a problem" sends only what you type — only
after you press send. See [PRIVACY.md](PRIVACY.md).

> **No login yet.** Anyone who can reach the server can read, change and
> delete everything in it. Run it only on a machine or network you trust, and
> don't expose it to the internet.

## Stack

- **Backend:** Node.js + Express 4, `better-sqlite3` (file-based SQLite DB)
- **Frontend:** vanilla HTML/CSS/JS in `public/` — no build step
- **Database:** SQLite at `data/tasks.db` (WAL mode; auto-created on first run)

## Run it

```bash
npm install
npm start          # http://localhost:3000
```

Optional:

```bash
npm run seed       # populate example lists/tasks (skips if DB already has data)
PORT=8080 npm start
DB_PATH=/some/other.db npm start
# "Report a problem" delivery target — when unset, the form offers a
# support-email fallback instead:
REPORT_WEBHOOK_URL=https://example.test/report npm start
```

Tests:

```bash
npm test           # recurrence rule parser unit tests (no server needed)
npm run test:api   # recurrence integration tests (server must be running)
node test-security.js  # input-validation / security regression suite
node smoke-phase6.js   # Phase 6 API smoke test — labels, list colors (server must be running)
node test-stats.js     # dashboard stats regression suite (server must be running)
npm run test:privacy   # privacy & data-control tests — spawns scratch servers
                       # on their own ports and temp DBs; never touches real data
```

## Features

- Multiple task lists — create, rename inline, delete (with their tasks)
- Tasks — add from the bottom bar, edit title, description, due date,
  deadline, notes and recurrence in an inline detail editor, delete.
  The detail view uses progressive disclosure: only the title shows by
  default, and an icon button reveals one more property (due → deadline →
  repeat → description → notes) per click
- Light / dark theme — toggle in the topbar, follows the OS preference by
  default, choice persisted in localStorage. Styled after the t0ggles /
  cladd design system: hairline-bordered surfaces over an oklch gray ramp,
  a lime accent (`#d7ff38`), Geist for UI text and Geist Mono for meta
  info (dates, counts, labels) — both fonts self-hosted in
  `public/fonts/`, no build step or runtime dependency
- Priorities (P1 / P2 / P3) and colored labels on tasks — settable via the
  API (`priority`, `labelIds`); label CRUD under `/api/labels`
- Recurrence anchoring — when a recurring task's rule changes, its due
  date re-anchors from the current due date (or today), so completing an
  occurrence always projects the next one from a stable base
- Complete / uncomplete via circular checkboxes; collapsible "Completed"
  section with count
- Due dates and deadlines with overdue highlighting (red) and "Today"
  formatting
- Recurring tasks (daily / weekly / monthly / yearly) — completing one
  creates the next occurrence with due & deadline advanced and all
  subtasks carried over (their dates advanced too). Recurrence is
  customizable: an interval (`daily:3` = every 3 days), specific weekdays
  for weekly (`weekly@MO,WE,FR`), and a month-day for monthly
  (`monthly:2@15` = the 15th of every 2nd month). Rules repeat forever
  until changed or deleted — there are no end conditions
- Dashboard — in-progress / overdue / due-today / completed stat cards, a
  "completed — last 7 days" bar chart, and an upcoming-tasks list;
  clicking an upcoming row jumps to that task in its list
- Focus mode — a "what needs me now" view: open tasks that are overdue or
  due today (deadline included), grouped Overdue / Today and sorted by due
  date then priority; rows open the task editor directly
- Calendar — an Apple-Calendar-style month view: all-day event bars (with a
  small list-color dot), today
  highlighted with a circle, `+n more` overflow with a day panel. Shows
  stored task due dates (solid bars), deadline markers (⚑), and ghost
  bars projecting future occurrences of recurring tasks (computed
  server-side, read-only — clicking one opens the parent task). Month
  navigation with prev / next / Today
- Drag-to-reorder — tasks (top-level within a status section, subtasks
  within their parent) and sidebar lists, with visual drop indicators
- Labels UI — colored chips on tasks, toggleable from the detail editor;
  priority (P1/P2/P3) settable as a one-click pill row
- Manage modal — one tabbed dialog ("Task lists" / "Labels") to create,
  rename, recolor and delete lists and labels. Lists take an optional accent
  color, shown as a dot before the list name in the sidebar and as a small
  dot inside that list's calendar event bars; labels pick from an
  8-color palette (red → pink)
- Label filtering — click a label in the sidebar to filter the current list
  down to tasks carrying it (subtasks ride along with their parent); click it
  again, or use the filter bar's Clear, to undo. Drag-reorder and "Clear
  completed" are disabled while a filter is active, so flat positions can't
  be rewritten from a partial view
- iCal / ICS — subscribe to a live calendar feed of all dated open tasks
  (`/calendar.ics`), and export any single task as an `.ics` file from its
  detail editor. See "Calendar subscription" below
- Privacy & data control (Settings, behind the sidebar's profile chip) —
  "Export my data" downloads everything as JSON; "Delete my data" wipes the
  database permanently behind a type-DELETE confirmation; "Report a problem"
  sends only what you type — plus a timestamp and your browser's user-agent —
  to the operator's report inbox, and only when you press send. The only
  personal data is the chip's local display name and optional photo. See
  [PRIVACY.md](PRIVACY.md)
- Subtasks — one level deep, added from the expanded task's detail view
- "Clear completed" per list
- Persistence across restarts (real SQLite file)
- Responsive layout (sidebar becomes an overlay on narrow screens)

## API

All endpoints under `/api/`, JSON in/out. Errors are
`{ "error": { "code": "...", "message": "..." } }`.

| Method | Path | Description |
|---|---|---|
| GET | `/health` | health check |
| GET | `/tasklists` | list task lists (with open task counts and accent color) |
| POST | `/tasklists` | create list `{ title, color? }` |
| PATCH | `/tasklists/:id` | update `{ title?, color? }` (`color: null` clears) |
| DELETE | `/tasklists/:id` | delete list + its tasks |
| DELETE | `/tasklists/:id/cleartasks` | delete completed tasks in a list |
| POST | `/tasklists/reorder` | reorder `{ ids: [...] }` |
| GET | `/tasklists/:id/tasks` | all tasks in a list |
| POST | `/tasklists/:id/tasks` | create task `{ title, notes?, description?, due?, deadline?, recurring?, parentId?, priority?, labelIds? }` |
| GET | `/tasks/:id` | fetch one task |
| PATCH | `/tasks/:id` | update any of `title, notes, description, due, deadline, recurring, status, completed, parentId, position, priority, labelIds` |
| DELETE | `/tasks/:id` | delete task (+ subtasks) |
| POST | `/tasks/reorder` | reorder `{ ids: [...] }` |
| GET | `/stats` | dashboard stats — open/completed counts, last-7-days completion series, upcoming tasks |
| GET | `/focus` | focus-mode tasks — open tasks overdue or due today (incl. deadline), sorted by due then priority |
| GET | `/calendar?year=&month=` | month grid — per-day events: stored due dates, deadline markers, and projected ghost occurrences of recurring tasks |
| GET | `/labels` | all labels `{ id, name, color }` |
| POST | `/labels` | create label `{ name, color? }` — idempotent on name (case-insensitive) |
| PATCH | `/labels/:id` | update label `{ name?, color? }` — 409 if the name clashes with another label |
| DELETE | `/labels/:id` | delete label and its task links |
| GET | `/profile` | local profile — `{ display_name, has_avatar }` (no accounts exist) |
| PUT | `/profile` | set `{ display_name, avatar? }` — name 1–80 chars trimmed; `avatar` is a PNG/JPEG/WebP data URL (≤ 64 KB decoded) or `null` to remove the photo |
| GET | `/profile/avatar` | the stored profile photo (`image/*`, `Cache-Control: no-store`; 404 when unset) |
| GET | `/export` | full JSON dump of everything (attachment download) |
| DELETE | `/data` | wipe all data permanently — body must be `{ confirm: "DELETE" }` |
| POST | `/report` | forward `{ what, steps?, contact? }` to `REPORT_WEBHOOK_URL` — 501 when unset, 502 on delivery failure |

Non-`/api/` endpoints:

| Method | Path | Description |
|---|---|---|
| GET | `/calendar.ics` | subscribable ICS feed of all dated open tasks (`text/calendar`, inline) |
| GET | `/api/tasks/:id.ics` | single-task ICS export (`text/calendar`, attachment; 404 if missing) |
| GET | `/privacy` | privacy policy as `text/plain`, served from PRIVACY.md |

Task shape: `{ id, title, notes, description, due, deadline, recurring,
status: "needsAction" | "completed", completedAt, parentId, position,
listId, priority, labelIds, labels, anchorDue, createdAt, updatedAt }`.
`labels` is a read-only `[{ id, name, color }]` array attached to every
task response.
`due` and `deadline` are `YYYY-MM-DD` or null. `priority` is null or
`P1 | P2 | P3`. `labelIds` is an array of existing label ids.
`recurring` is null or a
rule of the form `FREQ[:INTERVAL][@SPEC]`:

- `FREQ` — `daily | weekly | monthly | yearly`
- `INTERVAL` — repeat every N periods, e.g. `daily:3`, `yearly:2`
  (`:1` is normalized away)
- `@SPEC` — weekly: comma-separated weekdays, e.g. `weekly@MO,WE,FR`;
  monthly: a 1–31 month-day, e.g. `monthly@15`, `monthly:2@15`.
  Specs are rejected on daily/yearly rules.

Plain legacy rules (`daily`, `weekly`, `monthly`, `yearly`) keep working.

## Calendar subscription (iCal / ICS)

`GET /calendar.ics` serves an RFC 5545 feed of every open task that has a
due date, anchor date, or deadline — all-day `VEVENT`s with stable UIDs
(`task-<id>@gtclone`), `PRIORITY` mapped from P1/P2/P3, labels as
`CATEGORIES`, and `RRULE` mapped 1:1 from the recurrence grammar (no
`COUNT`/`UNTIL` — recurring tasks repeat forever). The calendar view shows
the same feed URL under the month grid, with a copy button and a
"How to subscribe" disclosure with per-app instructions (Apple, Google,
Outlook).

Subscribing:

- **Apple Calendar (macOS):** File → New Calendar Subscription → paste the
  URL. Auto-refresh is configurable.
- **Apple Calendar (iOS/iPadOS):** Settings → Calendar → Accounts → Add
  Subscribed Calendar → paste the URL.
- **Google Calendar:** Other calendars → Add by URL → paste the URL. Note
  Google refreshes subscribed calendars roughly once a day, and the URL
  must be publicly reachable (a `localhost` URL only works on the machine
  running the server — expose it via a tunnel or reverse proxy for real
  use).
- **Outlook:** not supported — Outlook does not accept ICS subscriptions
  (import only).

The feed is read-only and unauthenticated: anyone who can reach the server
can see every dated open task. Don't expose it beyond machines you trust.

Each task also exports individually — the detail editor has an
"Export .ics" button, and `GET /api/tasks/:id.ics` returns the same event
as a downloadable `task-<id>.ics`. Feed and export always agree on UIDs,
so re-importing replaces rather than duplicates.

## Roadmap

Planned, in rough order of intent — not a schedule:

- **Calendar interop** — the ICS feed is read-only. Two-way sync (tasks
  living correctly in Google Calendar, with smart placement) needs Google
  sync via OAuth; Apple offers no public calendar API (CalDAV only).
  Roadmap until then.
- **Other platforms** — Apple Watch and Apple TV / Google TV apps are way
  later. The web app adapts to every screen size today.

## Project layout

```
tasks/
├── server.js         Express app + API routes
├── db.js             SQLite layer (schema, TaskDb, recurrence engine)
├── ics.js            RFC 5545 builders (VEVENTs, RRULE mapping)
├── seed.js           example data
├── PRIVACY.md        privacy policy (served at /privacy)
├── test-recur.js     recurrence parser unit tests (npm test)
├── test-api-recur.js recurrence API tests (npm run test:api)
├── test-security.js  input-validation / security regression suite
├── test-stats.js     dashboard stats regression suite
├── test-privacy.js   privacy & data-control tests (spawns scratch servers)
├── smoke-phase6.js   Phase 6 API smoke test (needs a running server)
├── public/           frontend (index.html, styles.css, app.js, theme.js, fonts/)
└── data/             tasks.db lives here (gitignored)
```

## License

Source-available under the [Sustainable Use License](LICENSE). You may use and
modify it for your own internal business, personal or non-commercial purposes,
and share it only free of charge for non-commercial purposes. You may not sell
it. This summary is not the license; the [LICENSE](LICENSE) file is what applies.

The bundled Geist and Geist Mono fonts are licensed separately under the
[SIL Open Font License 1.1](public/fonts/OFL.txt).
