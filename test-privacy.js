// Phase 7 privacy & data-control API tests.
// Runs: npm run test:privacy
// Spawns a SCRATCH server (own port, own temp DB, own report webhook) — it
// never touches the real :3000 server or real data. Covers: profile name +
// photo validation, export dump, report forwarding (202/501/502/truncation),
// /privacy, and the DELETE /api/data wipe contract.
const { spawn } = require('child_process');
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');

const BASE = 'http://127.0.0.1:34711';
const BASE_NO_HOOK = 'http://127.0.0.1:34712';
const SERVER = path.join(__dirname, 'server.js');

let pass = 0, fail = 0;
const check = (cond, label) => {
  cond ? pass++ : fail++;
  console.log(`${cond ? 'PASS' : 'FAIL'} ${label}`);
};

async function api(base, method, p, body, headers) {
  const res = await fetch(base + p, {
    method,
    headers: headers || { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const ct = res.headers.get('content-type') || '';
  const json = ct.includes('json') ? await res.json().catch(() => null) : null;
  const text = ct.includes('json') ? null : await res.text().catch(() => null);
  return { status: res.status, json, text, headers: res.headers };
}

function startServer(port, dbPath, webhookUrl) {
  const env = { ...process.env, PORT: String(port), DB_PATH: dbPath };
  if (webhookUrl) env.REPORT_WEBHOOK_URL = webhookUrl;
  else delete env.REPORT_WEBHOOK_URL;
  const child = spawn(process.execPath, [SERVER], {
    cwd: __dirname,
    env,
    stdio: ['ignore', 'ignore', 'pipe'],
  });
  child.stderr.on('data', (d) => process.stderr.write(`[server ${port}] ${d}`));
  return child;
}

async function waitUp(base, timeoutMs = 15000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    try {
      const res = await fetch(base + '/api/health');
      if (res.ok) return true;
    } catch { /* not up yet */ }
    await new Promise((r) => setTimeout(r, 150));
  }
  return false;
}

// Fake operator webhook: records every payload, replies 200 — except when
// what === '__fail__', which mimics a broken receiver (500) so we can test
// the server's 502 path without restarting anything.
function startWebhook() {
  const received = [];
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', () => {
      let payload = null;
      try { payload = JSON.parse(raw); } catch { /* ignore */ }
      received.push(payload);
      const bad = payload && payload.what === '__fail__';
      res.writeHead(bad ? 500 : 200, { 'Content-Type': 'application/json' });
      res.end('{}');
    });
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      resolve({ server, received, url: `http://127.0.0.1:${server.address().port}/report` });
    });
  });
}

