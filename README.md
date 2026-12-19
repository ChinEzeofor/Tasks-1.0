# Google Tasks Clone

A web app replica of Google Tasks: multiple task lists, tasks with due dates,
notes, and one level of subtasks, with a real SQLite database behind a REST API.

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
```

Tests:

```bash
npm test           # recurrence rule parser unit tests (no server needed)
npm run test:api   # recurrence integration tests (server must be running)
node test-security.js  # input-validation / security regression suite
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
| GET | `/tasklists` | list task lists (with open task counts) |
| POST | `/tasklists` | create list `{ title }` |
| PATCH | `/tasklists/:id` | update `{ title? }` |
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
| GET | `/labels` | all labels `{ id, name, color }` |
| POST | `/labels` | create label `{ name, color? }` — idempotent on name (case-insensitive) |
| DELETE | `/labels/:id` | delete label and its task links |

Task shape: `{ id, title, notes, description, due, deadline, recurring,
status: "needsAction" | "completed", completedAt, parentId, position,
listId, priority, labelIds, anchorDue, createdAt, updatedAt }`.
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

## Project layout

```
google-tasks-clone/
├── server.js         Express app + API routes
├── db.js             SQLite layer (schema, TaskDb, recurrence engine)
├── seed.js           example data
├── test-recur.js     recurrence parser unit tests (npm test)
├── test-api-recur.js recurrence API tests (npm run test:api)
├── public/           frontend (index.html, styles.css, app.js)
└── data/             tasks.db lives here (gitignored)
```