/* ===== Tasks — frontend ===== */
(() => {
  'use strict';

  // ---- state ----
  const state = {
    view: 'list',         // 'list' | 'dashboard' | 'focus' | 'calendar' | 'settings'
    profile: { display_name: '', has_avatar: false }, // local profile (no accounts) — sidebar chip
    lists: [],
    selectedListId: null,
    tasks: [],            // flat list for the selected list (parents + subtasks)
    expandedTaskId: null, // which task's detail editor is open
    revealed: {},         // taskId -> how many detail fields are revealed (progressive disclosure)
    recurDraft: {},       // taskId -> in-progress custom recurrence draft { freq, interval, weekdays, monthDay }
    showCompleted: true,
    labels: [],           // all labels [{id,name,color}]
    labelFilterId: null,  // sidebar label filter for the current list (null = off)
    manageTab: 'lists',   // manage modal: 'lists' | 'labels'
    calYear: null,        // calendar view: displayed month (1-based month)
    calMonth: null,
    calData: null,        // last /api/calendar response for the day panel
    rail: false,          // desktop sidebar collapsed to an icon rail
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

  // SVG elements can't go through el() (className is read-only on SVG), so
  // they get this tiny createElementNS wrapper. Attribute values are always
  // numeric/static strings here — CSP-safe.
  function svgEl(tag, attrs = {}) {
    const node = document.createElementNS('http://www.w3.org/2000/svg', tag);
    for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
    return node;
  }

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

  // Client-side copy of the server palette (db.js LABEL_COLORS) for the
  // color-dot pickers in the manage modal.
  const LABEL_COLORS = ['red', 'orange', 'amber', 'green', 'teal', 'blue', 'purple', 'pink'];

  // OS-level motion preference; every scripted animation checks this.
  const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');

  // Counts a value from -> to over ~600ms (easeOutCubic), calling apply()
  // each frame. With reduced motion (or nothing to move) it applies the
  // final value immediately.
  function animateValue(apply, from, to, duration = 600) {
    if (reducedMotion.matches || from === to) { apply(to); return; }
    const start = performance.now();
    const ease = (t) => 1 - Math.pow(1 - t, 3);
    const frame = (now) => {
      const t = Math.min(1, (now - start) / duration);
      apply(from + (to - from) * ease(t));
      if (t < 1) requestAnimationFrame(frame);
    };
    requestAnimationFrame(frame);
  }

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
  const WEEKDAY_SINGLE = { MO: 'M', TU: 'T', WE: 'W', TH: 'T', FR: 'F', SA: 'S', SU: 'S' };
  const WEEKDAY_FULL = { MO: 'Monday', TU: 'Tuesday', WE: 'Wednesday', TH: 'Thursday', FR: 'Friday', SA: 'Saturday', SU: 'Sunday' };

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
    state.labelFilterId = null; // the filter belongs to the list you were on
    renderView();
    renderSidebar();
    await loadTasks();
  }

  // ---- view switching (list <-> dashboard <-> focus <-> calendar <-> settings) ----
  function renderView() {
    stopDashGreeting(); // cancel in-flight quote typing when views switch
    const dash = state.view === 'dashboard';
    const focus = state.view === 'focus';
    const cal = state.view === 'calendar';
    const settings = state.view === 'settings';
    $('#dashboardArea').hidden = !dash;
    $('#focusArea').hidden = !focus;
    $('#calArea').hidden = !cal;
    $('#settingsArea').hidden = !settings;
    $('#taskArea').hidden = dash || focus || cal || settings;
    document.querySelector('.add-bar').hidden = dash || focus || cal || settings;
    $('#dashboardBtn').classList.toggle('active', dash);
    $('#focusBtn').classList.toggle('active', focus);
    $('#calendarBtn').classList.toggle('active', cal);
    const list = state.lists.find((l) => l.id === state.selectedListId);
    const titles = { list: list ? list.title : 'Tasks', dashboard: 'Dashboard', focus: 'Focus', calendar: 'Calendar', settings: 'Settings' };
    $('#currentListTitle').textContent = titles[state.view];
    // renderTasks() re-applies the real visibility when we're back in list view.
    $('#clearCompletedBtn').style.visibility = state.view === 'list' ? 'visible' : 'hidden';
    // Close the mobile sidebar whenever we leave the list view.
    if (state.view !== 'list') {
      $('#sidebar').classList.remove('open');
      $('#sidebarScrim').classList.remove('show');
    }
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

  // ---- settings view (profile, data & privacy — reached via the chip menu) ----
  async function showSettings() {
    state.view = 'settings';
    renderView();
    renderSidebar();
    const sidebar = $('#sidebar');
    const scrim = $('#sidebarScrim');
    sidebar.classList.remove('open');
    scrim.classList.remove('show');
    closeChipMenu();
    renderSettingsProfile();
  }

  function renderSettingsProfile() {
    $('#settingsProfileName').textContent = state.profile.display_name || 'Not set';
    $('#settingsProfilePhoto').textContent = state.profile.has_avatar ? 'Set' : 'Not set';
  }

  // ---- local profile (display name + photo for the sidebar chip; no accounts) ----
  async function loadProfile() {
    state.profile = await api('/api/profile');
    renderProfileChip();
    renderSettingsProfile();
  }

  // Initials for the avatar chip: up to two words, uppercased.
  function initialsFor(name) {
    const parts = name.trim().split(/\s+/).slice(0, 2);
    return parts.map((p) => p.charAt(0).toUpperCase()).join('');
  }

  const PERSON_ICON = '<svg viewBox="0 0 24 24"><path d="M12 12c2.21 0 4-1.79 4-4s-1.79-4-4-4-4 1.79-4 4 1.79 4 4 4zm0 2c-2.67 0-8 1.34-8 4v2h16v-2c0-2.66-5.33-4-8-4z"/></svg>';

  function renderProfileChip() {
    const name = state.profile.display_name;
    const box = $('#profileAvatar');
    box.textContent = '';
    // User text goes through textContent only; innerHTML is reserved for the
    // static icon string so nothing user-derived can ever be parsed as markup.
    // The photo is a same-origin <img> (CSP img-src 'self'), never a data URL.
    if (state.profile.has_avatar) {
      const img = document.createElement('img');
      img.src = '/api/profile/avatar'; // no-store on the server, so always fresh
      img.alt = '';
      box.appendChild(img);
    } else if (name) {
      box.textContent = initialsFor(name);
    } else {
      box.innerHTML = PERSON_ICON;
    }
    $('#profileName').textContent = name || 'Set name';
    $('#profileChip').title = name ? `${name} — profile and settings` : 'Set your display name';
  }

  // The chip menu is a fixed-position popover so the sidebar's scroll
  // container never clips it (and it works in rail mode too).
  function openChipMenu() {
    const menu = $('#chipMenu');
    const chip = $('#profileChip');
    const rect = chip.getBoundingClientRect();
    menu.hidden = false;
    // Measure after it's visible, then clamp inside the viewport.
    const mw = menu.offsetWidth;
    const mh = menu.offsetHeight;
    let left = rect.left;
    if (left + mw > window.innerWidth - 8) left = window.innerWidth - mw - 8;
    if (left < 8) left = 8;
    let top = rect.top - mh - 8; // above the chip
    if (top < 8) top = Math.min(rect.bottom + 8, window.innerHeight - mh - 8);
    menu.style.left = `${left}px`;
    menu.style.top = `${top}px`;
    chip.setAttribute('aria-expanded', 'true');
  }

  function closeChipMenu() {
    $('#chipMenu').hidden = true;
    $('#profileChip').setAttribute('aria-expanded', 'false');
  }

  // ---- profile editor modal (display name + photo) ----
  // pendingAvatar tracks what the modal will save:
  //   undefined = leave the stored photo untouched
  //   null      = remove the stored photo
  //   string    = replace it with this (already-downscaled) data URL
  let pendingAvatar;
  // Snapshot of pendingAvatar taken when "Remove photo" is clicked, so
  // "Undo removal" can bring the photo back before anything is saved.
  let avatarBeforeRemove;

  function openProfileModal() {
    closeChipMenu();
    pendingAvatar = undefined;
    avatarBeforeRemove = undefined;
    $('#profileNameInput').value = state.profile.display_name;
    renderProfilePreview();
    $('#profileScrim').hidden = false;
    $('#profileNameInput').focus();
    $('#profileNameInput').select();
  }

  function closeProfileModal() {
    $('#profileScrim').hidden = true;
  }

  // Big circular preview inside the modal: pending photo > stored photo >
  // initials > person icon. Same textContent/innerHTML discipline as the chip.
  function renderProfilePreview() {
    const box = $('#profileAvatarPreview');
    box.textContent = '';
    if (typeof pendingAvatar === 'string') {
      const img = document.createElement('img');
      img.src = pendingAvatar; // data URL produced by our own canvas below
      img.alt = '';
      box.appendChild(img);
    } else if (pendingAvatar === undefined && state.profile.has_avatar) {
      const img = document.createElement('img');
      img.src = '/api/profile/avatar';
      img.alt = '';
      box.appendChild(img);
    } else {
      const name = $('#profileNameInput').value.trim() || state.profile.display_name;
      if (name) box.textContent = initialsFor(name);
      else box.innerHTML = PERSON_ICON;
    }
    // Offer "Remove" only while a photo is shown; offer "Undo removal" only
    // in the removed-but-unsaved state, so removal is never a one-way door.
    const photoShown =
      typeof pendingAvatar === 'string' || (pendingAvatar === undefined && state.profile.has_avatar);
    $('#profilePhotoRemoveBtn').hidden = !photoShown;
    $('#profilePhotoUndoBtn').hidden = pendingAvatar !== null;
  }

  // Center-crop the picked image to a square and downscale to 256 px as a
  // JPEG data URL — small enough for the server's 64 KB cap by a wide margin.
  // Reads the file as a data: URL rather than a blob: URL on purpose: the
  // page CSP allows img-src 'self' data: but not blob:, so a blob: URL would
  // be blocked before the image ever decoded.
  function downscaleToDataUrl(file, size) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onerror = () => reject(new Error('could not read file'));
      reader.onload = () => {
        const img = new Image();
        img.onload = () => {
          const side = Math.min(img.naturalWidth, img.naturalHeight);
          if (!side) return reject(new Error('image has no pixels'));
          const canvas = document.createElement('canvas');
          canvas.width = size;
          canvas.height = size;
          const ctx = canvas.getContext('2d');
          // Center square crop: the largest square that fits, drawn to fill.
          const sx = (img.naturalWidth - side) / 2;
          const sy = (img.naturalHeight - side) / 2;
          ctx.drawImage(img, sx, sy, side, side, 0, 0, size, size);
          resolve(canvas.toDataURL('image/jpeg', 0.85));
        };
        img.onerror = () => reject(new Error('could not decode image'));
        img.src = reader.result; // data: URL — allowed by img-src
      };
      reader.readAsDataURL(file);
    });
  }

  async function onProfilePhotoPicked(e) {
    const file = e.target.files && e.target.files[0];
    e.target.value = ''; // allow re-picking the same file afterwards
    if (!file) return;
    if (!/^image\//.test(file.type)) {
      toast('Please choose an image file.');
      return;
    }
    try {
      pendingAvatar = await downscaleToDataUrl(file, 256);
      avatarBeforeRemove = undefined; // a fresh pick supersedes any removal snapshot
      renderProfilePreview();
    } catch {
      toast('Could not read that image.');
    }
  }

  async function saveProfileName(e) {
    e.preventDefault();
    const name = $('#profileNameInput').value.trim();
    if (!name) {
      // The server rejects an empty name, so don't fire a request that would
      // fail — say why instead of silently doing nothing.
      toast('Enter a name for your profile first.');
      return;
    }
    const body = { display_name: name };
    if (pendingAvatar !== undefined) body.avatar = pendingAvatar; // null or data URL
    try {
      state.profile = await api('/api/profile', { method: 'PUT', body });
      renderProfileChip();
      renderSettingsProfile();
      closeProfileModal();
      toast('Profile saved.');
    } catch (err) {
      toast('Could not save profile: ' + err.message);
    }
  }

  // ---- export my data (full JSON dump download) ----
  async function exportData() {
    try {
      const res = await fetch('/api/export');
      if (!res.ok) throw new Error(`Request failed (${res.status})`);
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = el('a', { href: url, download: 'tasks-export.json' });
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      toast('Export downloaded.');
    } catch (err) {
      toast('Export failed: ' + err.message);
    }
  }

  // ---- delete all data (type-to-confirm wipe) ----
  function openWipeModal() {
    $('#wipeConfirmInput').value = '';
    $('#wipeConfirmBtn').disabled = true;
    $('#wipeScrim').hidden = false;
    $('#wipeConfirmInput').focus();
  }

  function closeWipeModal() {
    $('#wipeScrim').hidden = true;
  }

  async function wipeAllData() {
    const btn = $('#wipeConfirmBtn');
    btn.disabled = true;
    try {
      const res = await fetch('/api/data', {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ confirm: 'DELETE' }),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => null);
        throw new Error(data && data.error ? data.error.message : `Request failed (${res.status})`);
      }
      closeWipeModal();
      toast('All data deleted.');
      // Everything is gone: reset client state and refresh from the server.
      state.selectedListId = null;
      state.expandedTaskId = null;
      state.labelFilterId = null;
      state.recurDraft = {};
      state.tasks = [];
      await loadProfile(); // back to the unset placeholder
      await loadLists();   // empty list
      await loadLabels();
      renderSidebar();
      renderTasks();
      renderSettingsProfile();
    } catch (err) {
      toast('Delete failed: ' + err.message);
      btn.disabled = $('#wipeConfirmInput').value !== 'DELETE';
    }
  }

  // ---- report a problem (opt-in: nothing is sent until the form is submitted) ----
  async function submitReport(e) {
    e.preventDefault();
    const what = $('#reportWhat').value.trim();
    if (!what) return; // required field; the browser also blocks empty submits
    const btn = $('#reportSubmitBtn');
    const note = $('#reportNote');
    btn.disabled = true;
    note.hidden = true;
    try {
      // Raw fetch (not api()): a 501 "not configured" gets its own mailto
      // fallback, and api() would collapse both into a plain Error.
      const res = await fetch('/api/report', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          what,
          steps: $('#reportSteps').value.trim(),
          contact: $('#reportContact').value.trim(),
        }),
      });
      if (res.status === 501) {
        showReportNote('Report delivery is not configured on this server — please email support@ezefamgroup.com instead.');
        return;
      }
      if (!res.ok) {
        const data = await res.json().catch(() => null);
        throw new Error(data && data.error ? data.error.message : `Request failed (${res.status})`);
      }
      $('#reportForm').reset();
      showReportNote('Thanks — your report was sent. It included a timestamp and your browser’s user-agent string.');
    } catch (err) {
      showReportNote('Could not send the report: ' + err.message + ' You can also email support@ezefamgroup.com.');
    } finally {
      btn.disabled = false;
    }
  }

  function showReportNote(text) {
    const note = $('#reportNote');
    note.textContent = text;
    note.hidden = false;
  }

  // ---- dashboard greeting + rotating quote ----
  // Time-of-day greeting plus a quote that rotates on each dashboard visit
  // and types itself out. renderView() clears the typing interval whenever
  // we leave the dashboard, so nothing keeps running in the background.
  // Reduced motion gets the full quote instantly.
  const DASH_QUOTES = [
    { text: 'The way to get started is to quit talking and begin doing.', by: 'Walt Disney' },
    { text: 'It always seems impossible until it’s done.', by: 'Nelson Mandela' },
    { text: 'Well begun is half done.', by: 'Greek proverb' },
    { text: 'You don’t have to see the whole staircase, just take the first step.', by: 'Marian Wright Edelman, recalling MLK' },
    { text: 'Action is the foundational key to all success.', by: 'Pablo Picasso' },
    { text: 'Focus on being productive instead of busy.', by: 'Tim Ferriss' },
  ];
  let dashQuoteIdx = 0;
  let dashTypeTimer = null;

  function greetingForHour(hour) {
    if (hour < 5) return 'Still up';
    if (hour < 12) return 'Good morning';
    if (hour < 17) return 'Good afternoon';
    if (hour < 21) return 'Good evening';
    return 'Good night';
  }

  function stopDashGreeting() {
    if (dashTypeTimer) {
      clearInterval(dashTypeTimer);
      dashTypeTimer = null;
    }
  }

  function startDashGreeting() {
    stopDashGreeting();
    const greetEl = $('#dashGreeting');
    const quoteEl = $('#dashQuote');
    if (!greetEl || !quoteEl) return;
    greetEl.textContent = greetingForHour(new Date().getHours());
    const quote = DASH_QUOTES[dashQuoteIdx % DASH_QUOTES.length];
    dashQuoteIdx = (dashQuoteIdx + 1) % DASH_QUOTES.length;
    const full = `“${quote.text}” — ${quote.by}`;
    if (reducedMotion.matches) {
      quoteEl.classList.remove('typing');
      quoteEl.textContent = full;
      return;
    }
    quoteEl.textContent = '';
    quoteEl.classList.add('typing');
    let i = 0;
    dashTypeTimer = setInterval(() => {
      i += 1;
      quoteEl.textContent = full.slice(0, i);
      if (i >= full.length) {
        stopDashGreeting();
        quoteEl.classList.remove('typing');
      }
    }, 26);
  }

  async function renderDashboard() {
    startDashGreeting();
    const stats = await api('/api/stats');
    renderStatCards(stats);
    renderPriorityRing(stats.open.byPriority);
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
      const value = el('div', { class: 'stat-value' }, '0');
      node.appendChild(value);
      node.appendChild(el('div', { class: 'stat-label' }, card.label));
      container.appendChild(node);
      animateValue((v) => { value.textContent = String(Math.round(v)); }, 0, card.value);
    }
  }

  // Dashboard donut: open tasks split by priority (P1/P2/P3/none). Colors
  // mirror .priority-pill / .cal-event.p-pX; segments are <circle> strokes
  // with dasharray/dashoffset, rotated -90° so P1 starts at 12 o'clock.
  function renderPriorityRing(byPriority) {
    const container = $('#prioRing');
    container.innerHTML = '';
    const bp = byPriority || { P1: 0, P2: 0, P3: 0, none: 0 };
    const counts = [
      { label: 'P1', cls: 'ring-p1', n: bp.P1 || 0 },
      { label: 'P2', cls: 'ring-p2', n: bp.P2 || 0 },
      { label: 'P3', cls: 'ring-p3', n: bp.P3 || 0 },
      { label: 'No priority', cls: 'ring-none', n: bp.none || 0 },
    ];
    const total = counts.reduce((sum, c) => sum + c.n, 0);

    const R = 48, CIRC = 2 * Math.PI * R;
    const svg = svgEl('svg', {
      class: 'prio-ring', viewBox: '0 0 120 120', role: 'img',
      'aria-label': 'Open tasks by priority: ' + counts.map((c) => `${c.label} ${c.n}`).join(', '),
    });
    const g = svgEl('g', { transform: 'rotate(-90 60 60)' });
    // Track doubles as the empty state: when total is 0 the full muted ring shows.
    g.appendChild(svgEl('circle', { class: 'prio-ring-track', cx: 60, cy: 60, r: R }));
    let offset = 0;
    for (const c of counts) {
      if (!c.n) continue;
      const len = (c.n / total) * CIRC;
      g.appendChild(svgEl('circle', {
        class: 'prio-ring-seg ' + c.cls, cx: 60, cy: 60, r: R,
        'stroke-dasharray': `${len} ${CIRC - len}`, 'stroke-dashoffset': -offset,
      }));
      offset += len;
    }
    svg.appendChild(g);
    const totalText = svgEl('text', {
      class: 'prio-ring-total', x: 60, y: 60,
      'text-anchor': 'middle', 'dominant-baseline': 'central',
    });
    totalText.textContent = '0';
    svg.appendChild(totalText);
    container.appendChild(svg);

    const legend = el('div', { class: 'prio-legend' });
    for (const c of counts) {
      const row = el('div', { class: 'prio-legend-row' });
      row.appendChild(el('span', { class: 'prio-legend-dot ' + c.cls }));
      row.appendChild(el('span', {}, c.label));
      row.appendChild(el('span', { class: 'prio-legend-count' }, String(c.n)));
      legend.appendChild(row);
    }
    container.appendChild(legend);

    animateValue((v) => { totalText.textContent = String(Math.round(v)); }, 0, total);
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
      const target = day.count ? Math.round((day.count / max) * 100) : 0;
      if (target) animateValue((v) => { bar.style.height = `${v}%`; }, 0, target);
      else bar.style.height = '';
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

  // ---- labels ----
  async function loadLabels() {
    try {
      state.labels = await api('/api/labels');
    } catch (err) {
      state.labels = [];
    }
  }

  function labelById(id) {
    return state.labels.find((l) => l.id === id);
  }

  // ---- focus view ----
  async function showFocus() {
    state.view = 'focus';
    renderView();
    renderSidebar();
    try {
      const tasks = await api('/api/focus');
      renderFocus(tasks);
    } catch (err) {
      toast('Could not load focus tasks: ' + err.message);
    }
  }

  function renderFocus(tasks) {
    const today = todayStr();
    const overdue = [];
    const dueToday = [];
    for (const task of tasks) {
      const dueHit = task.due && task.due < today;
      const dlHit = task.deadline && task.deadline < today;
      if (dueHit || dlHit) overdue.push(task);
      else dueToday.push(task);
    }
    $('#focusSub').textContent = overdue.length
      ? `${overdue.length} overdue · ${dueToday.length} due today`
      : (dueToday.length ? `${dueToday.length} due today` : 'Nothing due — you’re all clear');

    const overdueList = $('#focusOverdue');
    const todayList = $('#focusToday');
    overdueList.innerHTML = '';
    todayList.innerHTML = '';
    $('#focusOverdueGroup').hidden = overdue.length === 0;
    $('#focusTodayGroup').hidden = dueToday.length === 0;
    $('#focusEmpty').hidden = tasks.length > 0;

    for (const task of overdue) overdueList.appendChild(renderFocusRow(task, 'overdue'));
    for (const task of dueToday) todayList.appendChild(renderFocusRow(task, 'today'));
  }

  function renderFocusRow(task, kind) {
    const row = el('button', { class: 'focus-row', title: 'Open this task' });
    const dateHtml = task.due
      ? ICONS.calendar + '<span>' + formatDue(task.due) + '</span>'
      : (task.deadline ? ICONS.deadline + '<span>' + formatDue(task.deadline) + '</span>' : '');
    row.appendChild(el('span', {
      class: 'due-chip' + (kind === 'overdue' ? ' overdue' : ''),
      html: dateHtml,
    }));
    if (task.priority) {
      row.appendChild(el('span', { class: 'priority-pill ' + task.priority.toLowerCase() }, task.priority));
    }
    row.appendChild(el('span', { class: 'focus-title-text' }, task.title));
    row.appendChild(el('span', { class: 'upcoming-listname' }, task.listTitle));
    row.addEventListener('click', () => openTaskFromDashboard(task.listId, task.id));
    return row;
  }

  // ---- calendar view (Apple-style month grid) ----
  const MONTH_NAMES = ['January', 'February', 'March', 'April', 'May', 'June',
    'July', 'August', 'September', 'October', 'November', 'December'];

  async function showCalendar() {
    state.view = 'calendar';
    renderView();
    renderSidebar();
    if (state.calYear == null) {
      const now = new Date();
      state.calYear = now.getFullYear();
      state.calMonth = now.getMonth() + 1;
    }
    await loadCalendar();
  }

  async function loadCalendar() {
    try {
      const data = await api(`/api/calendar?year=${state.calYear}&month=${state.calMonth}`);
      state.calData = data;
      renderCalendar();
    } catch (err) {
      toast('Could not load calendar: ' + err.message);
    }
  }

  function calGo(delta) {
    let m = state.calMonth + delta;
    let y = state.calYear;
    if (m < 1) { m = 12; y -= 1; }
    if (m > 12) { m = 1; y += 1; }
    if (y < 1970 || y > 9999) return;
    state.calYear = y;
    state.calMonth = m;
    loadCalendar();
  }

  function calGoToday() {
    const now = new Date();
    state.calYear = now.getFullYear();
    state.calMonth = now.getMonth() + 1;
    loadCalendar();
  }

  function renderCalendar() {
    const data = state.calData;
    if (!data) return;
    $('#calTitle').textContent = `${MONTH_NAMES[data.month - 1]} ${data.year}`;

    // Weekday header (Sunday-first, matches the server grid)
    const weekdays = $('#calWeekdays');
    if (!weekdays.childNodes.length) {
      for (const name of ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']) {
        weekdays.appendChild(el('span', { class: 'cal-weekday' }, name));
      }
    }

    // Events grouped by ISO date
    const byDate = new Map();
    for (const ev of data.events) {
      if (!byDate.has(ev.date)) byDate.set(ev.date, []);
      byDate.get(ev.date).push(ev);
    }

    // Day cells: gridStart .. gridEnd, Sunday-first
    const grid = $('#calGrid');
    grid.innerHTML = '';
    const today = todayStr();
    const [gy, gm, gd] = data.gridStart.split('-').map(Number);
    const cursor = new Date(gy, gm - 1, gd);
    const totalDays = data.weeks * 7;
    for (let i = 0; i < totalDays; i++) {
      const y = cursor.getFullYear();
      const m = cursor.getMonth() + 1;
      const d = cursor.getDate();
      const dateStr = `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
      const inMonth = m === data.month && y === data.year;

      const cell = el('div', {
        class: 'cal-cell' + (inMonth ? '' : ' other-month') + (dateStr === today ? ' today' : ''),
        'data-date': dateStr,
      });
      cell.appendChild(el('span', { class: 'cal-daynum' }, String(d)));

      const dayEvents = byDate.get(dateStr) || [];
      const MAX_BARS = 3;
      for (const ev of dayEvents.slice(0, MAX_BARS)) {
        cell.appendChild(renderCalEvent(ev));
      }
      if (dayEvents.length > MAX_BARS) {
        const more = el('button', { class: 'cal-more', type: 'button' }, `+${dayEvents.length - MAX_BARS} more`);
        more.addEventListener('click', (e) => { e.stopPropagation(); openDayPanel(dateStr); });
        cell.appendChild(more);
      }
      cell.addEventListener('click', () => openDayPanel(dateStr));
      grid.appendChild(cell);
      cursor.setDate(cursor.getDate() + 1);
    }
    closeDayPanel();
  }

  function renderCalEvent(ev) {
    // Small list-color dot at the start of the bar (priority keeps the
    // left-border slot); omitted when the list has no color.
    const dot = ev.listColor ? el('span', { class: 'cal-event-dot label-' + ev.listColor }) : null;
    if (ev.kind === 'deadline') {
      const bar = el('button', {
        class: 'cal-event deadline', type: 'button',
        title: `⚑ Deadline: ${ev.title} (${ev.listTitle})`,
      }, [dot, '⚑ ' + ev.title]);
      bar.addEventListener('click', (e) => { e.stopPropagation(); openQuickView(ev); });
      return bar;
    }
    const ghost = ev.kind === 'ghost';
    const bar = el('button', {
      class: 'cal-event' + (ghost ? ' ghost' : '') + (ev.priority ? ' p-' + ev.priority.toLowerCase() : ''),
      type: 'button',
      title: (ghost ? '↻ Projected occurrence: ' : '') + `${ev.title} (${ev.listTitle})` + (ghost ? ' — read-only' : ''),
    }, [dot, (ghost ? '↻ ' : '') + ev.title]);
    bar.addEventListener('click', (e) => { e.stopPropagation(); openQuickView(ev); });
    return bar;
  }

  function openDayPanel(dateStr) {
    const data = state.calData;
    if (!data) return;
    const dayEvents = data.events.filter((ev) => ev.date === dateStr);
    if (!dayEvents.length) return;
    const [y, m, d] = dateStr.split('-').map(Number);
    $('#calDayPanelTitle').textContent =
      new Date(y, m - 1, d).toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric' });
    const list = $('#calDayPanelList');
    list.innerHTML = '';
    for (const ev of dayEvents) {
      const row = el('button', { class: 'cal-panel-row', type: 'button' });
      if (ev.kind === 'deadline') {
        row.appendChild(el('span', { class: 'cal-panel-kind' }, '⚑ deadline'));
      } else if (ev.kind === 'ghost') {
        row.appendChild(el('span', { class: 'cal-panel-kind ghost' }, '↻ repeats'));
      } else {
        row.appendChild(el('span', { class: 'cal-panel-kind' }, 'due'));
      }
      row.appendChild(el('span', { class: 'cal-panel-title' }, ev.title));
      row.appendChild(el('span', { class: 'upcoming-listname' }, ev.listTitle));
      row.addEventListener('click', () => {
        // The panel hides when closed, blurring the row — hand openQuickView
        // the day cell as the focus target instead. tabindex="-1" makes the
        // div programmatically focusable without joining the tab order.
        const cell = $('#calGrid').querySelector('.cal-cell[data-date="' + dateStr + '"]');
        if (cell) cell.setAttribute('tabindex', '-1');
        closeDayPanel();
        openQuickView(ev, cell);
      });
      list.appendChild(row);
    }
    $('#calDayPanel').hidden = false;
  }

  function closeDayPanel() {
    $('#calDayPanel').hidden = true;
  }

  // ---- calendar quick view ----
  let quickViewReturnFocus = null;  // element to refocus when the modal closes
  let quickViewReqId = 0;           // guards against a stale detail fetch
  let quickViewEv = null;           // calendar event currently shown
  let quickViewTask = null;         // augmented task from GET /api/tasks/:id

  function openQuickView(ev, returnTo) {
    // returnTo overrides activeElement: callers whose trigger disappears
    // (day-panel rows) pass an explicit element to refocus on close.
    quickViewReturnFocus = returnTo || document.activeElement;
    quickViewEv = ev;
    quickViewTask = null;
    renderQuickView(ev, null);
    $('#quickViewScrim').hidden = false;
    $('#quickViewCloseBtn').focus();
    // The event object already carries title/list/priority/labels; fetch the
    // full task to augment with notes, status and due/deadline details.
    const reqId = ++quickViewReqId;
    api(`/api/tasks/${ev.taskId}`).then((task) => {
      if (reqId !== quickViewReqId || $('#quickViewScrim').hidden) return; // stale or closed
      quickViewTask = task;
      renderQuickView(ev, task);
    }).catch(() => {
      if (reqId !== quickViewReqId || $('#quickViewScrim').hidden) return; // stale or closed
      // The task may be gone (e.g. deleted in another tab): swap the
      // placeholder for an explanation instead of spinning forever.
      const note = $('#quickViewBody .qv-loading');
      if (note) {
        note.classList.add('qv-error');
        note.textContent = 'Could not load details — the task may have been deleted.';
      }
    });
  }

  function closeQuickView() {
    $('#quickViewScrim').hidden = true;
    quickViewReqId++; // invalidate any in-flight detail fetch
    quickViewEv = null;
    quickViewTask = null;
    // Return focus to whatever opened the modal, if it is still on the page.
    const back = quickViewReturnFocus;
    quickViewReturnFocus = null;
    if (back && typeof back.focus === 'function' && document.contains(back)) back.focus();
  }

  function renderQuickView(ev, task) {
    const ghost = ev.kind === 'ghost';
    $('#quickViewTitle').textContent = ev.title;
    const body = $('#quickViewBody');
    body.innerHTML = '';

    // Meta row: list dot + name, priority pill, label chips.
    const meta = el('div', { class: 'qv-meta' });
    if (ev.listColor) meta.appendChild(el('span', { class: 'cal-event-dot label-' + ev.listColor }));
    meta.appendChild(el('span', { class: 'qv-list-name' }, ev.listTitle));
    const priority = (task && task.priority) || ev.priority;
    if (priority) {
      meta.appendChild(el('span', { class: 'priority-pill ' + priority.toLowerCase(), title: 'Priority ' + priority }, priority));
    }
    for (const label of ev.labels || []) {
      meta.appendChild(el('span', { class: 'label-chip label-' + label.color }, label.name));
    }
    body.appendChild(meta);

    // Date line: what the user clicked on the grid (due / deadline / projection).
    const kindWord = ev.kind === 'deadline' ? 'Deadline' : ghost ? 'Projected' : 'Due';
    body.appendChild(el('div', { class: 'qv-notes' }, `${kindWord} ${formatDue(ev.date)}`));

    if (!task) {
      body.appendChild(el('div', { class: 'qv-loading' }, 'Loading details…'));
    } else {
      if (task.notes) body.appendChild(el('div', { class: 'qv-notes' }, task.notes));
      if (ghost) {
        body.appendChild(el('div', { class: 'qv-ghost-note' },
          'This occurrence is projected from a recurring task — open it in the list to manage the series.'));
      }
    }

    // Footer actions: ghosts are read-only (no Complete), everything else gets it.
    const foot = $('#quickViewFoot');
    foot.innerHTML = '';
    if (!ghost) {
      const completeBtn = el('button', { class: 'manage-submit', type: 'button' }, 'Complete');
      completeBtn.addEventListener('click', async () => {
        // Calendar events only ever cover open tasks and carry everything
        // toggleComplete needs, so Complete works even while the detail fetch
        // is in flight — or after it failed.
        const target = quickViewTask || { id: ev.taskId, status: 'needsAction', recurring: ev.recurring };
        try {
          await toggleComplete(target);
        } catch (err) { toast(err.message); return; }
        closeQuickView();
        await loadCalendar(); // the completed task leaves the grid
      });
      foot.appendChild(completeBtn);
    }
    const openBtn = el('button', { class: 'text-btn', type: 'button' }, 'Open in list');
    openBtn.addEventListener('click', () => {
      const target = quickViewEv;
      closeQuickView();
      if (target) openTaskFromDashboard(target.listId, target.taskId);
    });
    foot.appendChild(openBtn);
  }

  // ---- ICS subscription ----
  function setupFeedUrl() {
    const url = `${location.origin}/calendar.ics`;
    $('#calFeedUrl').textContent = url;
    $('#calFeedCopyBtn').addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(url);
        toast('Feed URL copied');
      } catch (err) {
        // Fallback for non-secure contexts / older browsers
        const ta = el('textarea');
        ta.value = url;
        document.body.appendChild(ta);
        ta.select();
        document.execCommand('copy');
        ta.remove();
        toast('Feed URL copied');
      }
    });
  }

  // ---- sidebar rendering ----
  function renderSidebar() {
    const container = $('#listItems');
    container.innerHTML = '';
    for (const list of state.lists) {
      const item = el('div', { class: 'list-item' + (list.id === state.selectedListId && state.view === 'list' ? ' active' : '') });
      item.dataset.id = list.id;
      if (state.rail) item.title = list.title; // the rail hides the name; keep it reachable as a tooltip

      // Accent dot before the name, only when the list has a color. It is
      // absolutely positioned inside the row's left padding, so colored and
      // uncolored rows keep their text alignment. In the rail the dot is the
      // row's only mark, so uncolored lists get a hollow fallback instead.
      if (list.color) item.appendChild(el('span', { class: 'list-dot label-' + list.color }));
      else if (state.rail) item.appendChild(el('span', { class: 'list-dot rail-fallback' }));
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
      // Reordering is disabled while a label filter is active: the flat
      // positions would be rewritten from a partial view.
      if (!state.labelFilterId) makeDraggable(item, 'list', list.id, null);
      container.appendChild(item);
    }
    renderLabelItems();
  }

  function renderLabelItems() {
    const container = $('#labelItems');
    container.innerHTML = '';
    for (const label of state.labels) {
      const item = el('div', { class: 'list-item label-item' + (label.id === state.labelFilterId ? ' active' : '') });
      item.dataset.id = label.id;
      item.appendChild(el('span', { class: 'label-dot label-' + label.color }));
      item.appendChild(el('span', { class: 'list-name' }, label.name));
      item.title = label.id === state.labelFilterId ? 'Clear filter' : `Filter this list by “${label.name}”`;
      item.addEventListener('click', () => toggleLabelFilter(label.id));
      container.appendChild(item);
    }
  }

  function toggleLabelFilter(id) {
    if (state.selectedListId == null) return; // no list selected — nothing to filter
    state.labelFilterId = state.labelFilterId === id ? null : id;
    state.view = 'list';
    state.expandedTaskId = null;
    renderView();
    renderSidebar();
    renderTasks();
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

  // ---- inline task title editing ----
  // Renaming is deliberate: long-press the row title or hit the pencil
  // button. While an inline title input is open, row clicks must not toggle
  // the detail editor (the pointerup after a long-press would otherwise).
  let titleEditActive = false;

  function attachTitleLongPress(titleEl, task) {
    let timer = null;
    titleEl.addEventListener('pointerdown', (e) => {
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      timer = setTimeout(() => { timer = null; startTitleEdit(titleEl, task); }, 500);
    });
    const cancel = () => { if (timer) { clearTimeout(timer); timer = null; } };
    titleEl.addEventListener('pointerup', cancel);
    titleEl.addEventListener('pointerleave', cancel);
    titleEl.addEventListener('pointercancel', cancel);
  }

  function startTitleEdit(titleEl, task) {
    if (!titleEl.isConnected || titleEl.dataset.editing) return;
    titleEl.dataset.editing = '1';
    titleEditActive = true;
    const input = el('input', { class: 'task-title-input', value: task.title, maxlength: '2000' });
    titleEl.replaceWith(input);
    input.focus();
    input.select();

    let settled = false;
    const finish = async (save) => {
      if (settled) return;
      settled = true;
      titleEditActive = false;
      const title = input.value.trim();
      if (save && title && title !== task.title) {
        await saveField(task, 'title', title); // PATCHes, then re-renders
        return;
      }
      renderTasks(); // no change: restore the plain title
    };
    input.addEventListener('blur', () => finish(true));
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') { e.preventDefault(); input.blur(); }
      if (e.key === 'Escape') { finish(false); }
    });
  }

  // ---- manage modal: task lists + labels ----
  let manageNewListColor = null;       // null = no color
  let manageNewLabelColor = LABEL_COLORS[0];
  let manageRenameActive = false;      // blocks modal-level Escape during inline rename
  let manageReturnFocus = null;        // element to refocus when the modal closes

  function openManageModal(tab) {
    manageReturnFocus = document.activeElement;
    state.manageTab = tab === 'labels' ? 'labels' : 'lists';
    manageNewListColor = null;
    manageNewLabelColor = LABEL_COLORS[0];
    $('#newListTitle').value = '';
    $('#newLabelName').value = '';
    drawCreateListDots();
    drawCreateLabelDots();
    switchManageTab();
    renderManageLists();
    renderManageLabels();
    $('#manageScrim').hidden = false;
    (state.manageTab === 'labels' ? $('#newLabelName') : $('#newListTitle')).focus();
  }

  function closeManageModal() {
    $('#manageScrim').hidden = true;
    // Return focus to whatever opened the modal, so keyboard users land back
    // where they were instead of at the top of the document.
    const back = manageReturnFocus;
    manageReturnFocus = null;
    if (back && typeof back.focus === 'function' && document.contains(back)) back.focus();
  }

  // Focus trap: while a modal scrim is open, Tab / Shift+Tab cycle through
  // its visible focusable elements instead of escaping to the page behind.
  // The manage and quick-view scrims are mutually exclusive (each blocks
  // background clicks), so checking manage first is enough.
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Tab') return;
    const scrim = !$('#manageScrim').hidden ? $('#manageScrim')
      : !$('#quickViewScrim').hidden ? $('#quickViewScrim') : null;
    if (!scrim) return;
    const focusables = Array.prototype.filter.call(
      scrim.querySelectorAll('button, input, textarea, select, [tabindex]:not([tabindex="-1"])'),
      (n) => !n.disabled && n.offsetParent !== null
    );
    if (!focusables.length) return;
    const first = focusables[0];
    const last = focusables[focusables.length - 1];
    if (e.shiftKey && document.activeElement === first) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && document.activeElement === last) {
      e.preventDefault();
      first.focus();
    }
  });

  function switchManageTab() {
    const lists = state.manageTab === 'lists';
    $('#tabListsBtn').classList.toggle('on', lists);
    $('#tabLabelsBtn').classList.toggle('on', !lists);
    $('#tabListsBtn').setAttribute('aria-selected', String(lists));
    $('#tabLabelsBtn').setAttribute('aria-selected', String(!lists));
    $('#paneLists').hidden = !lists;
    $('#paneLabels').hidden = lists;
  }

  function drawCreateListDots() {
    buildColorDots($('#newListColorDots'), [null, ...LABEL_COLORS], () => manageNewListColor, (c) => {
      manageNewListColor = c;
      drawCreateListDots();
    });
  }

  function drawCreateLabelDots() {
    buildColorDots($('#newLabelColorDots'), LABEL_COLORS, () => manageNewLabelColor, (c) => {
      manageNewLabelColor = c;
      drawCreateLabelDots();
    });
  }

  // Renders a row of color-dot radio buttons. `colors` may include null
  // ("no color", lists only); the selected dot gets the .sel class.
  function buildColorDots(container, colors, getSel, onPick) {
    container.innerHTML = '';
    for (const color of colors) {
      const dot = el('button', {
        type: 'button',
        class: (color ? 'color-dot label-' + color : 'color-dot color-none') + (getSel() === color ? ' sel' : ''),
        title: color || 'No color',
        'aria-label': color ? `${color} color` : 'No color',
      });
      dot.addEventListener('click', () => onPick(color));
      container.appendChild(dot);
    }
  }

  // One row in a manage pane: name (click to rename), inline recolor dots,
  // delete. opts: { name, color, allowNone, maxlength, rerender,
  //                 onRename(title), onColor(color|null), onDelete() }
  function manageRow(opts) {
    const row = el('div', { class: 'manage-row' });

    const name = el('span', { class: 'manage-row-name', title: 'Click to rename' }, opts.name);
    name.addEventListener('click', () => startManageRename(name, opts));
    row.appendChild(name);

    const dots = el('span', { class: 'manage-row-dots' });
    buildColorDots(dots, opts.allowNone ? [null, ...LABEL_COLORS] : LABEL_COLORS, () => opts.color, async (c) => {
      if (c === opts.color) return;
      try { await opts.onColor(c); } catch (err) { toast(err.message); }
      opts.rerender(); // refresh the .sel ring to match the saved color
    });
    row.appendChild(dots);

    row.appendChild(iconButton(ICONS.trash, 'Delete', async (e) => {
      e.stopPropagation();
      try { await opts.onDelete(); } catch (err) { toast(err.message); }
    }));
    return row;
  }

  // Inline rename inside a manage row — same commit-on-blur pattern as
  // startRenameList, with a guard so the modal's Escape handler leaves
  // an in-flight rename alone.
  function startManageRename(nameEl, opts) {
    if (nameEl.dataset.editing) return;
    nameEl.dataset.editing = '1';
    manageRenameActive = true;
    const input = el('input', { class: 'manage-rename-input', value: opts.name, maxlength: String(opts.maxlength || 80) });
    nameEl.replaceWith(input);
    input.focus();
    input.select();

    let settled = false;
    const finish = async (save) => {
      if (settled) return;
      settled = true;
      manageRenameActive = false;
      const v = input.value.trim();
      if (save && v && v !== opts.name) {
        try { await opts.onRename(v); } catch (err) { toast(err.message); }
      }
      opts.rerender();
    };
    input.addEventListener('blur', () => finish(true));
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') { e.preventDefault(); input.blur(); }
      if (e.key === 'Escape') { e.stopPropagation(); finish(false); }
    });
  }

  function renderManageLists() {
    const container = $('#manageListItems');
    container.innerHTML = '';
    for (const list of state.lists) {
      container.appendChild(manageRow({
        name: list.title,
        color: list.color ?? null,
        allowNone: true,
        maxlength: 80,
        rerender: renderManageLists,
        onRename: async (title) => {
          await api(`/api/tasklists/${list.id}`, { method: 'PATCH', body: { title } });
          await loadLists();
        },
        onColor: async (color) => {
          await api(`/api/tasklists/${list.id}`, { method: 'PATCH', body: { color } });
          await loadLists();
        },
        onDelete: async () => {
          await deleteList(list);
          renderManageLists();
        },
      }));
    }
  }

  function renderManageLabels() {
    const container = $('#manageLabelItems');
    container.innerHTML = '';
    for (const label of state.labels) {
      container.appendChild(manageRow({
        name: label.name,
        color: label.color,
        allowNone: false,
        maxlength: 40,
        rerender: renderManageLabels,
        onRename: async (name) => {
          await api(`/api/labels/${label.id}`, { method: 'PATCH', body: { name } });
          await afterLabelChange();
        },
        onColor: async (color) => {
          await api(`/api/labels/${label.id}`, { method: 'PATCH', body: { color } });
          await afterLabelChange();
        },
        onDelete: async () => {
          const ok = confirm(`Delete the label "${label.name}"? It will be removed from every task that uses it. This cannot be undone.`);
          if (!ok) return;
          await api(`/api/labels/${label.id}`, { method: 'DELETE' });
          if (state.labelFilterId === label.id) state.labelFilterId = null;
          await afterLabelChange();
        },
      }));
    }
  }

  // After any label mutation: refresh sidebar, the current list's task
  // chips, and the modal pane.
  async function afterLabelChange() {
    await loadLabels();
    renderSidebar();
    await loadTasks();
    renderManageLabels();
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

    // Label filter (list view only): keep top-level tasks that carry the
    // selected label; subtasks ride along with their (visible) parent.
    const filterActive = state.view === 'list' && state.labelFilterId != null;
    let topLevel = state.tasks.filter((t) => t.parentId == null);
    if (filterActive) {
      topLevel = topLevel.filter((t) => (t.labels || []).some((l) => l.id === state.labelFilterId));
    }
    const open = topLevel.filter((t) => t.status !== 'completed');
    const completed = topLevel.filter((t) => t.status === 'completed');

    renderFilterBar(filterActive);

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

    // Empty state: either the list is empty, or the label filter matched
    // nothing (different copy for each).
    const filteredOut = filterActive && state.tasks.length > 0 && open.length + completed.length === 0;
    const empty = state.tasks.length === 0 || filteredOut;
    $('#emptyState').hidden = !empty;
    if (filteredOut) {
      $('#emptyState .empty-title').textContent = 'No tasks match this label';
      $('#emptyState .empty-sub').textContent = 'Click the label in the sidebar again to clear the filter.';
    } else if (state.tasks.length === 0) {
      $('#emptyState .empty-title').textContent = 'You have no tasks';
      $('#emptyState .empty-sub').textContent = 'Add your first task below.';
    }

    // "Clear completed" would wipe completed tasks outside the filter too,
    // so hide it while filtering.
    $('#clearCompletedBtn').style.visibility = hasCompleted && !filterActive ? 'visible' : 'hidden';
  }

  function renderFilterBar(active) {
    const bar = $('#labelFilterBar');
    bar.innerHTML = '';
    const label = active ? labelById(state.labelFilterId) : null;
    bar.hidden = !label;
    if (!label) return;
    bar.appendChild(el('span', { class: 'filter-bar-text' }, 'Filtered by'));
    bar.appendChild(el('span', { class: 'label-chip on label-' + label.color }, label.name));
    const clearBtn = el('button', { class: 'filter-clear', title: 'Clear label filter' }, 'Clear');
    clearBtn.addEventListener('click', () => toggleLabelFilter(state.labelFilterId));
    bar.appendChild(clearBtn);
  }

  function buildMeta(task) {
    const meta = el('div', { class: 'task-meta' });
    if (task.priority) {
      meta.appendChild(el('span', { class: 'priority-pill ' + task.priority.toLowerCase(), title: 'Priority ' + task.priority }, task.priority));
    }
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
    for (const label of task.labels || []) {
      meta.appendChild(el('span', {
        class: 'label-chip label-' + label.color,
        title: 'Label: ' + label.name,
      }, label.name));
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
    const titleEl = el('div', { class: 'task-title', title: 'Long-press to rename' }, task.title);
    attachTitleLongPress(titleEl, task);
    main.appendChild(titleEl);
    main.appendChild(buildMeta(task));

    const editBtn = el('button', { class: 'edit-title-btn', title: 'Rename task', html: ICONS.pencil });
    editBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      startTitleEdit(titleEl, task);
    });

    const caret = el('button', { class: 'expand-caret', title: 'Details', html: '<svg class="icon" viewBox="0 0 24 24"><path d="M16.59 8.59L12 13.17 7.41 8.59 6 10l6 6 6-6z"/></svg>' });

    row.append(checkbox, main, editBtn, caret);
    row.addEventListener('click', () => { if (titleEditActive) return; toggleExpand(task.id); });
    // No drag-reorder while a label filter is active (partial view): the
    // reorder endpoint assigns flat positions, so hidden tasks sitting
    // between source and target would be silently rewritten.
    if (!state.labelFilterId) makeDraggable(row, 'task', task.id, canDropTask);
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
    // No drag-reorder while a label filter is active (partial view).
    if (!state.labelFilterId) makeDraggable(row, 'task', task.id, canDropTask);
    wrapper.appendChild(row);

    if (state.expandedTaskId === task.id) {
      wrapper.appendChild(renderDetail(task, true));
    }
    return wrapper;
  }

  // ---- drag-to-reorder ----
  // HTML5 drag-and-drop: sidebar lists reorder via /api/tasklists/reorder;
  // tasks reorder via /api/tasks/reorder, which assigns flat positions — so
  // subtasks always ride along directly after their parent in the ids array.
  const drag = { kind: null, id: null };

  function taskById(id) {
    return state.tasks.find((t) => t.id === id);
  }

  function canDropTask(fromId, toId) {
    const a = taskById(fromId);
    const b = taskById(toId);
    if (!a || !b) return false;
    // Top-level tasks may only be rearranged within their status section;
    // subtasks only within their own parent.
    if (a.parentId == null && b.parentId == null) return a.status === b.status;
    return a.parentId != null && a.parentId === b.parentId;
  }

  function makeDraggable(node, kind, id, canDrop) {
    node.draggable = true;
    node.addEventListener('dragstart', (e) => {
      drag.kind = kind;
      drag.id = id;
      node.classList.add('dragging');
      e.dataTransfer.effectAllowed = 'move';
      try { e.dataTransfer.setData('text/plain', String(id)); } catch (_) { /* older browsers */ }
    });
    node.addEventListener('dragend', () => {
      drag.kind = null;
      drag.id = null;
      clearDragMarks();
    });
    node.addEventListener('dragover', (e) => {
      if (!drag.kind || drag.kind !== kind || drag.id === id) return;
      if (canDrop && !canDrop(drag.id, id)) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = 'move';
      const rect = node.getBoundingClientRect();
      const before = e.clientY < rect.top + rect.height / 2;
      node.classList.toggle('drop-before', before);
      node.classList.toggle('drop-after', !before);
    });
    node.addEventListener('dragleave', () => node.classList.remove('drop-before', 'drop-after'));
    node.addEventListener('drop', (e) => {
      if (!drag.kind || drag.kind !== kind || drag.id === id) return;
      if (canDrop && !canDrop(drag.id, id)) return;
      e.preventDefault();
      const rect = node.getBoundingClientRect();
      const before = e.clientY < rect.top + rect.height / 2;
      const fromId = drag.id;
      const toId = id;
      drag.kind = null;
      clearDragMarks();
      if (kind === 'task') reorderTaskDrop(fromId, toId, before);
      else reorderListDrop(fromId, toId, before);
    });
  }

  function clearDragMarks() {
    for (const node of document.querySelectorAll('.dragging, .drop-before, .drop-after')) {
      node.classList.remove('dragging', 'drop-before', 'drop-after');
    }
  }

  // Move value `from` next to value `to` inside an array of ids.
  function moveValue(arr, from, to, before) {
    const fromIdx = arr.indexOf(from);
    if (fromIdx === -1) return;
    const [item] = arr.splice(fromIdx, 1);
    const toIdx = arr.indexOf(to);
    if (toIdx === -1) return;
    arr.splice(before ? toIdx : toIdx + 1, 0, item);
  }

  async function reorderTaskDrop(fromId, toId, before) {
    const from = taskById(fromId);
    if (!from) return;
    const byPosition = (a, b) => a.position - b.position || a.id - b.id;
    const childIds = (id) => childrenOf(id).map((c) => c.id);
    let flat;
    if (from.parentId == null) {
      const order = state.tasks
        .filter((t) => t.parentId == null && t.status === from.status)
        .sort(byPosition)
        .map((t) => t.id);
      moveValue(order, fromId, toId, before);
      flat = order.flatMap((id) => [id, ...childIds(id)]);
    } else {
      const kids = childIds(from.parentId);
      moveValue(kids, fromId, toId, before);
      const tops = state.tasks.filter((t) => t.parentId == null).sort(byPosition).map((t) => t.id);
      flat = tops.flatMap((id) => [id, ...(id === from.parentId ? kids : childIds(id))]);
    }
    try {
      await api('/api/tasks/reorder', { method: 'POST', body: { ids: flat } });
      await loadTasks();
    } catch (err) {
      toast('Reorder failed: ' + err.message);
    }
  }

  async function reorderListDrop(fromId, toId, before) {
    const ids = state.lists.map((l) => l.id);
    moveValue(ids, fromId, toId, before);
    try {
      await api('/api/tasklists/reorder', { method: 'POST', body: { ids } });
      await loadLists();
    } catch (err) {
      toast('Reorder failed: ' + err.message);
    }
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
          title: WEEKDAY_FULL[code],
          'aria-label': WEEKDAY_FULL[code],
          'aria-pressed': on ? 'true' : 'false',
        }, WEEKDAY_SINGLE[code]);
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

  // ---- priority + labels (detail editor) ----
  async function setPriority(task, value) {
    if (task.priority === value) return;
    try {
      const updated = await api(`/api/tasks/${task.id}`, { method: 'PATCH', body: { priority: value } });
      Object.assign(task, updated);
      flashSaved(task.id);
      renderTasks();
    } catch (err) {
      alert(err.message);
    }
  }

  async function toggleLabel(task, label) {
    const ids = (task.labels || []).map((l) => l.id);
    const next = ids.includes(label.id) ? ids.filter((i) => i !== label.id) : [...ids, label.id];
    try {
      const updated = await api(`/api/tasks/${task.id}`, { method: 'PATCH', body: { labelIds: next } });
      Object.assign(task, updated);
      flashSaved(task.id);
      renderTasks();
    } catch (err) {
      alert(err.message);
    }
  }

  function renderPriorityLabels(task) {
    const wrap = el('div', { class: 'detail-priority-labels' });

    // Priority pills P1–P3; clicking the active one clears it
    const prioRow = el('div', { class: 'priority-row' });
    prioRow.appendChild(el('span', { class: 'prio-text' }, 'Priority'));
    for (const p of ['P1', 'P2', 'P3']) {
      const pill = el('button', {
        class: 'priority-pill selectable ' + p.toLowerCase() + (task.priority === p ? ' on' : ''),
        type: 'button',
        title: task.priority === p ? 'Clear priority' : 'Set ' + p,
      }, p);
      pill.addEventListener('click', () => setPriority(task, task.priority === p ? null : p));
      prioRow.appendChild(pill);
    }
    wrap.appendChild(prioRow);

    // Label chips (toggle membership)
    if (state.labels.length) {
      const labelRow = el('div', { class: 'label-row' });
      labelRow.appendChild(el('span', { class: 'prio-text' }, 'Labels'));
      const current = new Set((task.labels || []).map((l) => l.id));
      for (const label of state.labels) {
        const on = current.has(label.id);
        const chip = el('button', {
          class: 'label-chip label-' + label.color + (on ? ' on' : ''),
          type: 'button',
          title: on ? 'Remove label' : 'Add label',
        }, label.name);
        chip.addEventListener('click', () => toggleLabel(task, label));
        labelRow.appendChild(chip);
      }
      wrap.appendChild(labelRow);
    }
    return wrap;
  }

  function renderDetail(task, isSubtask = false) {
    const detail = el('div', { class: 'task-detail' });
    const fields = DETAIL_FIELDS.filter((f) => f !== 'recurring' || !isSubtask);
    const revealedCount = Math.min(state.revealed[task.id] || 0, fields.length);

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

    // Priority + labels (always visible, compact)
    detail.appendChild(renderPriorityLabels(task));

    // Actions
    const actions = el('div', { class: 'detail-actions' });
    const delBtn = el('button', { class: 'delete-task-btn', html: ICONS.trash + ' Delete task' });
    delBtn.addEventListener('click', () => deleteTask(task));
    actions.appendChild(delBtn);
    if (!isSubtask) {
      const icsLink = el('a', {
        class: 'ics-export-btn',
        href: `/api/tasks/${task.id}.ics`,
        download: `task-${task.id}.ics`,
        title: 'Download this task as an .ics file',
      }, 'Export .ics');
      actions.appendChild(icsLink);
    }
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
    $('#newListBtn').addEventListener('click', () => openManageModal('lists'));
    $('#manageLabelsBtn').addEventListener('click', () => openManageModal('labels'));
    $('#tabListsBtn').addEventListener('click', () => { state.manageTab = 'lists'; switchManageTab(); });
    $('#tabLabelsBtn').addEventListener('click', () => { state.manageTab = 'labels'; switchManageTab(); });
    $('#manageCloseBtn').addEventListener('click', closeManageModal);
    $('#manageScrim').addEventListener('click', (e) => {
      if (e.target === e.currentTarget) closeManageModal();
    });
    $('#quickViewCloseBtn').addEventListener('click', closeQuickView);
    $('#quickViewScrim').addEventListener('click', (e) => {
      if (e.target === e.currentTarget) closeQuickView();
    });
    $('#createListForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      const title = $('#newListTitle').value.trim();
      if (!title) return;
      try {
        const list = await api('/api/tasklists', { method: 'POST', body: { title, color: manageNewListColor } });
        await loadLists();
        closeManageModal();
        await selectList(list.id);
      } catch (err) { toast(err.message); }
    });
    $('#createLabelForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      const name = $('#newLabelName').value.trim();
      if (!name) return;
      try {
        await api('/api/labels', { method: 'POST', body: { name, color: manageNewLabelColor } });
        $('#newLabelName').value = '';
        await loadLabels();
        renderSidebar();
        renderManageLabels();
        $('#newLabelName').focus();
      } catch (err) { toast(err.message); }
    });
    document.addEventListener('keydown', (e) => {
      if (e.key !== 'Escape' || $('#manageScrim').hidden) return;
      if (manageRenameActive) return; // an inline rename handles its own Escape
      closeManageModal();
    });
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && !$('#quickViewScrim').hidden) closeQuickView();
    });
    $('#dashboardBtn').addEventListener('click', showDashboard);
    $('#focusBtn').addEventListener('click', showFocus);
    $('#calendarBtn').addEventListener('click', showCalendar);

    // --- Phase 7: profile chip, settings, export/wipe/report ---
    $('#profileChip').addEventListener('click', (e) => {
      e.stopPropagation();
      if ($('#chipMenu').hidden) openChipMenu();
      else closeChipMenu();
    });
    $('#chipProfileBtn').addEventListener('click', openProfileModal);
    $('#chipSettingsBtn').addEventListener('click', showSettings);
    $('#chipMenu').addEventListener('click', (e) => {
      // Menu items (including the privacy-policy link) dismiss the popover.
      if (e.target.closest('.chip-menu-item')) closeChipMenu();
    });
    // Click anywhere else dismisses the chip menu.
    document.addEventListener('click', (e) => {
      if ($('#chipMenu').hidden) return;
      const t = e.target;
      if (t instanceof Element && (t.closest('#chipMenu') || t.closest('#profileChip'))) return;
      closeChipMenu();
    });
    $('#editProfileBtn').addEventListener('click', openProfileModal);
    $('#profileCloseBtn').addEventListener('click', closeProfileModal);
    $('#profileScrim').addEventListener('click', (e) => {
      if (e.target === e.currentTarget) closeProfileModal();
    });
    $('#profileForm').addEventListener('submit', saveProfileName);
    $('#profilePhotoBtn').addEventListener('click', () => $('#profilePhotoInput').click());
    $('#profilePhotoInput').addEventListener('change', onProfilePhotoPicked);
    $('#profilePhotoRemoveBtn').addEventListener('click', () => {
      avatarBeforeRemove = pendingAvatar; // remember what we're removing
      pendingAvatar = null;
      renderProfilePreview();
    });
    $('#profilePhotoUndoBtn').addEventListener('click', () => {
      pendingAvatar = avatarBeforeRemove;
      avatarBeforeRemove = undefined;
      renderProfilePreview();
    });
    // Live initials in the preview while typing — only when initials are
    // what's shown (no photo), including the removed-but-unsaved state.
    // Skipping the re-render while a photo is shown also avoids rebuilding
    // the <img> and re-fetching the avatar on every keystroke.
    $('#profileNameInput').addEventListener('input', () => {
      const photoShown = typeof pendingAvatar === 'string'
        || (pendingAvatar === undefined && state.profile.has_avatar);
      if (!photoShown) renderProfilePreview();
    });
    $('#exportDataBtn').addEventListener('click', exportData);
    $('#wipeDataBtn').addEventListener('click', openWipeModal);
    $('#wipeCloseBtn').addEventListener('click', closeWipeModal);
    $('#wipeCancelBtn').addEventListener('click', closeWipeModal);
    $('#wipeScrim').addEventListener('click', (e) => {
      if (e.target === e.currentTarget) closeWipeModal();
    });
    $('#wipeConfirmInput').addEventListener('input', () => {
      $('#wipeConfirmBtn').disabled = $('#wipeConfirmInput').value !== 'DELETE';
    });
    $('#wipeConfirmBtn').addEventListener('click', wipeAllData);
    $('#reportForm').addEventListener('submit', submitReport);
    document.addEventListener('keydown', (e) => {
      if (e.key !== 'Escape') return;
      if (!$('#chipMenu').hidden) { closeChipMenu(); return; }
      if (!$('#wipeScrim').hidden) { closeWipeModal(); return; }
      if (!$('#profileScrim').hidden) closeProfileModal();
    });

    $('#clearCompletedBtn').addEventListener('click', clearCompleted);
    $('#calPrevBtn').addEventListener('click', () => calGo(-1));
    $('#calNextBtn').addEventListener('click', () => calGo(1));
    $('#calTodayBtn').addEventListener('click', calGoToday);
    $('#calDayPanelClose').addEventListener('click', closeDayPanel);
    $('#themeToggleBtn').addEventListener('click', () => {
      applyTheme(document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark');
    });

    $('#completedToggle').addEventListener('click', () => {
      state.showCompleted = !state.showCompleted;
      renderTasks();
    });

    // Sidebar toggle: on desktop it collapses to an icon rail, on mobile the
    // sidebar slides in over a scrim.
    const sidebar = $('#sidebar');
    const scrim = $('#sidebarScrim');
    $('#menuBtn').addEventListener('click', () => {
      if (window.innerWidth > 768) {
        state.rail = !state.rail;
        sidebar.classList.toggle('rail', state.rail);
        $('#menuBtn').title = state.rail ? 'Expand task lists' : 'Show task lists';
        renderSidebar(); // redraw rows so uncolored lists get their rail fallback mark
        return;
      }
      const open = sidebar.classList.toggle('open');
      scrim.classList.toggle('show', open);
    });
    // Crossing back to mobile width must not leave a stranded rail state.
    window.addEventListener('resize', () => {
      if (window.innerWidth <= 768 && state.rail) {
        state.rail = false;
        sidebar.classList.remove('rail');
        renderSidebar();
      }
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
      if (t.closest('.modal-scrim')) return; // manage modal is on top; don't touch the list behind it
      if (t.closest('#chipMenu') || t.closest('.sidebar-footer')) return; // profile chip UI
      if (t.closest('.task') || t.closest('.toast')) return;
      if (t.matches('input[type="date"]') || t.closest('.detail-field')) return;
      state.expandedTaskId = null;
      renderTasks();
    });
  }

  // ---- boot ----
  async function init() {
    bindEvents();
    setupFeedUrl();
    loadProfile().catch(() => {}); // chip falls back to the placeholder on failure
    try {
      await loadLists();
      await loadLabels();
      renderSidebar(); // loadLists() rendered before labels existed; redraw with them
      await loadTasks();
      renderView();
    } catch (err) {
      alert('Could not load tasks: ' + err.message);
    }
  }

  document.addEventListener('DOMContentLoaded', init);
})();