(async () => {
  const dbPath = path.join(os.tmpdir(), `tasks-privacy-${process.pid}-${Date.now()}.db`);
  const dbPath2 = dbPath + '2.db';
  let hook = null;
  let s1 = null, s2 = null;

  try {
    hook = await startWebhook();
    s1 = startServer(34711, dbPath, hook.url);
    s2 = startServer(34712, dbPath2, null); // no webhook configured
    if (!(await waitUp(BASE)) || !(await waitUp(BASE_NO_HOOK))) {
      console.log('scratch server(s) failed to start');
      process.exit(1);
    }

    // --- 1. profile ------------------------------------------------------
    let r = await api(BASE, 'GET', '/api/profile');
    check(r.status === 200 && r.json && r.json.display_name === '',
      `GET /api/profile defaults to empty name (got ${r.status} ${JSON.stringify(r.json)})`);

    r = await api(BASE, 'PUT', '/api/profile', { display_name: 'Test User' });
    check(r.status === 200 && r.json.display_name === 'Test User',
      'PUT /api/profile sets a name');

    r = await api(BASE, 'GET', '/api/profile');
    check(r.json.display_name === 'Test User', 'GET /api/profile reflects the saved name');

    for (const [label, body] of [
      ['empty string', { display_name: '' }],
      ['whitespace only', { display_name: '    ' }],
      ['non-string', { display_name: 42 }],
      ['missing field', {}],
      ['81 characters', { display_name: 'x'.repeat(81) }],
    ]) {
      r = await api(BASE, 'PUT', '/api/profile', body);
      check(r.status === 400, `PUT /api/profile rejects ${label} (got ${r.status})`);
    }

    r = await api(BASE, 'PUT', '/api/profile', { display_name: 'x'.repeat(80) });
    check(r.status === 200 && r.json.display_name.length === 80, 'PUT /api/profile accepts exactly 80 chars');

    r = await api(BASE, 'PUT', '/api/profile', { display_name: '  Ada Lovelace  ' });
    check(r.status === 200 && r.json.display_name === 'Ada Lovelace', 'PUT /api/profile trims whitespace');

    // --- 1b. profile photo -------------------------------------------------
    // A real, tiny 1x1 PNG. The server stores and serves raw bytes; it never
    // decodes or re-encodes the image, so a byte-for-byte round trip must hold.
    const PNG_B64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
    const PNG_URL = `data:image/png;base64,${PNG_B64}`;

    r = await api(BASE, 'GET', '/api/profile/avatar');
    check(r.status === 404, `GET /api/profile/avatar -> 404 when unset (got ${r.status})`);

    r = await api(BASE, 'PUT', '/api/profile', { display_name: 'Ada Lovelace', avatar: PNG_URL });
    check(r.status === 200 && r.json.has_avatar === true,
      `PUT /api/profile stores an avatar data URL (got ${r.status})`);

    r = await api(BASE, 'GET', '/api/profile');
    check(r.json && Object.keys(r.json).sort().join() === 'display_name,has_avatar',
      'GET /api/profile exposes only display_name + has_avatar, never the bytes');

    let avRes = await fetch(BASE + '/api/profile/avatar');
    const avBuf = Buffer.from(await avRes.arrayBuffer());
    check(avRes.status === 200 && (avRes.headers.get('content-type') || '') === 'image/png'
      && (avRes.headers.get('cache-control') || '') === 'no-store',
      `GET /api/profile/avatar serves image/png with no-store (got ${avRes.status}, ${avRes.headers.get('content-type')})`);
    check(avBuf.equals(Buffer.from(PNG_B64, 'base64')), 'served avatar bytes match what was uploaded');

    // avatar omitted = unchanged — a name-only save must not wipe the photo
    r = await api(BASE, 'PUT', '/api/profile', { display_name: 'Ada L.' });
    check(r.status === 200 && r.json.has_avatar === true && r.json.display_name === 'Ada L.',
      'PUT without avatar keeps the stored photo');

    for (const [label, bad] of [
      ['gif data URL', 'data:image/gif;base64,R0lGOD'],
      ['html data URL', 'data:text/html;base64,PHNjcmlwdD4='],
      // Declared mime is valid but the bytes are not a PNG — the magic-byte
      // check must reject it, not just the regex.
      ['png data URL with non-png bytes',
        'data:image/png;base64,' + Buffer.from('<html>not a png</html>').toString('base64')],
      // High-bit-mangled RIFF/WEBP: only a byte-exact comparison rejects
      // this — toString('ascii') masks the high bit and would decode it.
      ['webp data URL with high-bit-mangled RIFF/WEBP bytes',
        'data:image/webp;base64,' + Buffer.from(
          [0xd2, 0xc9, 0x46, 0x46, 0x00, 0x00, 0x00, 0x00, 0xd7, 0xc5, 0xc2, 0xd0]
        ).toString('base64')],
      ['non-data string', 'https://example.com/x.png'],
      ['number', 42],
    ]) {
      r = await api(BASE, 'PUT', '/api/profile', { display_name: 'Ada L.', avatar: bad });
      check(r.status === 400, `PUT /api/profile rejects ${label} avatar (got ${r.status})`);
    }
    r = await api(BASE, 'GET', '/api/profile');
    check(r.json.has_avatar === true, 'rejected avatar uploads leave the stored photo untouched');

    // Over the 64 KB cap: 70,000 bytes encode to ~91 KB of base64 — still
    // inside express's 100 KB body limit, so it reaches the server's own
    // size check rather than dying as a 413 at the parser.
    const bigAv = 'data:image/png;base64,' + Buffer.alloc(70000, 7).toString('base64');
    r = await api(BASE, 'PUT', '/api/profile', { display_name: 'Ada L.', avatar: bigAv });
    check(r.status === 400, `PUT /api/profile rejects an avatar over 64 KB (got ${r.status})`);

    // A body past express's 100 KB parser limit must die at the parser with
    // 413 — pins that the global limit was not raised to fit avatars.
    const hugeAv = 'data:image/png;base64,' + Buffer.alloc(80000, 7).toString('base64');
    r = await api(BASE, 'PUT', '/api/profile', { display_name: 'Ada L.', avatar: hugeAv });
    check(r.status === 413, `PUT with a body over the 100 KB parser limit -> 413 (got ${r.status})`);

    // Restore the name the export check below expects; the photo must survive.
    r = await api(BASE, 'PUT', '/api/profile', { display_name: 'Ada Lovelace' });
    check(r.status === 200 && r.json.has_avatar === true, 'photo survives a name-only rename');

    // --- 2. export -------------------------------------------------------
    r = await api(BASE, 'GET', '/api/export');
    const disp = r.headers.get('content-disposition') || '';
    check(r.status === 200 && disp.includes('tasks-export.json') && disp.includes('attachment'),
      `GET /api/export is a JSON download (got ${r.status}, ${disp})`);
    const dump = r.json;
    check(dump && dump.app === 'tasks' && typeof dump.exported_at === 'string',
      'export has app name + exported_at');
    check(dump && dump.profile && dump.profile.display_name === 'Ada Lovelace',
      'export includes the profile display name');
    check(dump && dump.profile && dump.profile.avatar_mime === 'image/png'
      && dump.profile.avatar_base64 === PNG_B64,
      'export includes the profile photo as base64');
    check(dump && Array.isArray(dump.task_lists) && dump.task_lists.some((l) => l.title === 'My Task List'),
      'export includes the seeded list (scratch DB seeded at startup)');
    check(dump && Array.isArray(dump.tasks) && Array.isArray(dump.labels) && Array.isArray(dump.task_labels),
      'export includes tasks/labels/task_labels arrays');

    // --- 2b. photo removal --------------------------------------------------
    r = await api(BASE, 'PUT', '/api/profile', { display_name: 'Ada Lovelace', avatar: null });
    check(r.status === 200 && r.json.has_avatar === false, 'avatar: null removes the stored photo');
    r = await api(BASE, 'GET', '/api/profile/avatar');
    check(r.status === 404, 'removed photo is gone (GET /api/profile/avatar -> 404)');

    // --- 3. report: webhook configured ------------------------------------
    r = await api(BASE, 'POST', '/api/report', { what: 'Calendar shows wrong month', steps: '1. open calendar', contact: 'user@example.com' });
    check(r.status === 202 && r.json && r.json.ok === true,
      `POST /api/report -> 202 when webhook configured (got ${r.status})`);
    const got = hook.received[hook.received.length - 1];
    check(got && got.what === 'Calendar shows wrong month' && got.steps === '1. open calendar'
      && got.contact === 'user@example.com',
      'webhook received exactly what/steps/contact the user typed');
    check(got && typeof got.reported_at === 'string' && !Number.isNaN(Date.parse(got.reported_at)),
      'webhook payload carries a valid reported_at timestamp');
    check(got && typeof got.user_agent === 'string',
      'webhook payload carries the user-agent string');

    r = await api(BASE, 'POST', '/api/report', {});
    check(r.status === 400, `POST /api/report rejects missing "what" (got ${r.status})`);
    r = await api(BASE, 'POST', '/api/report', { what: '   ' });
    check(r.status === 400, 'POST /api/report rejects whitespace-only "what"');

    r = await api(BASE, 'POST', '/api/report', { what: 'x'.repeat(5000), steps: 'y'.repeat(5000), contact: 'z'.repeat(400) });
    check(r.status === 202, 'POST /api/report accepts oversized fields (capped, not rejected)');
    const capped = hook.received[hook.received.length - 1];
    check(capped && capped.what.length === 4000 && capped.steps.length === 4000 && capped.contact.length === 320,
      `webhook payload fields capped at 4000/4000/320 (got ${capped ? [capped.what.length, capped.steps.length, capped.contact.length] : 'none'})`);

    r = await api(BASE, 'POST', '/api/report', { what: '__fail__' });
    check(r.status === 502, `POST /api/report -> 502 when the webhook itself fails (got ${r.status})`);

    // --- 4. report: webhook NOT configured (second server) -----------------
    r = await api(BASE_NO_HOOK, 'POST', '/api/report', { what: 'anything' });
    check(r.status === 501 && r.json && r.json.error.message === 'Report delivery is not configured on this server.',
      `POST /api/report -> 501 with clear message when unconfigured (got ${r.status})`);

    // --- 5. privacy policy -------------------------------------------------
    r = await api(BASE, 'GET', '/privacy');
    check(r.status === 200 && (r.headers.get('content-type') || '').includes('text/plain')
      && r.text && r.text.includes('Privacy Policy'),
      'GET /privacy serves the policy as text/plain');

    // --- 6. wipe ------------------------------------------------------------
    // Re-set the photo first, so the checks below prove the wipe erases a
    // STORED photo — not merely one that was already removed.
    r = await api(BASE, 'PUT', '/api/profile', { display_name: 'Ada Lovelace', avatar: PNG_URL });
    check(r.status === 200 && r.json.has_avatar === true, 'photo re-set before the wipe');

    r = await api(BASE, 'DELETE', '/api/data');
    check(r.status === 400 && r.json && r.json.error.message.includes('confirm'),
      `DELETE /api/data without confirm -> 400 (got ${r.status})`);
    r = await api(BASE, 'DELETE', '/api/data', { confirm: 'yes' });
    check(r.status === 400, 'DELETE /api/data with wrong confirm value -> 400');

    r = await api(BASE, 'DELETE', '/api/data', { confirm: 'DELETE' });
    check(r.status === 204, `DELETE /api/data with confirm DELETE -> 204 (got ${r.status})`);

    r = await api(BASE, 'GET', '/api/tasklists');
    check(Array.isArray(r.json) && r.json.length === 0,
      'after wipe: no task lists (and no re-seed)');
    r = await api(BASE, 'GET', '/api/profile');
    check(r.json && r.json.display_name === '' && r.json.has_avatar === false,
      'after wipe: profile name and photo are gone');
    r = await api(BASE, 'GET', '/api/export');
    check(r.json && r.json.task_lists.length === 0 && r.json.tasks.length === 0
      && r.json.labels.length === 0 && r.json.profile.display_name === ''
      && r.json.profile.avatar_base64 === null,
      'after wipe: export is completely empty');
  } catch (err) {
    fail++;
    console.log('FAIL unexpected error:', err.message);
  } finally {
    if (s1) s1.kill();
    if (s2) s2.kill();
    if (hook) hook.server.close();
    for (const f of [dbPath, dbPath2, dbPath + '-wal', dbPath + '-shm', dbPath2 + '-wal', dbPath2 + '-shm']) {
      try { fs.rmSync(f, { force: true }); } catch { /* best effort */ }
    }
  }

  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})();
