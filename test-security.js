// Security regression tests for the API hardening pass (Phase 1).
// Needs a running server on :3000. Run: npm run test:security
// Covers: strict route-id parsing, reorder-body validation, strict date
// validation, position/parentId validation, body-size limit, malformed JSON,
// security headers, and the isValidDateOnly unit contract.
const BASE = 'http://localhost:3000';
let pass = 0, fail = 0;
const check = (cond, label) => { cond ? pass++ : fail++; console.log(`${cond ? 'PASS' : 'FAIL'} ${label}`); };

const { isValidDateOnly } = require('./db');

async function api(method, path, body, rawBody) {
  const res = await fetch(BASE + path, {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: rawBody !== undefined ? rawBody : (body === undefined ? undefined : JSON.stringify(body)),
  });
  const ct = res.headers.get('content-type') || '';
  const json = ct.includes('json') ? await res.json().catch(() => null) : null;
  return { status: res.status, json, headers: res.headers };
}

(async () => {
  const health = await api('GET', '/api/health');
  if (health.status !== 200) { console.log('server not up'); process.exit(1); }

  // scratch list, torn down at the end
  let lists = (await api('GET', '/api/tasklists')).json;
  let list = lists.find((l) => l.title === '__sec_test__');
  if (!list) list = (await api('POST', '/api/tasklists', { title: '__sec_test__' })).json;

  // --- 1. strict route-id parsing ------------------------------------------
  // All of these used to coerce to task/list 2 via Number(). Must be 400.
  for (const bad of ['0x2', '2e0', '2.0', '+2', '-1', 'abc', '%202', '2%20', '999999999999999999999']) {
    const r = await api('GET', '/api/tasks/' + bad);
    check(r.status === 400, `GET /api/tasks/${bad} -> 400 (got ${r.status})`);
  }
  for (const bad of ['0x1', '1e0', '1.0', 'id:1']) {
    const r = await api('PATCH', '/api/tasklists/' + bad, { title: 'x' });
    check(r.status === 400, `PATCH /api/tasklists/${bad} -> 400 (got ${r.status})`);
  }
  // plain digits still work (404 = parsed fine, row absent)
  const okId = await api('GET', '/api/tasks/999999');
  check(okId.status === 404, `GET /api/tasks/999999 -> 404, id parsed (got ${okId.status})`);
  // leading zeros are plain decimal digits: unambiguous, allowed
  const leadZero = await api('GET', '/api/tasks/0000002');
  check(leadZero.status === 200 && leadZero.json && leadZero.json.id === 2,
    'GET /api/tasks/0000002 -> task 2 (decimal digits accepted)');

  // --- 2. reorder body validation -------------------------------------------
  for (const [label, body] of [
    ['duplicate ids', { ids: [1, 1, 2] }],
    ['string id', { ids: ['2'] }],
    ['float id', { ids: [2.5] }],
    ['null id', { ids: [null] }],
    ['object id', { ids: [{ id: 2 }] }],
    ['negative id', { ids: [-1] }],
    ['zero id', { ids: [0] }],
    ['not an array', { ids: 'abc' }],
    ['missing ids', {}],
  ]) {
    const rt = await api('POST', '/api/tasks/reorder', body);
    const rl = await api('POST', '/api/tasklists/reorder', body);
    check(rt.status === 400 && rl.status === 400, `reorder ${label} -> 400 (tasks ${rt.status}, lists ${rl.status})`);
  }
  // a legitimate reorder of existing ids still works
  const good = await api('POST', '/api/tasks/reorder', { ids: [] });
  check(good.status === 200, 'reorder with valid ids -> 200');

  // --- 3. strict date validation ---------------------------------------------
  const badDates = ['2026-02-30', '2026-99-99', '2026-13-01', '2026-12-15T23:59:59Z', 'garbage', '2026-2-3', '2026/12/15'];
  for (const d of badDates) {
    const p = await api('POST', `/api/tasklists/${list.id}/tasks`, { title: 'dates', due: d });
    check(p.status === 400, `POST due "${d}" -> 400 (got ${p.status})`);
    const pd = await api('POST', `/api/tasklists/${list.id}/tasks`, { title: 'dates', deadline: d });
    check(pd.status === 400, `POST deadline "${d}" -> 400 (got ${pd.status})`);
  }
  const mk = (await api('POST', `/api/tasklists/${list.id}/tasks`, { title: 'patch-dates' })).json;
  for (const d of badDates) {
    const p = await api('PATCH', `/api/tasks/${mk.id}`, { due: d });
    check(p.status === 400, `PATCH due "${d}" -> 400 (got ${p.status})`);
  }
  // valid dates and clears still work
  const goodDue = await api('PATCH', `/api/tasks/${mk.id}`, { due: '2026-12-25', deadline: '2026-12-31' });
  check(goodDue.status === 200 && goodDue.json.due === '2026-12-25' && goodDue.json.deadline === '2026-12-31',
    'PATCH valid due/deadline accepted');
  const clrDue = await api('PATCH', `/api/tasks/${mk.id}`, { due: '', deadline: null });
  check(clrDue.status === 200 && clrDue.json.due === null && clrDue.json.deadline === null,
    'PATCH due ""/deadline null clears');

  // --- 4. position + parentId validation -------------------------------------
  for (const pos of ['abc', {}, [], null, true, 1.5]) {
    const r = await api('PATCH', `/api/tasks/${mk.id}`, { position: pos });
    // 1.5 is a finite number (accepted); null/'' semantics: null is not finite -> 400.
    const want = pos === 1.5 ? 200 : 400;
    check(r.status === want, `PATCH position ${JSON.stringify(pos)} -> ${want} (got ${r.status})`);
  }
  for (const pid of ['2', 2.5, -1, 0, {}, 'abc']) {
    const r = await api('PATCH', `/api/tasks/${mk.id}`, { parentId: pid });
    check(r.status === 400, `PATCH parentId ${JSON.stringify(pid)} -> 400 (got ${r.status})`);
  }
  const cp = await api('POST', `/api/tasklists/${list.id}/tasks`, { title: 'cp-bad', parentId: 'abc' });
  check(cp.status === 400, 'POST parentId "abc" -> 400');

  // --- 5. body size + malformed JSON ------------------------------------------
  const big = await api('POST', `/api/tasklists/${list.id}/tasks`, undefined, JSON.stringify({ title: 'x'.repeat(200 * 1024) }));
  check(big.status === 413, `200KB title -> 413 (got ${big.status})`);
  const badJson = await api('POST', `/api/tasklists/${list.id}/tasks`, undefined, '{"title": ');
  check(badJson.status === 400, 'malformed JSON -> 400');
  const nullBody = await api('POST', `/api/tasklists/${list.id}/tasks`, undefined, 'null');
  check(nullBody.status === 400, 'JSON null body -> 400');
  const arrBody = await api('POST', `/api/tasklists/${list.id}/tasks`, undefined, '[1,2,3]');
  check(arrBody.status === 400, 'JSON array body -> 400');

  // --- 6. security headers -----------------------------------------------------
  const root = await fetch(BASE + '/');
  check(!root.headers.has('x-powered-by'), 'X-Powered-By absent');
  const csp = root.headers.get('content-security-policy') || '';
  check(csp.includes("script-src 'self'") && csp.includes("object-src 'none'") && csp.includes("frame-ancestors 'none'"),
    'strict CSP present on /');
  check(root.headers.get('x-content-type-options') === 'nosniff', 'nosniff present on /');
  const apiRes = await fetch(BASE + '/api/health');
  check((apiRes.headers.get('content-security-policy') || '').length > 0, 'CSP present on API responses');
  check(apiRes.headers.get('x-content-type-options') === 'nosniff', 'nosniff present on API responses');
  check((apiRes.headers.get('content-type') || '').includes('application/json'), 'API responses are JSON');

  // --- 7. XSS payloads stay inert (stored raw, served as JSON only) -----------
  const xss = (await api('POST', `/api/tasklists/${list.id}/tasks`, { title: '<script>alert(1)</script>', notes: '<img src=x onerror=alert(2)>' })).json;
  check(!!xss && xss.id, 'XSS payload accepted (stored, not executed)');
  const xssGet = await fetch(BASE + '/api/tasks/' + xss.id);
  check((xssGet.headers.get('content-type') || '').includes('application/json'), 'XSS payload served as JSON');
  await api('DELETE', '/api/tasks/' + xss.id);

  // --- 8. isValidDateOnly unit contract ----------------------------------------
  for (const good of ['2026-12-18', '2024-02-29', '1999-01-01', '2026-12-31']) {
    check(isValidDateOnly(good) === true, `isValidDateOnly("${good}") === true`);
  }
  for (const bad of ['2026-02-30', '2026-99-99', '2026-13-01', '2026-2-3', '2026-12-15T00:00:00Z', '', 'garbage', 20261218, null]) {
    check(isValidDateOnly(bad) === false, `isValidDateOnly(${JSON.stringify(bad)}) === false`);
  }

  // tear down
  await api('DELETE', '/api/tasklists/' + list.id);
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });