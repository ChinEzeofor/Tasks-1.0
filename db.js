/**
 * db.js — SQLite persistence layer for Tasks.
 *
 * Data model (mirrors the shape of the real Google Tasks API, simplified):
 *   task_lists : id, title, position, created_at, updated_at
 *   tasks      : id, list_id, parent_id (subtask -> parent), title, notes,
 *                due (YYYY-MM-DD or null), status (needsAction|completed),
 *                completed_at, position, created_at, updated_at,
 *                priority (null|P1|P2|P3), anchor_due (recurrence anchor)
 *   labels     : id, name (unique), color (palette name), created_at
 *   task_labels: task_id + label_id join (cascade on delete)
 *
 * Subtasks are one level deep only (a subtask cannot itself have children),
 * matching how the Google Tasks UI behaves.
 */

const path = require('path');
const Database = require('better-sqlite3');

const DB_PATH = process.env.DB_PATH || path.join(__dirname, 'data', 'tasks.db');

const db = new Database(DB_PATH);
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');

/** Allowed label colors (the frontend maps these names to CSS) and priorities. */
const LABEL_COLORS = ['red', 'orange', 'amber', 'green', 'teal', 'blue', 'purple', 'pink'];
const PRIORITIES = ['P1', 'P2', 'P3'];

// ---------------------------------------------------------------------------
// Schema
// ---------------------------------------------------------------------------
db.exec(`
  CREATE TABLE IF NOT EXISTS task_lists (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    title      TEXT    NOT NULL,
    position   REAL    NOT NULL DEFAULT 0,
    created_at TEXT    NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT    NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS tasks (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    list_id      INTEGER NOT NULL REFERENCES task_lists(id) ON DELETE CASCADE,
    parent_id    INTEGER REFERENCES tasks(id) ON DELETE CASCADE,
    title        TEXT    NOT NULL,
    notes        TEXT    NOT NULL DEFAULT '',
    description  TEXT    NOT NULL DEFAULT '',
    due          TEXT,
    deadline     TEXT,
    recurring    TEXT,
    status       TEXT    NOT NULL DEFAULT 'needsAction'
                 CHECK (status IN ('needsAction','completed')),
    completed_at TEXT,
    position     REAL    NOT NULL DEFAULT 0,
    created_at   TEXT    NOT NULL DEFAULT (datetime('now')),
    updated_at   TEXT    NOT NULL DEFAULT (datetime('now'))
  );

  CREATE INDEX IF NOT EXISTS idx_tasks_list   ON tasks(list_id);
  CREATE INDEX IF NOT EXISTS idx_tasks_parent ON tasks(parent_id);
`);

// Migration: add columns for databases created before they existed.
const taskCols = db.prepare('PRAGMA table_info(tasks)').all().map((c) => c.name);
if (!taskCols.includes('recurring')) {
  db.exec('ALTER TABLE tasks ADD COLUMN recurring TEXT');
}
if (!taskCols.includes('description')) {
  db.exec("ALTER TABLE tasks ADD COLUMN description TEXT NOT NULL DEFAULT ''");
}
if (!taskCols.includes('deadline')) {
  db.exec('ALTER TABLE tasks ADD COLUMN deadline TEXT');
}

// Phase 2: priority + recurrence anchor on tasks; labels with a join table.
// anchor_due keeps the RRULE DTSTART stable across completions: it is captured
// when a recurrence rule is applied and re-captured when the rule changes.
if (!taskCols.includes('priority')) {
  db.exec('ALTER TABLE tasks ADD COLUMN priority TEXT');
}
if (!taskCols.includes('anchor_due')) {
  db.exec('ALTER TABLE tasks ADD COLUMN anchor_due TEXT');
}
db.exec(`
  CREATE TABLE IF NOT EXISTS labels (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    name       TEXT    NOT NULL UNIQUE,
    color      TEXT    NOT NULL,
    created_at TEXT    NOT NULL
  );
  CREATE TABLE IF NOT EXISTS task_labels (
    task_id  INTEGER NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
    label_id INTEGER NOT NULL REFERENCES labels(id) ON DELETE CASCADE,
    PRIMARY KEY (task_id, label_id)
  );
`);

// Phase 6: task lists get an optional accent color (same palette as labels).
const listCols = db.prepare('PRAGMA table_info(task_lists)').all().map((c) => c.name);
if (!listCols.includes('color')) {
  db.exec('ALTER TABLE task_lists ADD COLUMN color TEXT');
}

// Phase 7: local profile — a display name and optional photo for the sidebar
// chip. No account system exists; this is a single optional row (id = 1) the
// user sets on demand. It is personal data, so export includes it and delete
// wipes it.
db.exec(`
  CREATE TABLE IF NOT EXISTS profile (
    id           INTEGER PRIMARY KEY CHECK (id = 1),
    display_name TEXT    NOT NULL DEFAULT '',
    avatar       BLOB,
    avatar_mime  TEXT,
    updated_at   TEXT
  );
`);

