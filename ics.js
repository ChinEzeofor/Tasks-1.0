/**
 * ics.js — RFC 5545 iCalendar output for the Google Tasks clone.
 *
 * Two producers:
 *   - GET /calendar.ics        subscribable feed of all open tasks with dates
 *   - GET /api/tasks/:id.ics   single-task export ("Add to calendar")
 *
 * Mapping rules (approved design):
 *   - All-day VEVENTs (DTSTART;VALUE=DATE), no times, no timezone.
 *   - Stable UIDs: task-<id>@gtclone (feed and export agree, so calendar
 *     clients de-duplicate instead of creating copies).
 *   - Recurrence grammar FREQ[:INTERVAL][@SPEC] maps 1:1 to RRULE:
 *       daily[:n]        -> RRULE:FREQ=DAILY[;INTERVAL=n]
 *       weekly[@MO,WE]   -> RRULE:FREQ=WEEKLY[;INTERVAL=n][;BYDAY=MO,WE]
 *       monthly[@15]     -> RRULE:FREQ=MONTHLY[;INTERVAL=n][;BYMONTHDAY=15]
 *       yearly[:2]       -> RRULE:FREQ=YEARLY[;INTERVAL=2]
 *     No COUNT / UNTIL — tasks repeat forever, like the app itself.
 *   - DTSTART uses anchor_due when present so the RRULE stays anchored to
 *     the original date across completions; otherwise due, then deadline.
 *     A task with no date at all (export only) falls back to today.
 *   - Priority P1/P2/P3 -> RFC 5545 PRIORITY 1/5/9. Labels -> CATEGORIES.
 */

const { parseRecurRule } = require('./db');

/** 'YYYY-MM-DD' -> 'YYYYMMDD'; null when the value is not a plain date. */
function icsDate(dateStr) {
  if (typeof dateStr !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) return null;
  return dateStr.replace(/-/g, '');
}

/** Escape a TEXT value per RFC 5545 §3.3.11. */
function icsEscape(text) {
  return String(text ?? '')
    .replace(/\\/g, '\\\\')
    .replace(/;/g, '\\;')
    .replace(/,/g, '\\,')
    .replace(/\r\n|\r|\n/g, '\\n');
}

/** Current UTC timestamp as 'YYYYMMDDTHHMMSSZ' (for DTSTAMP). */
function icsStamp() {
  return new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
}

/** Today as 'YYYY-MM-DD' (local). */
function todayStr() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/** Map a normalized recurrence rule to an RRULE line; null when not recurring.
 *  Input is expected to be already normalized by parseRecurRule(). */
function recurToRrule(rule) {
  const parsed = parseRecurRule(rule);
  if (!parsed) return null;
  const at = parsed.split('@');
  const [base, spec] = at;
  const [freq, intStr] = base.split(':');
  const interval = intStr ? Number(intStr) : 1;
  const parts = [`FREQ=${freq.toUpperCase()}`];
  if (interval > 1) parts.push(`INTERVAL=${interval}`);
  if (freq === 'weekly' && spec) parts.push(`BYDAY=${spec}`);
  if (freq === 'monthly' && spec) parts.push(`BYMONTHDAY=${spec}`);
  return `RRULE:${parts.join(';')}`;
}

/** Fold one property line to <=75 octets per RFC 5545 §3.1 (CRLF + space
 *  continuations). Multi-byte safe. */
function foldLine(line) {
  const out = [];
  let cur = '';
  let bytes = 0;
  for (const ch of line) {
    const b = Buffer.byteLength(ch, 'utf8');
    if (bytes + b > 75) {
      out.push(cur);
      cur = ' ' + ch; // continuation line starts with one space
      bytes = 1 + b;
    } else {
      cur += ch;
      bytes += b;
    }
  }
  out.push(cur);
  return out.join('\r\n');
}

const PRIORITY_MAP = { P1: 1, P2: 5, P3: 9 };

/** Build the VEVENT lines for one task (without BEGIN/END wrapper). */
function taskToVevent(task) {
  const start = icsDate(task.anchorDue) || icsDate(task.due) || icsDate(task.deadline) || icsDate(todayStr());
  const lines = [
    'BEGIN:VEVENT',
    `UID:task-${task.id}@gtclone`,
    `DTSTAMP:${icsStamp()}`,
    `DTSTART;VALUE=DATE:${start}`,
  ];

  const rrule = task.recurring ? recurToRrule(task.recurring) : null;
  if (rrule) lines.push(rrule);

  lines.push(`SUMMARY:${icsEscape(task.title)}`);

  const notes = [task.notes, task.description].filter((s) => s && String(s).trim()).join('\n\n');
  if (notes) lines.push(`DESCRIPTION:${icsEscape(notes)}`);

  if (task.priority && PRIORITY_MAP[task.priority]) {
    lines.push(`PRIORITY:${PRIORITY_MAP[task.priority]}`);
  }

  const labels = Array.isArray(task.labels) ? task.labels.map((l) => icsEscape(l.name)) : [];
  if (labels.length) lines.push(`CATEGORIES:${labels.join(',')}`);

  lines.push('END:VEVENT');
  return lines;
}

/** Build a complete VCALENDAR document (CRLF-terminated, folded lines).
 *  `calName` sets X-WR-CALNAME so subscribed calendars get a friendly name. */
function buildCalendarIcs(tasks, calName) {
  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Google Tasks Clone//EN',
    'CALSCALE:GREGORIAN',
    'METHOD:PUBLISH',
    `X-WR-CALNAME:${icsEscape(calName || 'Tasks')}`,
  ];
  for (const task of tasks) lines.push(...taskToVevent(task));
  lines.push('END:VCALENDAR');
  return lines.map(foldLine).join('\r\n') + '\r\n';
}

module.exports = { buildCalendarIcs, taskToVevent, recurToRrule, icsDate, icsEscape, foldLine };
