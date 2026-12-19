// Phase 6 API smoke test: list colors + label PATCH/DELETE
const BASE = 'http://localhost:3000';
let pass = 0, fail = 0;
const ok = (name, cond, extra) => {
  if (cond) { pass++; console.log('PASS', name); }
  else { fail++; console.log('FAIL', name, extra ?? ''); }
};

async function req(method, path, body) {
  const res = await fetch(BASE + path, {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  });
  let json = null;
  try { json = await res.json(); } catch { /* non-JSON */ }
  return { status: res.status, json };
}

(async () => {
  // Cleanup registry: everything created is torn down in `finally`, so a
  // mid-test failure never leaves smoke data behind in the database.
  const cleanup = [];
  const trackDelete = (path) => cleanup.push(async () => {
    try { await req('DELETE', path); } catch { /* best effort */ }
  });

  try {
    // static page serves
    const home = await fetch(BASE + '/');
    ok('GET / is 200', home.status === 200);

    // --- list color ---
    const created = await req('POST', '/api/tasklists', { title: 'P6 Smoke List', color: 'teal' });
    ok('POST tasklists with color -> 201', created.status === 201, JSON.stringify(created.json));
    const listId = created.json?.list?.id ?? created.json?.id;
    if (listId != null) trackDelete(`/api/tasklists/${listId}`);
    ok('created list has color teal', (created.json?.list?.color ?? created.json?.color) === 'teal', JSON.stringify(created.json));

    const patched = await req('PATCH', `/api/tasklists/${listId}`, { color: 'blue' });
    const pList = patched.json?.list ?? patched.json;
    ok('PATCH list color -> blue', patched.status === 200 && pList?.color === 'blue', JSON.stringify(patched.json));

    const cleared = await req('PATCH', `/api/tasklists/${listId}`, { color: null });
    const cList = cleared.json?.list ?? cleared.json;
    ok('PATCH list color null clears', cleared.status === 200 && cList?.color === null, JSON.stringify(cleared.json));

    const bad = await req('PATCH', `/api/tasklists/${listId}`, { color: 'chartreuse' });
    ok('PATCH invalid color ignored (400 or unchanged)', bad.status === 400 || (bad.json?.list?.color ?? bad.json?.color) === null, JSON.stringify(bad.json));

    // --- labels ---
    const label = await req('POST', '/api/labels', { name: 'p6-smoke-' + Date.now(), color: 'purple' });
    ok('POST label -> 201', label.status === 201, JSON.stringify(label.json));
    const labelId = label.json?.label?.id ?? label.json?.id;
    if (labelId != null) trackDelete(`/api/labels/${labelId}`);
    const labelColor = label.json?.label?.color ?? label.json?.color;
    ok('label color purple', labelColor === 'purple', JSON.stringify(label.json));

    const lPatch = await req('PATCH', `/api/labels/${labelId}`, { name: 'p6-renamed', color: 'pink' });
    const lRenamed = lPatch.json?.label ?? lPatch.json;
    ok('PATCH label name+color', lPatch.status === 200 && lRenamed?.name === 'p6-renamed' && lRenamed?.color === 'pink', JSON.stringify(lPatch.json));

    const lBad = await req('PATCH', `/api/labels/${labelId}`, {});
    ok('PATCH label empty body -> 400', lBad.status === 400, JSON.stringify(lBad.json));

    // Self-contained clash: create a second label, then try to rename the smoke
    // label onto its name. (Don't depend on a pre-existing label like 'urgent'.)
    const clashLabel = await req('POST', '/api/labels', { name: 'p6-clash-' + Date.now(), color: 'teal' });
    const clashName = clashLabel.json?.label?.name ?? clashLabel.json?.name;
    const clashLabelId = clashLabel.json?.label?.id ?? clashLabel.json?.id;
    if (clashLabelId != null) trackDelete(`/api/labels/${clashLabelId}`);
    const lClash = await req('PATCH', `/api/labels/${labelId}`, { name: clashName });
    ok('PATCH label name clash -> 409', lClash.status === 409, JSON.stringify(lClash.json));

    // attach to a task, then delete label and confirm links removed
    const tasks = await req('GET', '/api/tasklists/1/tasks');
    const firstTask = (tasks.json?.tasks ?? tasks.json)?.[0];
    if (firstTask) {
      await req('PATCH', `/api/tasks/${firstTask.id}`, { labelIds: [labelId] });
      const withLabel = await req('GET', `/api/tasks/${firstTask.id}`);
      const tLabels = withLabel.json?.task?.labels ?? withLabel.json?.labels ?? [];
      ok('task PATCH labelIds sticks', tLabels.some(l => l.id === labelId), JSON.stringify(tLabels));
    }

    const lDel = await req('DELETE', `/api/labels/${labelId}`);
    ok('DELETE label -> 200/204', lDel.status === 200 || lDel.status === 204, JSON.stringify(lDel.json));
    if (firstTask) {
      const after = await req('GET', `/api/tasks/${firstTask.id}`);
      const tLabels2 = after.json?.task?.labels ?? after.json?.labels ?? [];
      ok('label link removed after delete', !tLabels2.some(l => l.id === labelId), JSON.stringify(tLabels2));
    }
    const lGone = await req('PATCH', `/api/labels/${labelId}`, { name: 'x' });
    ok('PATCH deleted label -> 404', lGone.status === 404, JSON.stringify(lGone.json));
  } finally {
    for (const fn of cleanup) await fn();
  }

  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error('smoke error:', e.message); process.exit(1); });