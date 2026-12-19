// Integration tests for the recurrence API. Needs a running server on :3000.
// Run: npm run test:api
const BASE = 'http://localhost:3000';
let pass = 0, fail = 0;
const check = (cond, label) => { cond ? pass++ : fail++; console.log(`${cond ? 'PASS' : 'FAIL'} ${label}`); };

async function api(method, path, body) {
  const res = await fetch(BASE + path, {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const json = await res.json().catch(() => null);
  return { status: res.status, json };
}

(async () => {
  const health = await api('GET', '/api/health');
  if (health.status !== 200) { console.log('server not up'); process.exit(1); }

  // get or create a scratch list
  let lists = (await api('GET', '/api/tasklists')).json;
  let list = lists.find((l) => l.title === '__recur_test__');
  if (!list) list = (await api('POST', '/api/tasklists', { title: '__recur_test__' })).json;

  // start from a clean slate (a previous hung run may have left tasks)
  for (const t of (await api('GET', `/api/tasklists/${list.id}/tasks`)).json) {
    await api('DELETE', `/api/tasks/${t.id}`);
  }

  const cleanup = async (t) => { await api('DELETE', `/api/tasks/${t.id}`); };

  // --- validation: good rules save (and normalize) ---
  for (const [input, expected] of [
    ['daily', 'daily'],
    ['daily:3', 'daily:3'],
    ['weekly@MO,WE,FR', 'weekly@MO,WE,FR'],
    ['weekly:2@mo', 'weekly:2@MO'],
    ['monthly@15', 'monthly@15'],
    ['monthly:2@15', 'monthly:2@15'],
    ['yearly:2', 'yearly:2'],
  ]) {
    const r = await api('POST', `/api/tasklists/${list.id}/tasks`, { title: 'r:' + input, recurring: input });
    check((r.status === 200 || r.status === 201) && r.json.recurring === expected, `POST recurring "${input}" -> ${expected} (got ${r.status} ${r.json && r.json.recurring})`);
    await cleanup(r.json);
  }

  // --- validation: bad rules -> 400 ---
  for (const bad of ['hourly', 'daily:0', 'daily:-2', 'daily@MO', 'weekly:XX', 'weekly@MO,XU', 'monthly@0', 'monthly@32', 'yearly@15', 42, 'daily:1.5']) {
    const r = await api('POST', `/api/tasklists/${list.id}/tasks`, { title: 'bad', recurring: bad });
    check(r.status === 400, `POST recurring ${JSON.stringify(bad)} -> 400 (got ${r.status})`);
  }

  // clearing still works
  const mk = (await api('POST', `/api/tasklists/${list.id}/tasks`, { title: 'clear-me', recurring: 'daily' })).json;
  const clr = await api('PATCH', `/api/tasks/${mk.id}`, { recurring: null });
  check(clr.status === 200 && clr.json.recurring === null, 'PATCH recurring null clears');
  await cleanup(mk);

  // --- completion spawn: each rule variant advances the due date ---
  async function spawnTest(title, due, rule, expectedNextDue, expectSubtask) {
    const parent = (await api('POST', `/api/tasklists/${list.id}/tasks`,
      { title, due, recurring: rule })).json;
    if (expectSubtask) {
      await api('POST', `/api/tasklists/${list.id}/tasks`, { title: title + '-sub', parentId: parent.id, due });
    }
    const done = await api('PATCH', `/api/tasks/${parent.id}`, { completed: true });
    check(done.status === 200, `complete "${title}"`);
    const tasks = (await api('GET', `/api/tasklists/${list.id}/tasks`)).json;
    const next = tasks.find((t) => t.title === title && t.status !== 'completed' && t.id !== parent.id);
    if (expectSubtask) {
      const nextSub = tasks.find((t) => t.title === title + '-sub' && t.id !== parent.id && t.status !== 'completed' && t.parentId === (next && next.id));
      check(!!next && next.due === expectedNextDue, `spawn "${title}" due ${expectedNextDue} (got ${next && next.due})`);
      check(!!nextSub, `spawned "${title}" carries subtask`);
    } else {
      check(!!next && next.due === expectedNextDue, `spawn "${title}" due ${expectedNextDue} (got ${next && next.due})`);
    }
    // cleanup everything from this test
    for (const t of tasks) if (t.title === title || t.title === title + '-sub') await api('DELETE', `/api/tasks/${t.id}`);
  }

  await spawnTest('t-daily3', '2026-12-10', 'daily:3', '2026-12-13');
  await spawnTest('t-weekly2', '2026-12-10', 'weekly:2', '2026-12-24');
  // Thu Dec 10 2026 + weekly@FR,MO -> next Fri Dec 11
  await spawnTest('t-wk-spec', '2026-12-10', 'weekly@FR,MO', '2026-12-11');
  // Fri Dec 11 + weekly@MO,FR -> Mon Dec 14 (next Mon is closer than Fri)
  await spawnTest('t-wk-spec2', '2026-12-11', 'weekly@MO,FR', '2026-12-14');
  await spawnTest('t-month15', '2026-12-15', 'monthly@15', '2027-01-15');
  await spawnTest('t-month31', '2026-01-31', 'monthly@31', '2026-02-28'); // clamp, no month-end case
  await spawnTest('t-month-plain', '2026-01-31', 'monthly', '2026-02-28'); // legacy clamp preserved
  await spawnTest('t-yearly-leap', '2024-02-29', 'yearly', '2025-02-28'); // leap clamp
  await spawnTest('t-yearly2', '2026-06-01', 'yearly:2', '2028-06-01');
  await spawnTest('t-weekly-plain', '2026-12-10', 'weekly', '2026-12-17');
  // legacy plain rules unchanged
  await spawnTest('t-daily-plain', '2026-12-10', 'daily', '2026-12-11');
  // subtasks ride along (weekly with weekdays)
  await spawnTest('t-wk-sub', '2026-12-10', 'weekly@WE,SA', '2026-12-12', true);

  // --- calendar events carry the list accent color ---
  await api('PATCH', `/api/tasklists/${list.id}`, { color: 'blue' });
  const calTask = (await api('POST', `/api/tasklists/${list.id}/tasks`, { title: 'cal-color', due: '2027-03-10' })).json;
  const calRecur = (await api('POST', `/api/tasklists/${list.id}/tasks`, { title: 'cal-color-recur', due: '2027-03-10', recurring: 'daily' })).json;
  const cal = await api('GET', '/api/calendar?year=2027&month=3');
  const dueEv = cal.json.events.find((e) => e.taskId === calTask.id && e.kind === 'due');
  const ghostEv = cal.json.events.find((e) => e.taskId === calRecur.id && e.kind === 'ghost');
  check(!!dueEv && dueEv.listColor === 'blue', `calendar due event carries listColor blue (got ${dueEv && dueEv.listColor})`);
  check(!!ghostEv && ghostEv.listColor === 'blue', `calendar ghost event carries listColor blue (got ${ghostEv && ghostEv.listColor})`);
  await api('PATCH', `/api/tasklists/${list.id}`, { color: null });
  const calPlain = (await api('POST', `/api/tasklists/${list.id}/tasks`, { title: 'cal-color-plain', due: '2027-03-12' })).json;
  const cal2 = await api('GET', '/api/calendar?year=2027&month=3');
  const plainEv = cal2.json.events.find((e) => e.taskId === calPlain.id && e.kind === 'due');
  check(!!plainEv && plainEv.listColor === null, `calendar event listColor null when list has no color (got ${plainEv && plainEv.listColor})`);

  // tear down the scratch list so repeated runs leave no trace
  await api('DELETE', '/api/tasklists/' + list.id);

  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });