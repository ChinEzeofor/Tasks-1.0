/**
 * db.js — SQLite persistence layer for the Google Tasks clone.
 *
 * Data model (mirrors the shape of the real Google Tasks API, simplified):
 *   task_lists : id, title, position, created_at, updated_at
 *   tasks      : id, list_id, parent_id (subtask -> parent), title, notes,
 *                due (YYYY-MM-DD or null), status (needsAction|completed),
 *                completed_at, position, created_at, updated_at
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
  insertList: db.prepare('INSERT INTO task_lists (title, position) VALUES (?, ?)'),
  nextListPosition: db.prepare('SELECT COALESCE(MAX(position), 0) + 1 AS p FROM task_lists'),
  updateListTitle: db.prepare("UPDATE task_lists SET title = ?, updated_at = ? WHERE id = ?"),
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
    INSERT INTO tasks (list_id, parent_id, title, notes, description, due, deadline, recurring, status, completed_at, position)
    VALUES (@list_id, @parent_id, @title, @notes, @description, @due, @deadline, @recurring, @status, @completed_at, @position)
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
      status       = @status,
      completed_at = @completed_at,
      parent_id    = @parent_id,
      position     = @position,
      updated_at   = @updated_at
    WHERE id = @id
  `),
  reorderTask: db.prepare('UPDATE tasks SET position = ?, updated_at = ? WHERE id = ?'),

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
};

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

/** Create the next occurrence of a recurring task, carrying its subtasks. */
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
      status: 'needsAction',
      completed_at: null,
      position,
    });
    const newId = Number(info.lastInsertRowid);
    const kids = stmts.listTasks.all(row.list_id).filter((t) => t.parent_id === row.id);
    for (const kid of kids) {
      stmts.insertTask.run({
        list_id: row.list_id,
        parent_id: newId,
        title: kid.title,
        notes: kid.notes,
        description: kid.description,
        due: advanceDue(kid.due, rule),
        deadline: advanceDue(kid.deadline, rule),
        recurring: null, // only the parent repeats; subtasks just ride along
        status: 'needsAction',
        completed_at: null,
        position: stmts.nextTaskPosition.get(row.list_id, newId).p,
      });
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

  createList(title) {
    const position = stmts.nextListPosition.get().p;
    const info = stmts.insertList.run(title, position);
    return this.getList(info.lastInsertRowid);
  },

  updateList(id, { title }) {
    const existing = stmts.getList.get(id);
    if (!existing) return null;
    if (title !== undefined) {
      stmts.updateListTitle.run(title, now(), id);
    }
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
    return stmts.listTasks.all(listId).map(serializeTask);
  },

  getTask(id) {
    const row = stmts.getTask.get(id);
    return row ? serializeTask(row) : null;
  },

  createTask(listId, { title, notes, description, due, deadline, recurring, parentId }) {
    const list = stmts.getList.get(listId);
    if (!list) return null;

    // Enforce one-level-deep subtasks.
    if (parentId != null) {
      const parent = stmts.getTask.get(parentId);
      if (!parent || parent.list_id !== listId) return null;
      if (parent.parent_id != null) return null; // parent is already a subtask
    }

    const position = stmts.nextTaskPosition.get(listId, parentId ?? null).p;
    const info = stmts.insertTask.run({
      list_id: listId,
      parent_id: parentId ?? null,
      title,
      notes: notes ?? '',
      description: description ?? '',
      due: normalizeDue(due),
      deadline: normalizeDue(deadline),
      recurring: parseRecurRule(recurring),
      status: 'needsAction',
      completed_at: null,
      position,
    });
    return this.getTask(info.lastInsertRowid);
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

    stmts.updateTask.run({
      id,
      title,
      notes: notes ?? '',
      description: description ?? '',
      due,
      deadline,
      recurring,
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

  // ----- dashboard stats -----
  getStats() {
    const d = new Date();
    const fmt = (dt) =>
      `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}-${String(dt.getDate()).padStart(2, '0')}`;
    const today = fmt(d);

    const totals = stmts.statsTotals.get({ today });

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

    const upcomingTasks = stmts.upcomingTasks.all().map((r) => ({
      ...serializeTask(r),
      listTitle: r.list_title,
    }));

    return {
      completed: { total: totals.completed || 0, last7 },
      open: {
        total: totals.open || 0,
        overdue: totals.overdue || 0,
        dueToday: totals.dueToday || 0,
        upcoming: totals.upcoming || 0,
      },
      upcomingTasks,
    };
  },
};

module.exports = { db, TaskDb, parseRecurRule, isValidDateOnly };