// Migration for databases created before the avatar columns existed.
const profCols = db.prepare('PRAGMA table_info(profile)').all().map((c) => c.name);
if (!profCols.includes('avatar')) {
  db.exec('ALTER TABLE profile ADD COLUMN avatar BLOB');
}
if (!profCols.includes('avatar_mime')) {
  db.exec('ALTER TABLE profile ADD COLUMN avatar_mime TEXT');
}

// Ensure a sensible default list exists on first run.
const listCount = db.prepare('SELECT COUNT(*) AS n FROM task_lists').get().n;
if (listCount === 0) {
  db.prepare('INSERT INTO task_lists (title, position) VALUES (?, ?)').run('My Task List', 1);
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------
function now() {
  return new Date().toISOString().replace('T', ' ').slice(0, 19);
}

/** Recurrence rule grammar: "FREQ[:INTERVAL][@SPEC]"
 *  FREQ     — daily | weekly | monthly | yearly
 *  INTERVAL — integer >= 1 (omitted = 1), e.g. "daily:3" = every 3 days
 *  SPEC     — weekly: comma-separated weekday codes ("weekly:MO,WE,FR")
 *             monthly: day-of-month 1–31 ("monthly@15", "monthly:2@15")
 *  Plain legacy rules ("daily", "weekly", …) remain valid.
 */
const RECUR_FREQS = ['daily', 'weekly', 'monthly', 'yearly'];
const WEEKDAY_CODES = ['MO', 'TU', 'WE', 'TH', 'FR', 'SA', 'SU'];

/** Parse and normalize a recurrence rule string; null if not recurring/invalid. */
function parseRecurRule(value) {
  if (value == null) return null;
  const raw = String(value).trim();
  if (!raw) return null;
  const at = raw.split('@');
  if (at.length > 2) return null;
  const [base, spec] = at;
  const segs = base.split(':');
  if (segs.length > 2) return null;
  const freq = segs[0];
  if (!RECUR_FREQS.includes(freq)) return null;
  let interval = 1;
  if (segs.length === 2) {
    if (!/^\d{1,3}$/.test(segs[1])) return null;
    interval = Number(segs[1]);
    if (interval < 1) return null;
  }
  let outSpec = null;
  if (spec !== undefined) {
    if (freq === 'weekly') {
      const codes = [...new Set(spec.toUpperCase().split(','))];
      if (codes.some((c) => !WEEKDAY_CODES.includes(c))) return null;
      outSpec = WEEKDAY_CODES.filter((c) => codes.includes(c)).join(',');
    } else if (freq === 'monthly') {
      if (!/^\d{1,2}$/.test(spec)) return null;
      const day = Number(spec);
      if (day < 1 || day > 31) return null;
      outSpec = String(day);
    } else {
      return null; // weekday / month-day specs only make sense for weekly / monthly
    }
  }
  let out = freq;
  if (interval > 1) out += `:${interval}`;
  if (outSpec !== null) out += `@${outSpec}`;
  return out;
}

/** Advance a YYYY-MM-DD date by a recurrence rule; null due stays null.
 *  Invalid rules leave the date untouched. */
function advanceDue(due, rule) {
  if (!due) return null;
  const parsed = parseRecurRule(rule);
  if (!parsed) return due;
  const at = parsed.split('@');
  const [base, spec] = at;
  const [freq, intStr] = base.split(':');
  const interval = intStr ? Number(intStr) : 1;
  const [y, m, d] = due.split('-').map(Number);
  const date = new Date(y, m - 1, d);
  const fmt = (dt) =>
    `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}-${String(dt.getDate()).padStart(2, '0')}`;

  if (freq === 'daily') {
    date.setDate(date.getDate() + interval);
  } else if (freq === 'weekly') {
    if (spec) {
      // Move forward to the next day that is one of the chosen weekdays.
      const codes = new Set(spec.split(','));
      const dowByDay = ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA']; // indexed by Date.getDay()
      let guard = 0; // safety net: a valid spec always matches within 7 days
      do {
        date.setDate(date.getDate() + 1);
      } while (!codes.has(dowByDay[date.getDay()]) && ++guard < 8);
    } else {
      date.setDate(date.getDate() + 7 * interval);
    }
  } else if (freq === 'monthly') {
    const targetDay = spec ? Number(spec) : d;
    date.setDate(1); // avoid setMonth overflow (Jan 31 + 1 month would land in March)
    date.setMonth(date.getMonth() + interval);
    const daysInMonth = new Date(date.getFullYear(), date.getMonth() + 1, 0).getDate();
    date.setDate(Math.min(targetDay, daysInMonth)); // clamp (e.g. day 31 -> Feb 28)
  } else if (freq === 'yearly') {
    date.setFullYear(date.getFullYear() + interval);
    if (date.getMonth() !== m - 1) date.setDate(0); // Feb 29 -> Feb 28 on non-leap years
  }
  return fmt(date);
}

/** True if `v` is a real calendar date in strict YYYY-MM-DD form.
 *  Rejects impossible dates (2026-02-30, 2026-99-99), loose forms
 *  (2026-2-3, 2026-12-15T23:59:59Z) and non-strings. */
function isValidDateOnly(v) {
  if (typeof v !== 'string') return false;
  const m = v.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return false;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  if (mo < 1 || mo > 12 || d < 1 || d > 31) return false;
  const dt = new Date(y, mo - 1, d); // local-time construction: no UTC drift
  return dt.getFullYear() === y && dt.getMonth() === mo - 1 && dt.getDate() === d;
}

/** Normalize a due-date string to YYYY-MM-DD, or null. Accepts "" as null.
 *  Anything that is not a real calendar date is rejected (null). */
function normalizeDue(due) {
  if (due === undefined || due === null || due === '') return null;
  const s = String(due).trim();
  return isValidDateOnly(s) ? s : null;
}

/** Today as YYYY-MM-DD in local time. */
function todayStr() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/** Shape a task row for the API (adds a convenient `subtasks` placeholder off). */
function serializeTask(row) {
  return {
    id: row.id,
    listId: row.list_id,
    parentId: row.parent_id,
    title: row.title,
    notes: row.notes,
    description: row.description,
    due: row.due,
    deadline: row.deadline,
    recurring: row.recurring || null,
    priority: row.priority || null,
    anchorDue: row.anchor_due || null,
    status: row.status,
    completed: row.status === 'completed',
    completedAt: row.completed_at,
    position: row.position,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function serializeList(row, taskCounts) {
  const counts = taskCounts ? taskCounts[row.id] : undefined;
  return {
    id: row.id,
    title: row.title,
    color: row.color ?? null,
    position: row.position,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    taskCount: counts ? counts.total : undefined,
    completedCount: counts ? counts.completed : undefined,
  };
}

// ---------------------------------------------------------------------------
// Prepared statements
// ---------------------------------------------------------------------------
const stmts = {
  // --- task lists ---
  listLists: db.prepare('SELECT * FROM task_lists ORDER BY position ASC, id ASC'),
  getList: db.prepare('SELECT * FROM task_lists WHERE id = ?'),
  insertList: db.prepare('INSERT INTO task_lists (title, position, color) VALUES (?, ?, ?)'),
  nextListPosition: db.prepare('SELECT COALESCE(MAX(position), 0) + 1 AS p FROM task_lists'),
  updateListTitle: db.prepare("UPDATE task_lists SET title = ?, updated_at = ? WHERE id = ?"),
  updateListColor: db.prepare('UPDATE task_lists SET color = ?, updated_at = ? WHERE id = ?'),
  updateListPosition: db.prepare('UPDATE task_lists SET position = ?, updated_at = ? WHERE id = ?'),
  deleteList: db.prepare('DELETE FROM task_lists WHERE id = ?'),
  listCounts: db.prepare(`
    SELECT list_id,
           COUNT(*) AS total,
           SUM(CASE WHEN status = 'completed' THEN 1 ELSE 0 END) AS completed
    FROM tasks GROUP BY list_id
  `),

  // --- tasks ---
  listTasks: db.prepare('SELECT * FROM tasks WHERE list_id = ? ORDER BY position ASC, id ASC'),
  getTask: db.prepare('SELECT * FROM tasks WHERE id = ?'),
  insertTask: db.prepare(`
    INSERT INTO tasks (list_id, parent_id, title, notes, description, due, deadline, recurring, priority, anchor_due, status, completed_at, position)
    VALUES (@list_id, @parent_id, @title, @notes, @description, @due, @deadline, @recurring, @priority, @anchor_due, @status, @completed_at, @position)
  `),
  nextTaskPosition: db.prepare(`
    SELECT COALESCE(MAX(position), 0) + 1 AS p
    FROM tasks WHERE list_id = ? AND IFNULL(parent_id, 0) = IFNULL(?, 0)
  `),
  deleteTask: db.prepare('DELETE FROM tasks WHERE id = ?'),
  deleteCompletedInList: db.prepare(
    "DELETE FROM tasks WHERE list_id = ? AND status = 'completed'"
  ),
  updateTask: db.prepare(`
    UPDATE tasks SET
      title        = @title,
      notes        = @notes,
      description  = @description,
      due          = @due,
      deadline     = @deadline,
      recurring    = @recurring,
      priority     = @priority,
      anchor_due   = @anchor_due,
      status       = @status,
      completed_at = @completed_at,
      parent_id    = @parent_id,
      position     = @position,
      updated_at   = @updated_at
    WHERE id = @id
  `),
  reorderTask: db.prepare('UPDATE tasks SET position = ?, updated_at = ? WHERE id = ?'),

  // --- labels ---
  listLabels: db.prepare('SELECT * FROM labels ORDER BY name COLLATE NOCASE ASC'),
  getLabel: db.prepare('SELECT * FROM labels WHERE id = ?'),
  getLabelByName: db.prepare('SELECT * FROM labels WHERE name = ? COLLATE NOCASE'),
  insertLabel: db.prepare('INSERT INTO labels (name, color, created_at) VALUES (@name, @color, @created_at)'),
  updateLabelName: db.prepare('UPDATE labels SET name = ? WHERE id = ?'),
  updateLabelColor: db.prepare('UPDATE labels SET color = ? WHERE id = ?'),
  deleteLabel: db.prepare('DELETE FROM labels WHERE id = ?'),
  allTaskLabels: db.prepare(`
    SELECT tl.task_id AS task_id, l.id AS label_id, l.name, l.color
    FROM task_labels tl JOIN labels l ON l.id = tl.label_id
  `),
  deleteTaskLabels: db.prepare('DELETE FROM task_labels WHERE task_id = ?'),
  insertTaskLabel: db.prepare('INSERT OR IGNORE INTO task_labels (task_id, label_id) VALUES (?, ?)'),
  copyTaskLabels: db.prepare('INSERT OR IGNORE INTO task_labels (task_id, label_id) SELECT ?, label_id FROM task_labels WHERE task_id = ?'),

  // --- dashboard stats (top-level tasks only) ---
  statsTotals: db.prepare(`
    SELECT
      SUM(CASE WHEN status = 'completed' THEN 1 ELSE 0 END) AS completed,
      SUM(CASE WHEN status != 'completed' THEN 1 ELSE 0 END) AS open,
      SUM(CASE WHEN status != 'completed' AND due IS NOT NULL AND due <  @today THEN 1 ELSE 0 END) AS overdue,
      SUM(CASE WHEN status != 'completed' AND due =  @today THEN 1 ELSE 0 END) AS dueToday,
      SUM(CASE WHEN status != 'completed' AND due >  @today THEN 1 ELSE 0 END) AS upcoming
    FROM tasks WHERE parent_id IS NULL
  `),
  statsByPriority: db.prepare(`
    SELECT
      SUM(CASE WHEN priority = 'P1' THEN 1 ELSE 0 END) AS p1,
      SUM(CASE WHEN priority = 'P2' THEN 1 ELSE 0 END) AS p2,
      SUM(CASE WHEN priority = 'P3' THEN 1 ELSE 0 END) AS p3,
      SUM(CASE WHEN priority IS NULL OR priority NOT IN ('P1','P2','P3') THEN 1 ELSE 0 END) AS none
    FROM tasks WHERE status != 'completed' AND parent_id IS NULL
  `),
  completionsByDay: db.prepare(`
    SELECT substr(completed_at, 1, 10) AS day, COUNT(*) AS n
    FROM tasks
    WHERE status = 'completed' AND completed_at IS NOT NULL AND substr(completed_at, 1, 10) >= @from
    GROUP BY day
  `),
  upcomingTasks: db.prepare(`
    SELECT t.*, tl.title AS list_title
    FROM tasks t JOIN task_lists tl ON tl.id = t.list_id
    WHERE t.status != 'completed' AND t.due IS NOT NULL AND t.parent_id IS NULL
    ORDER BY t.due ASC, t.id ASC
    LIMIT 20
  `),

  // --- focus mode (open tasks due or due-by-deadline today or earlier) ---
  focusTasks: db.prepare(`
    SELECT t.*, tl.title AS list_title
    FROM tasks t JOIN task_lists tl ON tl.id = t.list_id
    WHERE t.status != 'completed'
      AND ((t.due IS NOT NULL AND t.due <= @today)
        OR (t.deadline IS NOT NULL AND t.deadline <= @today))
    ORDER BY t.due IS NULL, t.due ASC,
             CASE t.priority WHEN 'P1' THEN 0 WHEN 'P2' THEN 1 WHEN 'P3' THEN 2 ELSE 3 END,
             t.id ASC
    LIMIT 100
  `),

  // --- calendar month view: open top-level tasks that can land on a day ---
  calendarOpenTasks: db.prepare(`
    SELECT t.*, tl.title AS list_title, tl.color AS list_color
    FROM tasks t JOIN task_lists tl ON tl.id = t.list_id
    WHERE t.status != 'completed' AND t.parent_id IS NULL
      AND (t.due IS NOT NULL OR t.deadline IS NOT NULL OR t.anchor_due IS NOT NULL)
    ORDER BY t.id ASC
  `),

  // --- ICS feed: every open task that has at least one date ---
  icsTasks: db.prepare(`
    SELECT t.*, tl.title AS list_title
    FROM tasks t JOIN task_lists tl ON tl.id = t.list_id
    WHERE t.status != 'completed'
      AND (t.due IS NOT NULL OR t.anchor_due IS NOT NULL OR t.deadline IS NOT NULL)
    ORDER BY t.due IS NULL, t.due ASC, t.id ASC
  `),
};

// ---------------------------------------------------------------------------
// Label helpers
// ---------------------------------------------------------------------------

/** Attach a `labels` array (of {id, name, color}) to serialized task(s).
 *  Accepts a single task or an array; returns the same shape passed in. */
function withLabels(tasks) {
  const list = Array.isArray(tasks) ? tasks : [tasks];
  if (!list.length) return tasks;
  const byTask = new Map();
  for (const r of stmts.allTaskLabels.all()) {
    if (!byTask.has(r.task_id)) byTask.set(r.task_id, []);
    byTask.get(r.task_id).push({ id: r.label_id, name: r.name, color: r.color });
  }
  for (const t of list) t.labels = byTask.get(t.id) || [];
  return tasks;
}

/** Replace a task's labels with the given label ids.
 *  Returns false if any id does not exist (nothing is changed then). */
function setTaskLabels(taskId, labelIds) {
  const known = new Set(stmts.listLabels.all().map((l) => l.id));
  for (const id of labelIds) {
    if (!Number.isSafeInteger(id) || !known.has(id)) return false;
  }
  const tx = db.transaction(() => {
    stmts.deleteTaskLabels.run(taskId);
    for (const id of new Set(labelIds)) stmts.insertTaskLabel.run(taskId, id);
  });
  tx();
  return true;
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

/** Create the next occurrence of a recurring task, carrying its subtasks,
 *  priority, labels and the (stable) recurrence anchor. */
function spawnNextOccurrence(row, rule) {
  const tx = db.transaction(() => {
    const position = stmts.nextTaskPosition.get(row.list_id, null).p;
    const info = stmts.insertTask.run({
      list_id: row.list_id,
      parent_id: null,
      title: row.title,
      notes: row.notes,
      description: row.description,
      due: advanceDue(row.due, rule),
      deadline: advanceDue(row.deadline, rule),
      recurring: rule,
      priority: row.priority || null,
      anchor_due: row.anchor_due || null, // anchor stays put; the due moves
      status: 'needsAction',
      completed_at: null,
      position,
    });
    const newId = Number(info.lastInsertRowid);
    stmts.copyTaskLabels.run(newId, row.id);
    const kids = stmts.listTasks.all(row.list_id).filter((t) => t.parent_id === row.id);
    for (const kid of kids) {
      const kidInfo = stmts.insertTask.run({
        list_id: row.list_id,
        parent_id: newId,
        title: kid.title,
        notes: kid.notes,
        description: kid.description,
        due: advanceDue(kid.due, rule),
        deadline: advanceDue(kid.deadline, rule),
        recurring: null, // only the parent repeats; subtasks just ride along
        priority: kid.priority || null,
        anchor_due: null,
        status: 'needsAction',
        completed_at: null,
        position: stmts.nextTaskPosition.get(row.list_id, newId).p,
      });
      stmts.copyTaskLabels.run(Number(kidInfo.lastInsertRowid), kid.id);
    }
  });
  tx();
}

const TaskDb = {
  // ----- task lists -----
  getLists() {
    const rows = stmts.listLists.all();
    const counts = {};
    for (const c of stmts.listCounts.all()) {
      counts[c.list_id] = { total: c.total, completed: c.completed || 0 };
    }
    return rows.map((r) => serializeList(r, counts));
  },

  getList(id) {
    const row = stmts.getList.get(id);
    if (!row) return null;
    const counts = {};
    for (const c of stmts.listCounts.all()) counts[c.list_id] = c;
    return serializeList(row, counts);
  },

  createList(title, color) {
    const position = stmts.nextListPosition.get().p;
    const c = LABEL_COLORS.includes(color) ? color : null;
    const info = stmts.insertList.run(title, position, c);
    return this.getList(info.lastInsertRowid);
  },

  updateList(id, { title, color }) {
    const existing = stmts.getList.get(id);
    if (!existing) return null;
    // Atomic like updateLabel: both writes land together or not at all.
    const tx = db.transaction(() => {
      if (title !== undefined) {
        stmts.updateListTitle.run(title, now(), id);
      }
      if (color !== undefined) {
        // null clears the color; anything not in the palette is ignored.
        const c = color === null ? null : (LABEL_COLORS.includes(color) ? color : existing.color);
        stmts.updateListColor.run(c, now(), id);
      }
    });
    tx();
    return this.getList(id);
  },

  deleteList(id) {
    const info = stmts.deleteList.run(id);
    return info.changes > 0;
  },

  reorderLists(orderedIds) {
    const tx = db.transaction((ids) => {
      ids.forEach((listId, i) => {
        stmts.updateListPosition.run(i + 1, now(), listId);
      });
    });
    tx(orderedIds);
    return this.getLists();
  },

  // ----- tasks -----
  getTasks(listId) {
    return withLabels(stmts.listTasks.all(listId).map(serializeTask));
  },

  getTask(id) {
    const row = stmts.getTask.get(id);
    return row ? withLabels(serializeTask(row)) : null;
  },

  createTask(listId, { title, notes, description, due, deadline, recurring, parentId, priority, labelIds }) {
    const list = stmts.getList.get(listId);
    if (!list) return null;

    // Enforce one-level-deep subtasks.
    if (parentId != null) {
      const parent = stmts.getTask.get(parentId);
      if (!parent || parent.list_id !== listId) return null;
      if (parent.parent_id != null) return null; // parent is already a subtask
    }

    const normDue = normalizeDue(due);
    const rule = parseRecurRule(recurring);
    const position = stmts.nextTaskPosition.get(listId, parentId ?? null).p;
    const info = stmts.insertTask.run({
      list_id: listId,
      parent_id: parentId ?? null,
      title,
      notes: notes ?? '',
      description: description ?? '',
      due: normDue,
      deadline: normalizeDue(deadline),
      recurring: rule,
      priority: priority || null,
      // Anchor the recurrence at the task's due date (or today when undated)
      // so the ICS feed / calendar projections keep a stable DTSTART.
      anchor_due: rule ? (normDue || todayStr()) : null,
      status: 'needsAction',
      completed_at: null,
      position,
    });
    const newId = Number(info.lastInsertRowid);
    if (labelIds && labelIds.length && !setTaskLabels(newId, labelIds)) {
      stmts.deleteTask.run(newId); // unknown label id — undo and report failure
      return null;
    }
    return this.getTask(newId);
  },

  updateTask(id, fields) {
    const existing = stmts.getTask.get(id);
    if (!existing) return null;

    const title = fields.title !== undefined ? fields.title : existing.title;
    const notes = fields.notes !== undefined ? fields.notes : existing.notes;
    const description = fields.description !== undefined ? (fields.description ?? '') : existing.description;
    let due = existing.due;
    if (fields.due !== undefined) due = normalizeDue(fields.due);
    let deadline = existing.deadline;
    if (fields.deadline !== undefined) deadline = normalizeDue(fields.deadline);
    let recurring = existing.recurring || null;
    if (fields.recurring !== undefined) {
      recurring = parseRecurRule(fields.recurring);
    }
    let priority = existing.priority || null;
    if (fields.priority !== undefined) priority = fields.priority || null;

    // Recurrence anchor: captured when a rule is applied, re-captured when
    // the rule changes, cleared when the rule is removed. An unchanged rule
    // keeps the existing anchor (stable DTSTART for the ICS feed).
    let anchor_due = existing.anchor_due || null;
    if (fields.recurring !== undefined) {
      if (!recurring) {
        anchor_due = null;
      } else if (parseRecurRule(existing.recurring) !== recurring) {
        anchor_due = due || todayStr();
      }
    }

    // Completion handling.
    let status = existing.status;
    let completed_at = existing.completed_at;
    if (fields.status !== undefined) {
      if (fields.status === 'completed') {
        status = 'completed';
        completed_at = completed_at || now();
      } else if (fields.status === 'needsAction') {
        status = 'needsAction';
        completed_at = null;
      }
    } else if (fields.completed !== undefined) {
      if (fields.completed) {
        status = 'completed';
        completed_at = completed_at || now();
      } else {
        status = 'needsAction';
        completed_at = null;
      }
    }

    // Parent / subtask handling (only one level deep).
    let parent_id = existing.parent_id;
    if (fields.parentId !== undefined) {
      if (fields.parentId == null) {
        parent_id = null;
      } else {
        const parent = stmts.getTask.get(fields.parentId);
        if (!parent || parent.list_id !== existing.list_id) return null;
        if (parent.parent_id != null) return null;      // no grandchildren
        if (parent.id === id) return null;              // can't be its own parent
        parent_id = fields.parentId;
      }
    }

    const position = fields.position !== undefined ? fields.position : existing.position;

    // Label replacement (the server validates ids beforehand; this is a
    // safety net — setTaskLabels changes nothing when an id is unknown).
    if (fields.labelIds !== undefined && !setTaskLabels(id, fields.labelIds)) return null;

    stmts.updateTask.run({
      id,
      title,
      notes: notes ?? '',
      description: description ?? '',
      due,
      deadline,
      recurring,
      priority,
      anchor_due,
      status,
      completed_at,
      parent_id,
      position,
      updated_at: now(),
    });

    // Recurrence: completing a recurring top-level task creates the next
    // occurrence (title/notes/description carried over, due & deadline
    // advanced by the rule, subtasks copied with their dates advanced).
    if (status === 'completed' && existing.status !== 'completed' &&
        parseRecurRule(existing.recurring) && existing.parent_id == null) {
      spawnNextOccurrence(existing, existing.recurring);
    }

    return this.getTask(id);
  },

  deleteTask(id) {
    const info = stmts.deleteTask.run(id);
    return info.changes > 0;
  },

  clearCompleted(listId) {
    const info = stmts.deleteCompletedInList.run(listId);
    return info.changes;
  },

  reorderTasks(orderedIds) {
    const tx = db.transaction((ids) => {
      ids.forEach((taskId, i) => {
        stmts.reorderTask.run(i + 1, now(), taskId);
      });
    });
    tx(orderedIds);
    return true;
  },

  // ----- labels -----
  getLabels() {
    return stmts.listLabels.all();
  },

  createLabel({ name, color }) {
    const n = String(name ?? '').trim();
    if (!n || n.length > 40) return null;
    const existing = stmts.getLabelByName.get(n);
    if (existing) return existing; // idempotent: same name -> existing label
    const c = LABEL_COLORS.includes(color) ? color : LABEL_COLORS[0];
    const info = stmts.insertLabel.run({ name: n, color: c, created_at: now() });
    return stmts.getLabel.get(info.lastInsertRowid);
  },

  /** Rename and/or recolor a label.
   *  Returns:
   *    { ok: true,  label }        — updated
   *    { ok: false, code: 404 }    — no such label
   *    { ok: false, code: 400, reason: 'name' }   — invalid name (empty / >40)
   *    { ok: false, code: 409, reason: 'name' }   — name taken by another label
   *    { ok: false, code: 400, reason: 'color' }  — color not in the palette */
  updateLabel(id, { name, color }) {
    const existing = stmts.getLabel.get(id);
    if (!existing) return { ok: false, code: 404 };
    // Validate everything before writing anything: a rejected color must not
    // leave a half-applied rename behind (and vice versa).
    if (color !== undefined && !LABEL_COLORS.includes(color)) {
      return { ok: false, code: 400, reason: 'color' };
    }
    let n = null;
    if (name !== undefined) {
      n = String(name ?? '').trim();
      if (!n || n.length > 40) return { ok: false, code: 400, reason: 'name' };
      const clash = stmts.getLabelByName.get(n);
      if (clash && clash.id !== id) return { ok: false, code: 409, reason: 'name' };
    }
    if (n !== null) stmts.updateLabelName.run(n, id);
    if (color !== undefined) stmts.updateLabelColor.run(color, id);
    return { ok: true, label: stmts.getLabel.get(id) };
  },

  deleteLabel(id) {
    const info = stmts.deleteLabel.run(id);
    return info.changes > 0;
  },

  // ----- dashboard stats -----
  getStats() {
    const d = new Date();
    const fmt = (dt) =>
      `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}-${String(dt.getDate()).padStart(2, '0')}`;
    const today = fmt(d);

    const totals = stmts.statsTotals.get({ today });
    const byPriority = stmts.statsByPriority.get();

    // Completions per day for the last 7 days (zero-filled, oldest first).
    const byDay = {};
    for (const r of stmts.completionsByDay.all({ from: fmt(new Date(d.getFullYear(), d.getMonth(), d.getDate() - 6)) })) {
      byDay[r.day] = r.n;
    }
    const last7 = [];
    for (let i = 6; i >= 0; i--) {
      const key = fmt(new Date(d.getFullYear(), d.getMonth(), d.getDate() - i));
      last7.push({ date: key, count: byDay[key] || 0 });
    }

    const upcomingTasks = withLabels(
      stmts.upcomingTasks.all().map((r) => ({
        ...serializeTask(r),
        listTitle: r.list_title,
      }))
    );

    return {
      completed: { total: totals.completed || 0, last7 },
      open: {
        total: totals.open || 0,
        overdue: totals.overdue || 0,
        dueToday: totals.dueToday || 0,
        upcoming: totals.upcoming || 0,
        byPriority: {
          P1: byPriority.p1 || 0,
          P2: byPriority.p2 || 0,
          P3: byPriority.p3 || 0,
          none: byPriority.none || 0,
        },
      },
      upcomingTasks,
    };
  },

  // ----- focus mode -----
  /** Open tasks due (or deadline-due) today or earlier, across all lists,
   *  ordered: dated first, then by priority (P1..P3), then id. */
  getFocusTasks() {
    return withLabels(
      stmts.focusTasks.all({ today: todayStr() }).map((r) => ({
        ...serializeTask(r),
        listTitle: r.list_title,
      }))
    );
  },

  // ----- ICS feed -----
  /** Every open task with at least one date, for the subscribable feed and
   *  per-task export. Labels attached for CATEGORIES. */
  getIcsTasks() {
    return withLabels(stmts.icsTasks.all().map(serializeTask));
  },

  // ----- calendar month view -----
  /** Build the calendar grid for a month (`month` is 1-based).
   *  Returns a Sunday-start grid of 4–6 weeks plus every event landing on a
   *  visible day:
   *    kind 'due'      — a stored due date (solid bar)
   *    kind 'deadline' — a stored deadline (flag marker)
   *    kind 'ghost'    — a projected future occurrence of a recurring task
   *                       (read-only; the stored date itself is skipped
   *                       because it already appears as a solid bar)
   *  Returns null when year/month are out of range. */
  getCalendarMonth(year, month) {
    if (!Number.isInteger(year) || year < 1970 || year > 9999) return null;
    if (!Number.isInteger(month) || month < 1 || month > 12) return null;

    const fmt = (dt) =>
      `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}-${String(dt.getDate()).padStart(2, '0')}`;
    const first = new Date(year, month - 1, 1);
    const gridStart = new Date(year, month - 1, 1 - first.getDay()); // Sunday on/before the 1st
    const weeks = Math.ceil((first.getDay() + new Date(year, month, 0).getDate()) / 7);
    const gridEnd = new Date(gridStart.getFullYear(), gridStart.getMonth(), gridStart.getDate() + weeks * 7 - 1);
    const startStr = fmt(gridStart);
    const endStr = fmt(gridEnd);

    const tasks = withLabels(
      stmts.calendarOpenTasks.all().map((r) => ({
        ...serializeTask(r),
        listTitle: r.list_title,
        listColor: r.list_color ?? null,
      }))
    );
    const events = [];
    for (const task of tasks) {
      const base = {
        taskId: task.id,
        title: task.title,
        listId: task.listId,
        listTitle: task.listTitle,
        listColor: task.listColor,
        priority: task.priority,
        labels: task.labels || [],
        recurring: task.recurring,
      };
      if (task.due && task.due >= startStr && task.due <= endStr) {
        events.push({ ...base, date: task.due, kind: 'due' });
      }
      if (task.deadline && task.deadline >= startStr && task.deadline <= endStr) {
        events.push({ ...base, date: task.deadline, kind: 'deadline' });
      }
      // Ghost projections: walk the recurrence forward from the stored due
      // date (skipping it) until past the grid. ISO dates compare correctly
      // as strings; the caps guard against pathological rules.
      const rule = parseRecurRule(task.recurring);
      if (rule && task.due) {
        let cursor = task.due;
        for (let i = 0; i < 500; i++) {
          const next = advanceDue(cursor, rule);
          if (!next || next === cursor) break; // no progress -> stop
          cursor = next;
          if (cursor > endStr) break;
          if (cursor >= startStr) events.push({ ...base, date: cursor, kind: 'ghost' });
        }
      }
    }
    events.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : a.taskId - b.taskId));
    return { year, month, weeks, gridStart: startStr, gridEnd: endStr, events };
  },

  // ---- Phase 7: privacy & data control -------------------------------------

  /** Local profile: the display name shown on the sidebar chip ('' when the
   *  user has not set one) and whether a photo is stored. The photo bytes
   *  themselves are served by GET /api/profile/avatar, never embedded here.
   *  No accounts exist — this is just a label. */
  getProfile() {
    // length() keeps the BLOB out of memory for a boolean, and treats a
    // zero-length BLOB as "no photo" instead of truthy.
    const row = db
      .prepare('SELECT display_name, length(avatar) > 0 AS has_avatar FROM profile WHERE id = 1')
      .get();
    return {
      display_name: row ? row.display_name : '',
      has_avatar: !!(row && row.has_avatar),
    };
  },

  /** Set the display name (singleton row upsert). The server validates
   *  before calling; this trims/caps defensively as well. */
  setProfileName(name) {
    const trimmed = String(name).trim().slice(0, 80);
    db.prepare(
      `INSERT INTO profile (id, display_name, updated_at) VALUES (1, ?, ?)
       ON CONFLICT(id) DO UPDATE SET display_name = excluded.display_name,
                                     updated_at   = excluded.updated_at`
    ).run(trimmed, now());
    return { display_name: trimmed };
  },

  /** Store (or, with buf = null, clear) the profile photo. The server has
   *  already validated the mime type and byte size before calling. */
  setProfileAvatar(mime, buf) {
    db.prepare(
      `INSERT INTO profile (id, avatar, avatar_mime, updated_at) VALUES (1, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET avatar      = excluded.avatar,
                                     avatar_mime = excluded.avatar_mime,
                                     updated_at  = excluded.updated_at`
    ).run(buf, mime, now());
  },

  /** Raw photo bytes + mime for GET /api/profile/avatar, or null when unset. */
  getProfileAvatar() {
    const row = db.prepare('SELECT avatar, avatar_mime FROM profile WHERE id = 1').get();
    if (!row || !row.avatar) return null;
    return { mime: row.avatar_mime || 'application/octet-stream', data: row.avatar };
  },

  /** Full machine-readable dump of every row (GDPR Art. 15 access / Art. 20
   *  portability). Raw column values as stored — no reshaping, nothing
   *  dropped — so the JSON round-trips through a re-import someday. */
  exportAll() {
    const prof = db.prepare('SELECT display_name, avatar, avatar_mime FROM profile WHERE id = 1').get();
    return {
      exported_at: now(),
      app: 'tasks',
      profile: prof
        ? {
            display_name: prof.display_name,
            avatar_mime: prof.avatar ? prof.avatar_mime : null,
            avatar_base64: prof.avatar ? Buffer.from(prof.avatar).toString('base64') : null,
          }
        : { display_name: '', avatar_mime: null, avatar_base64: null },
      task_lists: stmts.listLists.all(),
      tasks: db.prepare('SELECT * FROM tasks ORDER BY id ASC').all(),
      labels: db.prepare('SELECT * FROM labels ORDER BY id ASC').all(),
      task_labels: db.prepare('SELECT * FROM task_labels ORDER BY task_id ASC, label_id ASC').all(),
    };
  },

  /** Permanent wipe: every user row is deleted, then the database file is
   *  compacted with VACUUM so deleted content is not recoverable from the
   *  file's free pages. Deletes are explicit and ordered FK-safe (join
   *  table and children before their parents); VACUUM runs outside the
   *  transaction because SQLite refuses to compact inside one. */
  deleteAll() {
    db.exec('BEGIN');
    try {
      db.exec('DELETE FROM task_labels');
      db.exec('DELETE FROM tasks');
      db.exec('DELETE FROM task_lists');
      db.exec('DELETE FROM labels');
      db.exec('DELETE FROM profile');
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
    db.exec('VACUUM');
  },
};

module.exports = { db, TaskDb, parseRecurRule, isValidDateOnly, LABEL_COLORS, PRIORITIES };
