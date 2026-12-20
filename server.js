/**
 * server.js — REST API + static frontend for Tasks.
 *
 * Endpoints mirror the shape of the Google Tasks API (simplified):
 *
 *   GET    /api/health
 *   GET    /api/tasklists
 *   POST   /api/tasklists                      { title, color? }
 *   GET    /api/tasklists/:id
 *   PATCH  /api/tasklists/:id                   { title?, color? }  (color:null clears)
 *   DELETE /api/tasklists/:id
 *   POST   /api/tasklists/reorder               { ids: [..] }
 *
 *   GET    /api/tasklists/:id/tasks
 *   POST   /api/tasklists/:id/tasks             { title, notes?, description?, due?, deadline?, recurring?, parentId?, priority?, labelIds? }
 *   GET    /api/tasks/:id
 *   PATCH  /api/tasks/:id                       { title?, notes?, description?, due?, deadline?, recurring?, status?/completed?, parentId?, position?, priority?, labelIds? }
 *   DELETE /api/tasks/:id
 *   POST   /api/tasks/reorder                   { ids: [..] }
 *   DELETE /api/tasklists/:id/cleartasks        remove all completed tasks in a list
 *
 *   GET    /api/labels                          all labels
 *   POST   /api/labels                          { name, color? }  (idempotent on name)
 *   PATCH  /api/labels/:id                      { name?, color? }
 *   DELETE /api/labels/:id                      removes the label (and its task links)
 *
 *   GET    /api/stats                           dashboard counts + upcoming tasks
 *
 *   GET    /api/focus                           open tasks due today or earlier
 *   GET    /api/calendar?year=YYYY&month=M      month grid + events (ghost projections included)
 *
 *   GET    /calendar.ics                        subscribable iCal feed (open tasks, RRULEs)
 *   GET    /api/tasks/:id.ics                   single-task calendar export
 *
 * Phase 7 — privacy & data control:
 *   GET    /api/profile                         local display name for the chip
 *   PUT    /api/profile                         { display_name, avatar? } (name <= 80 chars;
 *                                               avatar is a PNG/JPEG/WebP data URL or null)
 *   GET    /api/profile/avatar                  the stored photo (404 when unset)
 *   GET    /api/export                          full JSON dump (download)
 *   DELETE /api/data                            permanent wipe; requires { confirm: "DELETE" }
 *   POST   /api/report                          { what, steps?, contact? } -> forwards to
 *                                               REPORT_WEBHOOK_URL env (501 when unset)
 *   GET    /privacy                             privacy policy (serves PRIVACY.md)
 */

const fs = require('fs');
const path = require('path');
const express = require('express');
const { TaskDb, parseRecurRule, isValidDateOnly, LABEL_COLORS, PRIORITIES } = require('./db');
const { buildCalendarIcs } = require('./ics');

const app = express();
const PORT = process.env.PORT || 3000;

app.disable('x-powered-by');

// Strict CSP plus nosniff. Everything the app loads is same-origin (fonts are
// self-hosted); the favicon is a data: URI. No inline scripts or styles — the
// theme boot script lives in theme.js so script-src can stay 'self'.
app.use((req, res, next) => {
  res.setHeader(
    'Content-Security-Policy',
    "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; " +
      "font-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'self'; " +
      "frame-ancestors 'none'; form-action 'self'"
  );
  res.setHeader('X-Content-Type-Options', 'nosniff');
  next();
});

app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

// --- helpers ---------------------------------------------------------------
function sendError(res, status, message) {
  res.status(status).json({ error: { code: status, message } });
}

/** Longest accepted title (task or list). Bounds what can land in SQLite. */
const MAX_TITLE_LEN = 500;

function requireTitle(value) {
  return typeof value === 'string'
    && value.trim().length > 0
    && value.trim().length <= MAX_TITLE_LEN;
}

/** Validate the recurring field: undefined = leave as-is, null/'' = clear,
 *  otherwise a rule string like "daily", "daily:3", "weekly:MO,WE,FR",
 *  "monthly@15", "monthly:2@15" or "yearly". Returns false if invalid. */
function normalizeRecurring(value) {
  if (value === undefined) return undefined;
  if (value == null || value === '') return null;
  if (typeof value !== 'string') return false;
  const rule = parseRecurRule(value);
  return rule === null ? false : rule;
}

/** Parse a route :id segment. Must be plain decimal digits forming a positive
 *  safe integer — rejects "0x2", "2e0", "2.0", "+2", " 2", "abc" etc.
 *  Returns null when invalid. */
function parseRouteId(value) {
  if (typeof value !== 'string' || !/^\d+$/.test(value)) return null;
  const n = Number(value);
  return Number.isSafeInteger(n) && n > 0 ? n : null;
}

/** Read + validate a :id route param, sending 400 and returning null if bad. */
function requireRouteId(req, res) {
  const id = parseRouteId(req.params.id);
  if (id === null) {
    sendError(res, 400, 'Invalid id: expected a positive integer.');
    return null;
  }
  return id;
}

/** Validate a reorder body: "ids" must be an array of unique positive safe
 *  integers (max 10000). Sends 400 and returns null when invalid. */
function requireReorderIds(req, res) {
  const { ids } = req.body || {};
  if (!Array.isArray(ids)) {
    sendError(res, 400, 'Field "ids" must be an array.');
    return null;
  }
  if (ids.length > 10000) {
    sendError(res, 400, 'Field "ids" may hold at most 10000 entries.');
    return null;
  }
  const seen = new Set();
  for (const id of ids) {
    if (!Number.isSafeInteger(id) || id <= 0) {
      sendError(res, 400, 'Every entry in "ids" must be a positive integer.');
      return null;
    }
    if (seen.has(id)) {
      sendError(res, 400, 'Field "ids" must not contain duplicates.');
      return null;
    }
    seen.add(id);
  }
  return ids;
}

/** Validate an optional date field (due/deadline): undefined/null/"" pass,
 *  anything else must be a real calendar date in YYYY-MM-DD form.
 *  Returns true when the value is acceptable. */
function dateFieldOk(value) {
  if (value === undefined || value === null || value === '') return true;
  return typeof value === 'string' && isValidDateOnly(value.trim());
}

/** Validate an optional parentId: null/undefined pass, anything else must be
 *  a positive safe integer. Returns false when the value is unacceptable. */
function parentIdOk(value) {
  if (value === undefined || value === null) return true;
  return Number.isSafeInteger(value) && value > 0;
}

/** Validate the priority field: undefined = keep, null/"" = clear, otherwise
 *  a case-insensitive P1/P2/P3 string (normalized to uppercase).
 *  Returns the normalized value, null to clear, or false when invalid. */
function normalizePriority(value) {
  if (value === undefined) return undefined;
  if (value === null || value === '') return null;
  if (typeof value !== 'string') return false;
  const p = value.trim().toUpperCase();
  return PRIORITIES.includes(p) ? p : false;
}

/** Validate a task-list accent color: undefined = keep/ignore, null = clear,
 *  otherwise one of LABEL_COLORS. Returns the value, null, or false when invalid. */
function normalizeListColor(value) {
  if (value === undefined) return undefined;
  if (value === null) return null;
  if (typeof value !== 'string' || !LABEL_COLORS.includes(value)) return false;
  return value;
}

/** Validate labelIds: undefined = keep, otherwise an array (max 50) of
 *  positive safe integers that all exist as labels. Returns the array
 *  (deduplicated) or false when invalid. */
function normalizeLabelIds(value) {
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || value.length > 50) return false;
  const known = new Set(TaskDb.getLabels().map((l) => l.id));
  const seen = new Set();
  for (const id of value) {
    if (!Number.isSafeInteger(id) || id <= 0 || !known.has(id)) return false;
    seen.add(id);
  }
  return [...seen];
}

// --- health ----------------------------------------------------------------
app.get('/api/health', (req, res) => {
  res.json({ status: 'ok', time: new Date().toISOString() });
});

// --- task lists ------------------------------------------------------------
app.get('/api/tasklists', (req, res) => {
  res.json(TaskDb.getLists());
});

app.post('/api/tasklists', (req, res) => {
  const { title, color } = req.body || {};
  if (!requireTitle(title)) return sendError(res, 400, `Field "title" is required (1–${MAX_TITLE_LEN} characters).`);
  const c = normalizeListColor(color);
  if (c === false) {
    return sendError(res, 400, `Field "color" must be one of: ${LABEL_COLORS.join(', ')}.`);
  }
  const list = TaskDb.createList(title.trim(), c);
  res.status(201).json(list);
});

app.post('/api/tasklists/reorder', (req, res) => {
  const ids = requireReorderIds(req, res);
  if (ids === null) return;
  res.json(TaskDb.reorderLists(ids));
});

app.get('/api/tasklists/:id', (req, res) => {
  const id = requireRouteId(req, res);
  if (id === null) return;
  const list = TaskDb.getList(id);
  if (!list) return sendError(res, 404, 'Task list not found.');
  res.json(list);
});

app.patch('/api/tasklists/:id', (req, res) => {
  const id = requireRouteId(req, res);
  if (id === null) return;
  const { title, color } = req.body || {};
  if (title !== undefined && !requireTitle(title)) {
    return sendError(res, 400, `Field "title" must be a string of 1–${MAX_TITLE_LEN} characters.`);
  }
  const c = normalizeListColor(color);
  if (c === false) {
    return sendError(res, 400, `Field "color" must be one of: ${LABEL_COLORS.join(', ')} or null.`);
  }
  const list = TaskDb.updateList(id, {
    title: title !== undefined ? title.trim() : undefined,
    color: c,
  });
  if (!list) return sendError(res, 404, 'Task list not found.');
  res.json(list);
});

app.delete('/api/tasklists/:id', (req, res) => {
  const id = requireRouteId(req, res);
  if (id === null) return;
  const ok = TaskDb.deleteList(id);
  if (!ok) return sendError(res, 404, 'Task list not found.');
  res.status(204).end();
});

// Remove all completed tasks within a list (like Google's "Clear completed").
app.delete('/api/tasklists/:id/cleartasks', (req, res) => {
  const id = requireRouteId(req, res);
  if (id === null) return;
  const list = TaskDb.getList(id);
  if (!list) return sendError(res, 404, 'Task list not found.');
  const removed = TaskDb.clearCompleted(list.id);
  res.json({ removed });
});

// --- tasks -----------------------------------------------------------------
app.get('/api/tasklists/:id/tasks', (req, res) => {
  const id = requireRouteId(req, res);
  if (id === null) return;
  const list = TaskDb.getList(id);
  if (!list) return sendError(res, 404, 'Task list not found.');
  res.json(TaskDb.getTasks(list.id));
});

app.post('/api/tasklists/:id/tasks', (req, res) => {
  const listId = requireRouteId(req, res);
  if (listId === null) return;
  const list = TaskDb.getList(listId);
  if (!list) return sendError(res, 404, 'Task list not found.');

  const { title, notes, description, due, deadline, recurring, parentId, priority, labelIds } = req.body || {};
  if (!requireTitle(title)) return sendError(res, 400, `Field "title" is required (1–${MAX_TITLE_LEN} characters).`);
  if (!dateFieldOk(due)) {
    return sendError(res, 400, 'Field "due" must be a real calendar date in YYYY-MM-DD form.');
  }
  if (!dateFieldOk(deadline)) {
    return sendError(res, 400, 'Field "deadline" must be a real calendar date in YYYY-MM-DD form.');
  }
  if (!parentIdOk(parentId)) {
    return sendError(res, 400, 'Field "parentId" must be null or a positive integer.');
  }

  const rule = normalizeRecurring(recurring);
  if (rule === false) {
    return sendError(res, 400, `Field "recurring" must be null, "", or a rule like daily, daily:3, weekly@MO,WE,FR, monthly@15, yearly.`);
  }
  const prio = normalizePriority(priority);
  if (prio === false) {
    return sendError(res, 400, 'Field "priority" must be null or one of P1, P2, P3.');
  }
  const lids = normalizeLabelIds(labelIds);
  if (lids === false) {
    return sendError(res, 400, 'Field "labelIds" must be an array of existing label ids.');
  }

  const task = TaskDb.createTask(listId, {
    title: title.trim(),
    notes,
    description,
    due,
    deadline,
    recurring: rule,
    parentId: parentId != null ? parentId : null,
    priority: prio,
    labelIds: lids,
  });
  if (!task) {
    return sendError(res, 400, 'Invalid parent task (subtasks may only be one level deep).');
  }
  res.status(201).json(task);
});

// NOTE: registered before '/api/tasks/:id' so "5.ics" is not swallowed by
// the :id route (which would then fail id validation).
app.get('/api/tasks/:id.ics', (req, res) => {
  const id = requireRouteId(req, res);
  if (id === null) return;
  const task = TaskDb.getTask(id);
  if (!task) return sendError(res, 404, 'Task not found.');
  res.setHeader('Content-Type', 'text/calendar; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="task-${id}.ics"`);
  res.send(buildCalendarIcs([task], task.title));
});

app.get('/api/tasks/:id', (req, res) => {
  const id = requireRouteId(req, res);
  if (id === null) return;
  const task = TaskDb.getTask(id);
  if (!task) return sendError(res, 404, 'Task not found.');
  res.json(task);
});

app.patch('/api/tasks/:id', (req, res) => {
  const id = requireRouteId(req, res);
  if (id === null) return;
  const body = req.body || {};

  if (body.title !== undefined && !requireTitle(body.title)) {
    return sendError(res, 400, `Field "title" must be a string of 1–${MAX_TITLE_LEN} characters.`);
  }
  if (!dateFieldOk(body.due)) {
    return sendError(res, 400, 'Field "due" must be a real calendar date in YYYY-MM-DD form.');
  }
  if (!dateFieldOk(body.deadline)) {
    return sendError(res, 400, 'Field "deadline" must be a real calendar date in YYYY-MM-DD form.');
  }
  if (!parentIdOk(body.parentId)) {
    return sendError(res, 400, 'Field "parentId" must be null or a positive integer.');
  }
  if (body.position !== undefined && !Number.isFinite(body.position)) {
    return sendError(res, 400, 'Field "position" must be a number.');
  }
  if (body.priority !== undefined && normalizePriority(body.priority) === false) {
    return sendError(res, 400, 'Field "priority" must be null or one of P1, P2, P3.');
  }
  if (body.labelIds !== undefined && normalizeLabelIds(body.labelIds) === false) {
    return sendError(res, 400, 'Field "labelIds" must be an array of existing label ids.');
  }

  const fields = {};
  if (body.title !== undefined) fields.title = body.title.trim();
  if (body.notes !== undefined) fields.notes = body.notes;
  if (body.description !== undefined) fields.description = body.description;
  if (body.due !== undefined) fields.due = body.due;
  if (body.deadline !== undefined) fields.deadline = body.deadline;
  if (body.recurring !== undefined) {
    const rule = normalizeRecurring(body.recurring);
    if (rule === false) {
      return sendError(res, 400, `Field "recurring" must be null, "", or a rule like daily, daily:3, weekly@MO,WE,FR, monthly@15, yearly.`);
    }
    fields.recurring = rule;
  }
  if (body.priority !== undefined) fields.priority = normalizePriority(body.priority);
  if (body.labelIds !== undefined) fields.labelIds = normalizeLabelIds(body.labelIds);
  if (body.status !== undefined) fields.status = body.status;
  if (body.completed !== undefined) fields.completed = body.completed;
  if (body.parentId !== undefined) fields.parentId = body.parentId != null ? body.parentId : null;
  if (body.position !== undefined) fields.position = body.position;

  const task = TaskDb.updateTask(id, fields);
  if (!task) return sendError(res, 404, 'Task not found, or invalid subtask parent.');
  res.json(task);
});

app.delete('/api/tasks/:id', (req, res) => {
  const id = requireRouteId(req, res);
  if (id === null) return;
  const ok = TaskDb.deleteTask(id);
  if (!ok) return sendError(res, 404, 'Task not found.');
  res.status(204).end();
});

app.post('/api/tasks/reorder', (req, res) => {
  const ids = requireReorderIds(req, res);
  if (ids === null) return;
  TaskDb.reorderTasks(ids);
  res.json({ ok: true });
});

// --- labels ------------------------------------------------------------------
app.get('/api/labels', (req, res) => {
  res.json(TaskDb.getLabels());
});

app.post('/api/labels', (req, res) => {
  const { name, color } = req.body || {};
  if (typeof name !== 'string' || !name.trim() || name.trim().length > 40) {
    return sendError(res, 400, 'Field "name" must be a non-empty string of at most 40 characters.');
  }
  if (color !== undefined && (typeof color !== 'string' || !LABEL_COLORS.includes(color))) {
    return sendError(res, 400, `Field "color" must be one of: ${LABEL_COLORS.join(', ')}.`);
  }
  const label = TaskDb.createLabel({ name, color });
  if (!label) return sendError(res, 400, 'Invalid label.');
  res.status(201).json(label);
});

app.patch('/api/labels/:id', (req, res) => {
  const id = requireRouteId(req, res);
  if (id === null) return;
  const { name, color } = req.body || {};
  if (name === undefined && color === undefined) {
    return sendError(res, 400, 'Provide "name" and/or "color" to update.');
  }
  const result = TaskDb.updateLabel(id, { name, color });
  if (!result.ok) {
    if (result.code === 404) return sendError(res, 404, 'Label not found.');
    if (result.code === 409) return sendError(res, 409, 'Another label with that name already exists.');
    if (result.reason === 'name') {
      return sendError(res, 400, 'Field "name" must be a non-empty string of at most 40 characters.');
    }
    return sendError(res, 400, `Field "color" must be one of: ${LABEL_COLORS.join(', ')}.`);
  }
  res.json(result.label);
});

app.delete('/api/labels/:id', (req, res) => {
  const id = requireRouteId(req, res);
  if (id === null) return;
  const ok = TaskDb.deleteLabel(id);
  if (!ok) return sendError(res, 404, 'Label not found.');
  res.status(204).end();
});

// --- dashboard stats ---------------------------------------------------------
app.get('/api/stats', (req, res) => {
  res.json(TaskDb.getStats());
});

// --- focus mode -----------------------------------------------------------------
app.get('/api/focus', (req, res) => {
  res.json(TaskDb.getFocusTasks());
});

// --- calendar month view ---------------------------------------------------------
app.get('/api/calendar', (req, res) => {
  const year = Number(req.query.year);
  const month = Number(req.query.month);
  const result = TaskDb.getCalendarMonth(year, month);
  if (!result) {
    return sendError(res, 400, 'Query params "year" (1970-9999) and "month" (1-12) are required.');
  }
  res.json(result);
});

// --- iCal: subscribable feed (must precede the SPA fallback below) ---------------
app.get('/calendar.ics', (req, res) => {
  res.setHeader('Content-Type', 'text/calendar; charset=utf-8');
  res.setHeader('Content-Disposition', 'inline; filename="tasks.ics"');
  res.send(buildCalendarIcs(TaskDb.getIcsTasks(), 'Tasks'));
});

// --- Phase 7: privacy & data control ----------------------------------------

// Local profile — display name and photo for the sidebar chip (no account
// system). The photo arrives as a data URL, is validated here (mime, size,
// magic bytes) and is stored as raw bytes; it is served back by
// GET /api/profile/avatar.
const AVATAR_DATA_URL = /^data:image\/(png|jpeg|webp);base64,([A-Za-z0-9+/]+={0,2})$/;
const AVATAR_MAX_BYTES = 64 * 1024; // 64 KiB → at most 87,384 base64 chars — inside the 100 KB body limit

/** The bytes must actually begin with the declared format's magic bytes:
 *  the mime in a data URL is self-reported, so without this any content
 *  could be stored and served back as image/png. */
function avatarBytesMatch(type, buf) {
  if (type === 'png') {
    return buf.length >= 8 && buf.subarray(0, 8).equals(
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
    );
  }
  if (type === 'jpeg') {
    return buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff;
  }
  if (type === 'webp') {
    // Byte-exact compare: toString('ascii') masks the high bit, which would
    // let high-bit-mangled bytes like 0xD2 0xC9 ... decode as "RIFF".
    return buf.length >= 12
      && buf.subarray(0, 4).equals(Buffer.from('RIFF', 'ascii'))
      && buf.subarray(8, 12).equals(Buffer.from('WEBP', 'ascii'));
  }
  return false;
}

app.get('/api/profile', (req, res) => {
  res.json(TaskDb.getProfile());
});

app.get('/api/profile/avatar', (req, res) => {
  const av = TaskDb.getProfileAvatar();
  if (!av) return sendError(res, 404, 'No profile photo set.');
  res.setHeader('Content-Type', av.mime);
  res.setHeader('Cache-Control', 'no-store'); // the chip must never show a stale photo
  res.send(av.data);
});

app.put('/api/profile', (req, res) => {
  const { display_name, avatar } = req.body || {};
  if (typeof display_name !== 'string' || !display_name.trim()) {
    return sendError(res, 400, 'Field "display_name" must be a non-empty string.');
  }
  if (display_name.trim().length > 80) {
    return sendError(res, 400, 'Field "display_name" must be 80 characters or fewer.');
  }
  // avatar is optional: omitted = keep the current photo, null = remove it,
  // string = replace it with a PNG/JPEG/WebP data URL.
  if (avatar !== undefined && avatar !== null) {
    const m = typeof avatar === 'string' && avatar.match(AVATAR_DATA_URL);
    if (!m) {
      return sendError(res, 400, 'Field "avatar" must be a PNG/JPEG/WebP data URL or null.');
    }
    const buf = Buffer.from(m[2], 'base64');
    if (buf.length === 0 || buf.length > AVATAR_MAX_BYTES) {
      return sendError(res, 400, 'Profile photo is too large (64 KB maximum).');
    }
    if (!avatarBytesMatch(m[1], buf)) {
      return sendError(res, 400, 'Profile photo does not match its declared image type.');
    }
    TaskDb.setProfileAvatar(`image/${m[1]}`, buf);
  } else if (avatar === null) {
    TaskDb.setProfileAvatar(null, null);
  }
  TaskDb.setProfileName(display_name);
  res.json(TaskDb.getProfile());
});

// "Export my data" — full JSON dump as a download (GDPR Art. 20 portability).
app.get('/api/export', (req, res) => {
  const dump = TaskDb.exportAll();
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Content-Disposition', 'attachment; filename="tasks-export.json"');
  res.send(JSON.stringify(dump, null, 2));
});

// "Delete my data" — permanent wipe, no recovery. The confirm field is
// defense-in-depth against stray scripts or crawlers hitting the endpoint;
// the UI additionally requires the user to type DELETE.
app.delete('/api/data', (req, res) => {
  const { confirm } = req.body || {};
  if (confirm !== 'DELETE') {
    return sendError(res, 400, 'Missing or invalid "confirm" field: send { "confirm": "DELETE" } to permanently delete all data.');
  }
  TaskDb.deleteAll();
  res.status(204).end();
});

// "Report a problem" — the form payload is forwarded to the operator's
// webhook (REPORT_WEBHOOK_URL). Nothing is stored or transmitted unless the
// user submits the form and the operator has configured a receiver.
const REPORT_MAX_FIELD = 4000; // generous cap; express.json already limits the body to 100kb
app.post('/api/report', async (req, res) => {
  const { what, steps, contact } = req.body || {};
  if (typeof what !== 'string' || !what.trim()) {
    return sendError(res, 400, 'Field "what" must be a non-empty string describing what happened.');
  }
  const payload = {
    what: what.trim().slice(0, REPORT_MAX_FIELD),
    steps: typeof steps === 'string' ? steps.trim().slice(0, REPORT_MAX_FIELD) : '',
    contact: typeof contact === 'string' ? contact.trim().slice(0, 320) : '',
    reported_at: new Date().toISOString(),
    user_agent: typeof req.headers['user-agent'] === 'string' ? req.headers['user-agent'].slice(0, 320) : '',
  };

  const webhook = process.env.REPORT_WEBHOOK_URL;
  if (!webhook) {
    // Not configured: tell the client so it can fall back to a mailto link.
    return sendError(res, 501, 'Report delivery is not configured on this server.');
  }

  try {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 10_000);
    let upstream;
    try {
      upstream = await fetch(webhook, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
        signal: ctrl.signal,
      });
    } finally {
      clearTimeout(timer);
    }
    if (!upstream.ok) {
      return sendError(res, 502, 'The report could not be delivered. Please try again or email support directly.');
    }
    res.status(202).json({ ok: true });
  } catch {
    sendError(res, 502, 'The report could not be delivered. Please try again or email support directly.');
  }
});

// Privacy policy — served from the canonical PRIVACY.md in the repo root so
// the in-app link always shows the current policy (GDPR/CCPA transparency).
app.get('/privacy', (req, res) => {
  try {
    const md = fs.readFileSync(path.join(__dirname, 'PRIVACY.md'), 'utf8');
    res.type('text/plain; charset=utf-8').send(md);
  } catch {
    sendError(res, 404, 'Privacy policy not found.');
  }
});

// --- fallback: send the SPA for any non-API route --------------------------
app.use((req, res, next) => {
  if (req.path.startsWith('/api/')) return sendError(res, 404, 'Not found.');
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

// --- error handler ---------------------------------------------------------
// eslint-disable-next-line no-unused-vars
app.use((err, req, res, next) => {
  if (err.type === 'entity.parse.failed') {
    return sendError(res, 400, 'Invalid JSON body.');
  }
  if (err.type === 'entity.too.large') {
    return sendError(res, 413, 'Request body too large (limit 100kb).');
  }
  console.error(err);
  sendError(res, 500, 'Internal server error.');
});

app.listen(PORT, () => {
  console.log(`Tasks running at http://localhost:${PORT}`);
});
