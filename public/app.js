/* ===== Google Tasks clone — frontend ===== */
(() => {
  'use strict';

  // ---- state ----
  const state = {
    view: 'list',         // 'list' | 'dashboard'
    lists: [],
    selectedListId: null,
    tasks: [],            // flat list for the selected list (parents + subtasks)
    expandedTaskId: null, // which task's detail editor is open
    revealed: {},         // taskId -> how many detail fields are revealed (progressive disclosure)
    recurDraft: {},       // taskId -> in-progress custom recurrence draft { freq, interval, weekdays, monthDay }
    showCompleted: true,
  };

  // ---- tiny helpers ----
  const $ = (sel) => document.querySelector(sel);
  const el = (tag, attrs = {}, children = []) => {
    const node = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) {
      if (k === 'class') node.className = v;
      else if (k === 'html') node.innerHTML = v;
      else if (k.startsWith('on') && typeof v === 'function') node.addEventListener(k.slice(2), v);
      else if (v !== null && v !== undefined) node.setAttribute(k, v);
    }
    for (const child of [].concat(children)) {
      if (child == null) continue;
      node.appendChild(typeof child === 'string' ? document.createTextNode(child) : child);
    }
    return node;
  };

  const ICONS = {
    check: '<svg class="icon" viewBox="0 0 24 24"><path d="M9 16.17L4.83 12l-1.42 1.41L9 19 21 7l-1.41-1.41z"/></svg>',
    calendar: '<svg class="icon" viewBox="0 0 24 24"><path d="M20 3h-1V1h-2v2H7V1H5v2H4c-1.1 0-2 .9-2 2v16c0 1.1.9 2 2 2h16c1.1 0 2-.9 2-2V5c0-1.1-.9-2-2-2zm0 18H4V8h16v13z"/></svg>',
    notes: '<svg class="icon" viewBox="0 0 24 24"><path d="M3 18h12v-2H3v2zM3 6v2h18V6H3zm0 7h18v-2H3v2z"/></svg>',
    trash: '<svg class="icon" viewBox="0 0 24 24"><path d="M6 19c0 1.1.9 2 2 2h8c1.1 0 2-.9 2-2V7H6v12zM19 4h-3.5l-1-1h-5l-1 1H5v2h14V4z"/></svg>',
    pencil: '<svg class="icon" viewBox="0 0 24 24"><path d="M3 17.25V21h3.75L17.81 9.94l-3.75-3.75L3 17.25zM20.71 7.04c.39-.39.39-1.02 0-1.41l-2.34-2.34a.9959.9959 0 0 0-1.41 0l-1.83 1.83 3.75 3.75 1.83-1.83z"/></svg>',
    subtask: '<svg class="icon" viewBox="0 0 24 24"><path d="M19 5h2V3h-2v2zm0 9h2v-2h-2v2zM3 9h14V7H3v2zm16 9h2v-2h-2v2zM3 13h14v-2H3v2zm0 4h10v-2H3v2z"/></svg>',
    repeat: '<svg class="icon" viewBox="0 0 24 24"><path d="M7 7h10v3l4-4-4-4v3H5v6h2V7zm10 10H7v-3l-4 4 4 4v-3h12v-6h-2v4z"/></svg>',
    deadline: '<svg class="icon" viewBox="0 0 24 24"><path d="M11.99 2C6.47 2 2 6.48 2 12s4.47 10 9.99 10C17.52 22 22 17.52 22 12S17.52 2 11.99 2zM12 20c-4.42 0-8-3.58-8-8s3.58-8 8-8 8 3.58 8 8-3.58 8-8 8zm.5-13H11v6l5.25 3.15.75-1.23-4.5-2.67z"/></svg>',
  };

  async function api(path, options = {}) {
    const res = await fetch(path, {
      headers: { 'Content-Type': 'application/json' },
      ...options,
      body: options.body ? JSON.stringify(options.body) : undefined,
    });
    if (res.status === 204) return null;
    const data = await res.json().catch(() => null);
    if (!res.ok) {
      const msg = data && data.error ? data.error.message : `Request failed (${res.status})`;
      throw new Error(msg);
    }
    return data;
  }

  function todayStr() {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  }

  function isOverdue(task) {
    return task.due && task.status !== 'completed' && task.due < todayStr();
  }

  function isDeadlineMissed(task) {
    return task.deadline && task.status !== 'completed' && task.deadline < todayStr();
  }

  function formatDue(due) {
    if (!due) return '';
    const today = todayStr();
    if (due === today) return 'Today';
    const [y, m, d] = due.split('-').map(Number);
    const date = new Date(y, m - 1, d);
    const opts = { month: 'short', day: 'numeric' };
    if (y !== new Date().getFullYear()) opts.year = 'numeric';
    return date.toLocaleDateString(undefined, opts);
  }

  // ---- recurrence helpers (mirror the server grammar FREQ[:INTERVAL][@SPEC]) ----
  const WEEKDAY_CODES = ['MO', 'TU', 'WE', 'TH', 'FR', 'SA', 'SU'];
  const WEEKDAY_LABELS = { MO: 'Mon', TU: 'Tue', WE: 'Wed', TH: 'Thu', FR: 'Fri', SA: 'Sat', SU: 'Sun' };

  /** Human-readable label for a rule string, e.g. "daily:3" -> "every 3 days". */
  function humanizeRecur(rule) {
    if (!rule) return '';
    const [base, spec] = rule.split('@');
    const [freq, intStr] = base.split(':');
    const n = intStr ? Number(intStr) : 1;
    const unit = { daily: 'day', weekly: 'week', monthly: 'month', yearly: 'year' }[freq];
    let out = '';
    if (n > 1) out = `every ${n} ${unit}s`;
    if (freq === 'weekly' && spec) {
      out += (out ? ' on ' : '') + spec.split(',').map((c) => WEEKDAY_LABELS[c] || c).join(', ');
    } else if (freq === 'monthly' && spec) {
      out += (out ? ' on day ' : 'monthly on day ') + spec;
    }
    return out || freq;
  }

  /** Break a rule string into editable draft pieces (defaults for a new custom rule). */
  function draftFromRule(rule, task) {
    const draft = { freq: 'daily', interval: 1, weekdays: [], monthDay: 1 };
    if (task && task.due) draft.monthDay = Number(task.due.slice(8, 10)) || 1;
    if (!rule) return draft;
    const [base, spec] = rule.split('@');
    const [freq, intStr] = base.split(':');
    draft.freq = freq;
    draft.interval = intStr ? Number(intStr) : 1;
    if (freq === 'weekly' && spec) draft.weekdays = spec.split(',');
    if (freq === 'monthly' && spec) draft.monthDay = Number(spec);
    return draft;
  }

  /** Build a normalized rule string from a draft. */
  function buildRecurRule(draft) {
    let out = draft.freq;
    if (draft.interval > 1) out += `:${draft.interval}`;
    if (draft.freq === 'weekly' && draft.weekdays.length) {
      out += '@' + WEEKDAY_CODES.filter((c) => draft.weekdays.includes(c)).join(',');
    } else if (draft.freq === 'monthly') {
      out += `@${draft.monthDay}`;
    }
    return out;
  }

  // ---- data loading ----
  async function loadLists() {
    state.lists = await api('/api/tasklists');
    if (!state.lists.find((l) => l.id === state.selectedListId)) {
      state.selectedListId = state.lists.length ? state.lists[0].id : null;
    }
    renderSidebar();
  }

  async function loadTasks() {
    if (state.selectedListId == null) {
      state.tasks = [];
      renderTasks();
      return;
    }
    state.tasks = await api(`/api/tasklists/${state.selectedListId}/tasks`);
    renderTasks();
  }

  async function selectList(id) {
    state.view = 'list';
    state.selectedListId = id;
    state.expandedTaskId = null;
    state.recurDraft = {};
    renderView();
    renderSidebar();
    await loadTasks();
  }

  // ---- view switching (list <-> dashboard) ----
  function renderView() {
    const dash = state.view === 'dashboard';
    $('#dashboardArea').hidden = !dash;
    $('#taskArea').hidden = dash;
    document.querySelector('.add-bar').hidden = dash;
    $('#dashboardBtn').classList.toggle('active', dash);
    const list = state.lists.find((l) => l.id === state.selectedListId);
    $('#currentListTitle').textContent = dash ? 'Dashboard' : (list ? list.title : 'Tasks');
    // renderTasks() re-applies the real visibility when we're back in list view.
    $('#clearCompletedBtn').style.visibility = dash ? 'hidden' : 'visible';
  }

  async function showDashboard() {
    state.view = 'dashboard';
    renderView();
    renderSidebar();
    const sidebar = $('#sidebar');
    const scrim = $('#sidebarScrim');
    sidebar.classList.remove('open');
    scrim.classList.remove('show');
    try {
      await renderDashboard();
    } catch (err) {
      toast('Could not load stats: ' + err.message);
    }
  }

  async function renderDashboard() {
    const stats = await api('/api/stats');
    renderStatCards(stats);
    renderWeekChart(stats.completed.last7);
    renderUpcoming(stats.upcomingTasks);
  }

  function renderStatCards(stats) {
    const container = $('#statCards');
    container.innerHTML = '';
    const cards = [
      { value: stats.open.total, label: 'In progress', cls: '' },
      { value: stats.open.overdue, label: 'Overdue', cls: 'danger' },
      { value: stats.open.dueToday, label: 'Due today', cls: '' },
      { value: stats.completed.total, label: 'Completed', cls: 'done' },
    ];
    for (const card of cards) {
      const node = el('div', { class: 'stat-card' + (card.cls ? ' ' + card.cls : '') });
      node.appendChild(el('div', { class: 'stat-value' }, String(card.value)));
      node.appendChild(el('div', { class: 'stat-label' }, card.label));
      container.appendChild(node);
    }
  }

  function renderWeekChart(days) {
    const container = $('#weekChart');
    container.innerHTML = '';
    const max = Math.max(1, ...days.map((d) => d.count));
    for (const day of days) {
      const col = el('div', { class: 'week-col' });
      const bar = el('div', {
        class: 'week-bar' + (day.count ? '' : ' zero'),
        title: `${day.count} completed on ${day.date}`,
      });
      bar.style.height = day.count ? `${Math.round((day.count / max) * 100)}%` : '';
      col.appendChild(bar);
      const [y, m, dd] = day.date.split('-').map(Number);
      col.appendChild(el('div', { class: 'week-label' },
        new Date(y, m - 1, dd).toLocaleDateString(undefined, { weekday: 'short' })));
      container.appendChild(col);
    }
  }

  function renderUpcoming(tasks) {
    const container = $('#upcomingList');
    container.innerHTML = '';
    if (!tasks.length) {
      container.appendChild(el('p', { class: 'upcoming-empty' }, 'Nothing upcoming — no open tasks with due dates.'));
      return;
    }
    const today = todayStr();
    for (const task of tasks) {
      const row = el('button', { class: 'upcoming-row', title: 'Open this task' });
      row.appendChild(el('span', {
        class: 'due-chip' + (task.due < today ? ' overdue' : ''),
        html: ICONS.calendar + '<span>' + formatDue(task.due) + '</span>',
      }));
      row.appendChild(el('span', { class: 'upcoming-title' }, task.title));
      row.appendChild(el('span', { class: 'upcoming-listname' }, task.listTitle));
      row.addEventListener('click', () => openTaskFromDashboard(task.listId, task.id));
      container.appendChild(row);
    }
  }

  async function openTaskFromDashboard(listId, taskId) {
    await selectList(listId);
    state.expandedTaskId = taskId;
    renderTasks();
    const node = document.querySelector(`[data-id="${taskId}"]`);
    if (node) node.scrollIntoView({ block: 'center' });
  }

  // ---- sidebar rendering ----
  function renderSidebar() {
    const container = $('#listItems');
    container.innerHTML = '';
    for (const list of state.lists) {
      const item = el('div', { class: 'list-item' + (list.id === state.selectedListId && state.view === 'list' ? ' active' : '') });
      item.dataset.id = list.id;

      const name = el('span', { class: 'list-name' }, list.title);
      const count = el('span', { class: 'list-count' }, String(list.taskCount ?? ''));

      const actions = el('span', { class: 'list-actions' });
      actions.appendChild(iconButton(ICONS.pencil, 'Rename list', (e) => {
        e.stopPropagation();
        startRenameList(item, list);
      }));
      actions.appendChild(iconButton(ICONS.trash, 'Delete list', (e) => {
        e.stopPropagation();
        deleteList(list);
      }));

      item.append(name, count, actions);
      item.addEventListener('click', () => selectList(list.id));
      container.appendChild(item);
    }
  }

  function iconButton(svg, title, onClick) {
    const btn = el('button', { class: 'list-action-btn', title, html: svg });
    btn.addEventListener('click', onClick);
    return btn;
  }

  function startRenameList(item, list) {
    const nameEl = item.querySelector('.list-name');
    const input = el('input', { class: 'list-rename-input', value: list.title });
    item.replaceChild(input, nameEl);
    input.focus();
    input.select();

    const commit = async () => {
      const title = input.value.trim();
      if (title && title !== list.title) {
        await api(`/api/tasklists/${list.id}`, { method: 'PATCH', body: { title } });
      }
      await loadLists();
      await loadTasks();
    };
    input.addEventListener('blur', commit);
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') { e.preventDefault(); input.blur(); }
      if (e.key === 'Escape') { input.value = list.title; input.blur(); }
    });
  }

  async function createList() {
    const title = prompt('New list name:', 'My Tasks');
    if (!title || !title.trim()) return;
    const list = await api('/api/tasklists', { method: 'POST', body: { title: title.trim() } });
    await loadLists();
    await selectList(list.id);
  }

  async function deleteList(list) {
    const n = list.taskCount ?? 0;
    const ok = confirm(`Delete "${list.title}" and its ${n} task${n === 1 ? '' : 's'}? This cannot be undone.`);
    if (!ok) return;
    await api(`/api/tasklists/${list.id}`, { method: 'DELETE' });
    if (state.selectedListId === list.id) state.selectedListId = null;
    await loadLists();
    if (state.selectedListId == null && state.lists.length) {
      await selectList(state.lists[0].id);
    } else {
      await loadTasks();
    }
  }

  // ---- task rendering ----
  function childrenOf(parentId) {
    return state.tasks
      .filter((t) => t.parentId === parentId)
      .sort((a, b) => a.position - b.position || a.id - b.id);
  }

  function renderTasks() {
    const list = state.lists.find((l) => l.id === state.selectedListId);
    if (state.view === 'list') {
      $('#currentListTitle').textContent = list ? list.title : 'Tasks';
    }

    const openContainer = $('#tasksOpen');
    const completedContainer = $('#tasksCompleted');
    openContainer.innerHTML = '';
    completedContainer.innerHTML = '';

    const topLevel = state.tasks.filter((t) => t.parentId == null);
    const open = topLevel.filter((t) => t.status !== 'completed');
    const completed = topLevel.filter((t) => t.status === 'completed');

    for (const task of open) openContainer.appendChild(renderTask(task));
    for (const task of completed) completedContainer.appendChild(renderTask(task));

    // Completed section visibility
    const section = $('#completedSection');
    const hasCompleted = completed.length > 0;
    section.hidden = !hasCompleted;
    $('#completedCount').textContent = String(completed.length);
    if (!state.showCompleted || !hasCompleted) {
      $('#tasksCompleted').hidden = true;
      $('#completedSection').classList.remove('open');
    } else {
      $('#tasksCompleted').hidden = !state.showCompleted;
      $('#completedSection').classList.toggle('open', state.showCompleted);
    }

    // Empty state: no tasks at all in this list
    const empty = state.tasks.length === 0;
    $('#emptyState').hidden = !empty;

    $('#clearCompletedBtn').style.visibility = hasCompleted ? 'visible' : 'hidden';
  }

  function buildMeta(task) {
    const meta = el('div', { class: 'task-meta' });
    if (task.due) {
      meta.appendChild(el('span', {
        class: 'due-chip' + (isOverdue(task) ? ' overdue' : ''),
        html: ICONS.calendar + '<span>' + formatDue(task.due) + '</span>',
      }));
    }
    if (task.deadline) {
      meta.appendChild(el('span', {
        class: 'due-chip deadline-chip' + (isDeadlineMissed(task) ? ' overdue' : ''),
        title: 'Deadline',
        html: ICONS.deadline + '<span>' + formatDue(task.deadline) + '</span>',
      }));
    }
    if (task.recurring) {
      meta.appendChild(el('span', {
        class: 'recurring-chip',
        title: 'Repeats ' + humanizeRecur(task.recurring),
        html: ICONS.repeat + '<span>' + humanizeRecur(task.recurring) + '</span>',
      }));
    }
    if (task.notes && task.notes.trim()) {
      meta.appendChild(el('span', { class: 'notes-chip', title: 'Has notes', html: ICONS.notes }));
    }
    if (task.description && task.description.trim()) {
      meta.appendChild(el('span', { class: 'notes-chip', title: 'Has description', html: ICONS.subtask }));
    }
    return meta;
  }

  function renderTask(task) {
    const wrapper = el('div', {
      class: 'task' + (task.status === 'completed' ? ' completed' : '') +
             (state.expandedTaskId === task.id ? ' expanded' : ''),
    });
    wrapper.dataset.id = task.id;

    // Row
    const row = el('div', { class: 'task-row' });

    const checkbox = el('button', {
      class: 'checkbox',
      title: task.status === 'completed' ? 'Mark as not done' : 'Mark as done',
      html: ICONS.check,
    });
    checkbox.addEventListener('click', (e) => {
      e.stopPropagation();
      toggleComplete(task);
    });

    const main = el('div', { class: 'task-main' });
    main.appendChild(el('div', { class: 'task-title' }, task.title));
    main.appendChild(buildMeta(task));

    const caret = el('button', { class: 'expand-caret', title: 'Details', html: '<svg class="icon" viewBox="0 0 24 24"><path d="M16.59 8.59L12 13.17 7.41 8.59 6 10l6 6 6-6z"/></svg>' });

    row.append(checkbox, main, caret);
    row.addEventListener('click', () => toggleExpand(task.id));
    wrapper.appendChild(row);

    // Subtasks (only one level deep)
    const kids = childrenOf(task.id);
    if (kids.length) {
      const subWrap = el('div', { class: 'task-subtasks' });
      for (const kid of kids) subWrap.appendChild(renderSubtask(kid));
      wrapper.appendChild(subWrap);
    }

    // Detail editor
    if (state.expandedTaskId === task.id) {
      wrapper.appendChild(renderDetail(task));
    }

    return wrapper;
  }

  function renderSubtask(task) {
    const wrapper = el('div', {
      class: 'task' + (task.status === 'completed' ? ' completed' : '') +
             (state.expandedTaskId === task.id ? ' expanded' : ''),
    });
    wrapper.dataset.id = task.id;

    const row = el('div', { class: 'task-row' });
    const checkbox = el('button', {
      class: 'checkbox',
      title: task.status === 'completed' ? 'Mark as not done' : 'Mark as done',
      html: ICONS.check,
    });
    checkbox.addEventListener('click', (e) => { e.stopPropagation(); toggleComplete(task); });

    const main = el('div', { class: 'task-main' });
    main.appendChild(el('div', { class: 'task-title' }, task.title));
    main.appendChild(buildMeta(task));

    row.append(checkbox, main);
    row.addEventListener('click', () => toggleExpand(task.id));
    wrapper.appendChild(row);

    if (state.expandedTaskId === task.id) {
      wrapper.appendChild(renderDetail(task, true));
    }
    return wrapper;
  }

  // ---- detail editor (progressive disclosure) ----
  // Only the title is exposed by default. A single icon button below the title
  // adds the next property; clicking it reveals that field and the button for
  // the following property appears, one after the other.
  const DETAIL_FIELDS = ['due', 'deadline', 'recurring', 'description', 'notes'];
  const FIELD_META = {
    due:         { icon: 'calendar', label: 'Due date',    addTitle: 'Add due date' },
    deadline:    { icon: 'deadline', label: 'Deadline',    addTitle: 'Add deadline' },
    recurring:   { icon: 'repeat',   label: 'Repeat',      addTitle: 'Set a repeat schedule' },
    description: { icon: 'subtask',  label: 'Description', addTitle: 'Add a description' },
    notes:       { icon: 'notes',    label: 'Notes',       addTitle: 'Add notes' },
  };

  function renderDetailField(task, field) {
    const meta = FIELD_META[field];
    const wrap = el('div', { class: 'detail-field' });
    wrap.appendChild(el('label', { class: 'detail-label', html: ICONS[meta.icon] + ' ' + meta.label }));

    if (field === 'due' || field === 'deadline') {
      const input = el('input', { class: `detail-${field}-input`, type: 'date', value: task[field] || '' });
      input.addEventListener('change', () => saveField(task, field, input.value));
      wrap.appendChild(input);
    } else if (field === 'recurring') {
      const PLAIN = ['daily', 'weekly', 'monthly', 'yearly'];
      const isCustom = !!task.recurring && !PLAIN.includes(task.recurring);
      const select = el('select', { class: 'detail-recur-select' });
      for (const [value, label] of [['', 'Does not repeat'], ['daily', 'Daily'], ['weekly', 'Weekly'], ['monthly', 'Monthly'], ['yearly', 'Yearly'], ['custom', 'Custom…']]) {
        const opt = el('option', { value }, label);
        if (isCustom ? value === 'custom' : (task.recurring || '') === value) opt.selected = true;
        select.appendChild(opt);
      }
      select.addEventListener('change', () => {
        if (select.value === 'custom') {
          state.recurDraft[task.id] = draftFromRule(task.recurring, task);
          renderTasks();
          return;
        }
        delete state.recurDraft[task.id];
        saveField(task, 'recurring', select.value || null);
      });
      wrap.appendChild(select);

      const draft = state.recurDraft[task.id];
      if (draft) wrap.appendChild(renderRecurPanel(task, draft));
    } else {
      const textarea = el('textarea', { class: `${field}-textarea`, placeholder: meta.label });
      textarea.value = task[field] || '';
      textarea.addEventListener('blur', () => saveField(task, field, textarea.value));
      wrap.appendChild(textarea);
    }
    return wrap;
  }

  /** Custom recurrence editor: interval + frequency, weekdays (weekly) or
   *  day-of-month (monthly), with Apply / Cancel. Draft lives in state.recurDraft
   *  so it survives re-renders. */
  function renderRecurPanel(task, draft) {
    const panel = el('div', { class: 'recur-panel' });

    // Every N [day|week|month|year]
    const row1 = el('div', { class: 'recur-row' });
    row1.appendChild(el('span', { class: 'recur-text' }, 'Every'));
    const interval = el('input', { class: 'recur-interval', type: 'number', min: '1', max: '999', value: String(draft.interval) });
    interval.addEventListener('change', () => {
      draft.interval = Math.max(1, Math.min(999, Math.round(Number(interval.value) || 1)));
      renderTasks();
    });
    row1.appendChild(interval);
    const freq = el('select', { class: 'recur-freq' });
    for (const [value, label] of [['daily', 'day(s)'], ['weekly', 'week(s)'], ['monthly', 'month(s)'], ['yearly', 'year(s)']]) {
      const opt = el('option', { value }, label);
      if (value === draft.freq) opt.selected = true;
      freq.appendChild(opt);
    }
    freq.addEventListener('change', () => { draft.freq = freq.value; renderTasks(); });
    row1.appendChild(freq);
    panel.appendChild(row1);

    // Weekly: weekday chips
    if (draft.freq === 'weekly') {
      const chips = el('div', { class: 'recur-weekdays' });
      for (const code of WEEKDAY_CODES) {
        const on = draft.weekdays.includes(code);
        const chip = el('button', {
          class: 'weekday-chip' + (on ? ' on' : ''),
          type: 'button',
          title: WEEKDAY_LABELS[code],
        }, WEEKDAY_LABELS[code]);
        chip.addEventListener('click', () => {
          draft.weekdays = on ? draft.weekdays.filter((c) => c !== code) : [...draft.weekdays, code];
          renderTasks();
        });
        chips.appendChild(chip);
      }
      panel.appendChild(chips);
      panel.appendChild(el('div', { class: 'recur-hint' },
        draft.weekdays.length ? '' : 'No days picked — repeats on the due date’s weekday.'));
    }

    // Monthly: day of month
    if (draft.freq === 'monthly') {
      const row2 = el('div', { class: 'recur-row' });
      row2.appendChild(el('span', { class: 'recur-text' }, 'on day'));
      const md = el('input', { class: 'recur-monthday', type: 'number', min: '1', max: '31', value: String(draft.monthDay) });
      md.addEventListener('change', () => {
        draft.monthDay = Math.max(1, Math.min(31, Math.round(Number(md.value) || 1)));
        renderTasks();
      });
      row2.appendChild(md);
      panel.appendChild(row2);
      panel.appendChild(el('div', { class: 'recur-hint' }, 'Months without that day clamp to the last day (e.g. 31 → Feb 28).'));
    }

    const row3 = el('div', { class: 'recur-row' });
    const apply = el('button', { class: 'recur-apply', type: 'button' }, 'Apply');
    apply.addEventListener('click', async () => {
      delete state.recurDraft[task.id];
      await saveField(task, 'recurring', buildRecurRule(draft));
      renderTasks();
    });
    const cancel = el('button', { class: 'recur-cancel', type: 'button' }, 'Cancel');
    cancel.addEventListener('click', () => { delete state.recurDraft[task.id]; renderTasks(); });
    row3.append(apply, cancel);
    panel.appendChild(row3);

    return panel;
  }

  function renderDetail(task, isSubtask = false) {
    const detail = el('div', { class: 'task-detail' });
    const fields = DETAIL_FIELDS.filter((f) => f !== 'recurring' || !isSubtask);
    const revealedCount = Math.min(state.revealed[task.id] || 0, fields.length);

    // Title — the only property exposed by default
    const titleInput = el('input', { class: 'detail-title-input', value: task.title, placeholder: 'Task title' });
    titleInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); titleInput.blur(); } });
    titleInput.addEventListener('blur', () => saveField(task, 'title', titleInput.value.trim()));
    detail.appendChild(titleInput);

    // One "add property" icon button at a time; it advances as fields are revealed
    if (revealedCount < fields.length) {
      const next = FIELD_META[fields[revealedCount]];
      const addRow = el('div', { class: 'detail-add-row' });
      const addBtn = el('button', { class: 'detail-add-btn', title: next.addTitle, html: ICONS[next.icon] });
      addBtn.addEventListener('click', () => {
        state.revealed[task.id] = revealedCount + 1;
        renderTasks();
      });
      addRow.appendChild(addBtn);
      detail.appendChild(addRow);
    }

    // Subtask adder (top-level tasks only)
    if (!isSubtask) {
      const addRow = el('div', { class: 'subtask-add-row' });
      addRow.appendChild(el('span', { class: 'checkbox', html: ICONS.subtask }));
      const subInput = el('input', { class: 'subtask-add-input', placeholder: 'Add subtask', maxlength: '2000' });
      subInput.addEventListener('keydown', async (e) => {
        if (e.key !== 'Enter') return;
        e.preventDefault();
        const title = subInput.value.trim();
        if (!title) return;
        subInput.value = '';
        await api(`/api/tasklists/${state.selectedListId}/tasks`, {
          method: 'POST', body: { title, parentId: task.id },
        });
        await loadTasks();
        state.expandedTaskId = task.id; // keep this task open
        renderTasks();
        const again = document.querySelector(`[data-id="${task.id}"] .subtask-add-input`);
        if (again) again.focus();
      });
      addRow.appendChild(subInput);
      detail.appendChild(addRow);
    }

    // Revealed property fields, in disclosure order
    for (let i = 0; i < revealedCount; i++) {
      detail.appendChild(renderDetailField(task, fields[i]));
    }

    // Actions
    const actions = el('div', { class: 'detail-actions' });
    const delBtn = el('button', { class: 'delete-task-btn', html: ICONS.trash + ' Delete task' });
    delBtn.addEventListener('click', () => deleteTask(task));
    actions.appendChild(delBtn);
    const saved = el('span', { class: 'saved-hint' }, 'Saved');
    actions.appendChild(saved);
    detail.appendChild(actions);

    detail.dataset.savedEl = '';
    detail._savedHint = saved;
    return detail;
  }

  async function saveField(task, field, value) {
    if (field === 'title' && !value) return; // don't allow empty titles
    if (task[field === 'due' ? 'due' : field] === value) return; // no change
    try {
      const updated = await api(`/api/tasks/${task.id}`, { method: 'PATCH', body: { [field]: value } });
      Object.assign(task, updated);
      flashSaved(task.id);
      renderTasks();
      // Re-open the detail we just edited and restore focus for continued typing
      if (state.expandedTaskId === task.id) {
        const inputSel = {
          title: '.detail-title-input',
          due: '.detail-due-input',
          deadline: '.detail-deadline-input',
          recurring: '.detail-recur-select',
          description: '.description-textarea',
          notes: '.notes-textarea',
        }[field];
        const node = document.querySelector(`[data-id="${task.id}"] ${inputSel}`);
        if (node && document.activeElement && document.activeElement.classList.contains('notes-textarea')) node.focus();
      }
    } catch (err) {
      alert(err.message);
    }
  }

  function flashSaved(taskId) {
    const detail = document.querySelector(`[data-id="${taskId}"] .task-detail`);
    if (!detail || !detail._savedHint) return;
    detail._savedHint.classList.add('show');
    setTimeout(() => detail._savedHint.classList.remove('show'), 1200);
  }

  // ---- task actions ----
  async function toggleComplete(task) {
    const newStatus = task.status === 'completed' ? 'needsAction' : 'completed';
    const updated = await api(`/api/tasks/${task.id}`, { method: 'PATCH', body: { status: newStatus } });
    if (task.recurring && newStatus === 'completed') {
      // Completing a recurring task spawns the next occurrence (with subtasks)
      // server-side, so re-fetch the list rather than patching locally.
      await loadTasks();
      return;
    }
    Object.assign(task, updated);
    renderTasks();
  }

  function toggleExpand(taskId) {
    state.expandedTaskId = state.expandedTaskId === taskId ? null : taskId;
    if (state.expandedTaskId === null) { delete state.revealed[taskId]; delete state.recurDraft[taskId]; } // fresh disclosure next time
    renderTasks();
    if (state.expandedTaskId === taskId) {
      const input = document.querySelector(`[data-id="${taskId}"] .detail-title-input`);
      if (input) { input.focus(); input.select(); }
    }
  }

  async function addTaskFromBar() {
    const input = $('#newTaskInput');
    const title = input.value.trim();
    if (!title || state.selectedListId == null) return;
    input.value = '';
    await api(`/api/tasklists/${state.selectedListId}/tasks`, { method: 'POST', body: { title } });
    await loadTasks();
    input.focus();
  }

  async function deleteTask(task) {
    const kids = childrenOf(task.id);
    const msg = kids.length
      ? `Delete "${task.title}" and its ${kids.length} subtask${kids.length === 1 ? '' : 's'}?`
      : `Delete "${task.title}"?`;
    if (!confirm(msg)) return;
    await api(`/api/tasks/${task.id}`, { method: 'DELETE' });
    if (state.expandedTaskId === task.id) state.expandedTaskId = null;
    await loadTasks();
  }

  async function clearCompleted() {
    if (state.selectedListId == null) return;
    const result = await api(`/api/tasklists/${state.selectedListId}/cleartasks`, { method: 'DELETE' });
    if (result.removed === 0) return;
    await loadTasks();
    toast(`Cleared ${result.removed} completed task${result.removed === 1 ? '' : 's'}`);
  }

  // ---- theme ----
  function applyTheme(theme) {
    document.documentElement.dataset.theme = theme;
    try { localStorage.setItem('tasks-theme', theme); } catch (e) { /* private mode */ }
  }

  // ---- toast ----
  let toastTimer = null;
  function toast(message) {
    const node = $('#toast');
    node.textContent = message;
    node.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { node.hidden = true; }, 3000);
  }

  // ---- events ----
  function bindEvents() {
    $('#newTaskInput').addEventListener('keydown', (e) => {
      if (e.key === 'Enter') { e.preventDefault(); addTaskFromBar(); }
    });
    $('#newListBtn').addEventListener('click', createList);
    $('#dashboardBtn').addEventListener('click', showDashboard);
    $('#clearCompletedBtn').addEventListener('click', clearCompleted);
    $('#themeToggleBtn').addEventListener('click', () => {
      applyTheme(document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark');
    });

    $('#completedToggle').addEventListener('click', () => {
      state.showCompleted = !state.showCompleted;
      renderTasks();
    });

    // Mobile sidebar toggle
    const sidebar = $('#sidebar');
    const scrim = $('#sidebarScrim');
    $('#menuBtn').addEventListener('click', () => {
      const open = sidebar.classList.toggle('open');
      scrim.classList.toggle('show', open);
    });
    scrim.addEventListener('click', () => {
      sidebar.classList.remove('open');
      scrim.classList.remove('show');
    });

    // Close expanded detail when clicking outside.
    // Guard: native date-picker popups can deliver clicks that don't resolve
    // to a page element (or resolve to the date input itself) — those must
    // never collapse the editor, or the picker dies mid-interaction.
    document.addEventListener('click', (e) => {
      // Dashboard view owns the header controls (renderView hides e.g.
      // "Clear completed"); never collapse — or re-render the task list —
      // while it's showing, or renderTasks() would resurrect them.
      if (state.view !== 'list' || state.expandedTaskId == null) return;
      const t = e.target;
      if (!(t instanceof Element)) return;
      if (t.closest('.task') || t.closest('.toast')) return;
      if (t.matches('input[type="date"]') || t.closest('.detail-field')) return;
      state.expandedTaskId = null;
      renderTasks();
    });
  }

  // ---- boot ----
  async function init() {
    bindEvents();
    try {
      await loadLists();
      await loadTasks();
      renderView();
    } catch (err) {
      alert('Could not load tasks: ' + err.message);
    }
  }

  document.addEventListener('DOMContentLoaded', init);
})();
