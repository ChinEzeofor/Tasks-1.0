// Integration tests for the /api/stats priority breakdown. Needs a running server on :3000.
// Run: node test-stats.js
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

// Setup/mutation calls must succeed. A 4xx/5xx here would cascade into confusing
// downstream failures (undefined task ids), so throw with the actual status instead;
// the throw runs the scratch-list teardown in the finally block before exiting.
async function mutate(method, path, body) {
  const r = await api(method, path, body);
  if (r.status < 200 || r.status >= 300) {
    throw new Error(`${method} ${path} -> HTTP ${r.status} ${JSON.stringify(r.json)}`);
  }
  return r.json;
}

const getStats = async () => (await api('GET', '/api/stats')).json;
const getBP = async () => (await getStats()).open.byPriority;

(async () => {
  const health = await api('GET', '/api/health');
  if (health.status !== 200) { console.log('server not up'); process.exit(1); }

  // --- shape: open.byPriority exists with the four buckets, all non-negative integers ---
  const stats = await getStats();
  const bp = stats.open && stats.open.byPriority;
  check(!!bp && typeof bp === 'object', 'stats.open.byPriority is an object');
  if (!bp) {
    console.log(`\n${pass} passed, ${fail} failed (no byPriority to test behaviour against)`);
    process.exit(1);
  }
  check(['P1', 'P2', 'P3', 'none'].every((k) => k in bp) && Object.keys(bp).length === 4,
    `byPriority has exactly P1/P2/P3/none (got ${Object.keys(bp).join(',')})`);
  check(['P1', 'P2', 'P3', 'none'].every((k) => Number.isInteger(bp[k]) && bp[k] >= 0),
    'byPriority values are non-negative integers');
  check(bp.P1 + bp.P2 + bp.P3 + bp.none === stats.open.total,
    `byPriority sums to open.total (${bp.P1 + bp.P2 + bp.P3 + bp.none} vs ${stats.open.total})`);

  // --- behaviour on a scratch list, measured as deltas so the user's data is irrelevant ---
  let list = null;
  try {
    const lists = (await api('GET', '/api/tasklists')).json;
    list = lists.find((l) => l.title === '__stats_test__');
    if (!list) list = await mutate('POST', '/api/tasklists', { title: '__stats_test__' });
    for (const t of (await api('GET', `/api/tasklists/${list.id}/tasks`)).json) {
      await api('DELETE', `/api/tasks/${t.id}`);
    }

    const base = await getBP();
    const p1 = await mutate('POST', `/api/tasklists/${list.id}/tasks`, { title: 's:p1', priority: 'P1' });
    const p2 = await mutate('POST', `/api/tasklists/${list.id}/tasks`, { title: 's:p2', priority: 'P2' });
    const p3 = await mutate('POST', `/api/tasklists/${list.id}/tasks`, { title: 's:p3', priority: 'P3' });
    const np = await mutate('POST', `/api/tasklists/${list.id}/tasks`, { title: 's:none' });
    let now = await getBP();
    check(now.P1 === base.P1 + 1 && now.P2 === base.P2 + 1 && now.P3 === base.P3 + 1 && now.none === base.none + 1,
      `open tasks land in the right bucket (P1 ${base.P1}->${now.P1}, P2 ${base.P2}->${now.P2}, P3 ${base.P3}->${now.P3}, none ${base.none}->${now.none})`);

    // subtasks are not counted
    await mutate('POST', `/api/tasklists/${list.id}/tasks`, { title: 's:sub', parentId: np.id, priority: 'P1' });
    now = await getBP();
    check(now.P1 === base.P1 + 1, `subtask excluded from byPriority (P1 still ${now.P1})`);

    // completed tasks drop out of their bucket
    await mutate('PATCH', `/api/tasks/${p1.id}`, { completed: true });
    now = await getBP();
    check(now.P1 === base.P1, `completed task leaves byPriority (P1 back to ${now.P1})`);

    // changing priority moves the task between buckets (scratch p3 is still open, so P3 gains one more)
    await mutate('PATCH', `/api/tasks/${np.id}`, { priority: 'P3' });
    now = await getBP();
    check(now.P3 === base.P3 + 2 && now.none === base.none, `priority change moves bucket (P3 ${now.P3}, none ${now.none})`);
  } finally {
    // tear down the scratch list so repeated runs (and failed runs) leave no trace
    if (list && list.id) await api('DELETE', '/api/tasklists/' + list.id);
  }

  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
