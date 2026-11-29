// RingHer Home: recent projects, all projects, search, sort, rename, delete, drop to create.
// Plain ES module, no build step. Bridge API: electron/preload.cjs.

const bridge = typeof window !== 'undefined' ? window.ringFitter : undefined;
const hasBridge = !!(bridge && typeof bridge.listProjects === 'function');

const PHOTO_EXT = /\.(png|jpe?g|webp|heic)$/i;
const RECENT_COUNT = 4;
const MIN_RATIO = 4 / 3;
const MAX_RATIO = 16 / 9;

const $ = (id) => document.getElementById(id);
const el = {
  search: $('search'),
  sort: $('sort'),
  newBtn: $('new-project'),
  renderAllBtn: $('render-all'),
  summary: $('render-summary'),
  summaryLine: $('render-summary-line'),
  summaryList: $('render-summary-list'),
  summaryClose: $('render-summary-close'),
  emptyNew: $('empty-new'),
  error: $('error'),
  note: $('note'),
  skeleton: $('skeleton'),
  recentSection: $('recent-section'),
  recentGrid: $('recent-grid'),
  allSection: $('all-section'),
  allGrid: $('all-grid'),
  allCount: $('all-count'),
  noResults: $('no-results'),
  empty: $('empty'),
  menu: $('menu'),
  backdrop: $('dialog-backdrop'),
  dialogTitle: $('dialog-title'),
  dialogCancel: $('dialog-cancel'),
  dialogConfirm: $('dialog-confirm'),
  dropOverlay: $('drop-overlay'),
};

const state = {
  projects: [],
  loaded: false,
  query: '',
  sort: 'updated',
  requestId: 0,
  renamingId: null,
  menu: null, // { id, card }
  dialog: null, // { id, resolve }
};

const SORT_KEY = 'ringFitter.home.sort';
try {
  const saved = localStorage.getItem(SORT_KEY);
  if (saved && ['updated', 'name', 'created'].includes(saved)) state.sort = saved;
} catch { /* storage not available */ }
el.sort.value = state.sort;

/* ---------- helpers ---------- */

function toMs(value) {
  if (value == null) return 0;
  if (typeof value === 'number') return value < 1e11 ? value * 1000 : value;
  if (value instanceof Date) return value.getTime();
  const n = Number(value);
  if (!Number.isNaN(n) && String(value).trim() !== '') return n < 1e11 ? n * 1000 : n;
  const t = Date.parse(value);
  return Number.isNaN(t) ? 0 : t;
}

function relativeTime(ms) {
  if (!ms) return 'Edited a while ago';
  const diff = Date.now() - ms;
  const sec = Math.round(diff / 1000);
  if (sec < 45) return 'Edited just now';
  const min = Math.round(sec / 60);
  if (min < 60) return `Edited ${min} min ago`;
  const hr = Math.round(min / 60);
  if (hr < 24) return `Edited ${hr} ${hr === 1 ? 'hour' : 'hours'} ago`;
  const day = Math.round(hr / 24);
  if (day === 1) return 'Edited yesterday';
  if (day < 7) return `Edited ${day} days ago`;
  const date = new Date(ms);
  const sameYear = date.getFullYear() === new Date().getFullYear();
  return 'Edited ' + date.toLocaleDateString(undefined, sameYear
    ? { month: 'short', day: 'numeric' }
    : { month: 'short', day: 'numeric', year: 'numeric' });
}

function absoluteTime(ms) {
  if (!ms) return '';
  return new Date(ms).toLocaleString(undefined, {
    year: 'numeric', month: 'long', day: 'numeric', hour: 'numeric', minute: '2-digit',
  });
}

function ratioOf(p) {
  const w = Number(p.width);
  const h = Number(p.height);
  if (!(w > 0) || !(h > 0)) return MIN_RATIO;
  return Math.min(MAX_RATIO, Math.max(MIN_RATIO, w / h));
}

function displayName(p) {
  return (p.name && String(p.name).trim()) || p.photoName || 'Untitled';
}

function errorMessage(err) {
  if (!err) return 'Something went wrong.';
  if (typeof err === 'string') return err;
  return err.message || String(err);
}

function showError(err) {
  el.error.textContent = errorMessage(err);
  el.error.hidden = false;
}

function clearError() {
  el.error.hidden = true;
  el.error.textContent = '';
}

async function call(name, ...args) {
  if (!bridge || typeof bridge[name] !== 'function') {
    showError('Projects need the RingHer Mac app.');
    return undefined;
  }
  try {
    clearError();
    return await bridge[name](...args);
  } catch (err) {
    showError(err);
    return undefined;
  }
}

function isBusy() {
  return state.renamingId != null || state.menu != null || state.dialog != null;
}

/* ---------- data ---------- */

async function loadProjects({ initial = false } = {}) {
  if (!hasBridge) return;
  const id = ++state.requestId;
  if (initial && !state.loaded) showSkeleton(true);
  try {
    const list = await bridge.listProjects();
    if (id !== state.requestId) return; // a newer request is running
    state.projects = Array.isArray(list) ? list : [];
    state.loaded = true;
    clearError();
  } catch (err) {
    if (id !== state.requestId) return;
    state.loaded = true;
    showError(err);
  }
  showSkeleton(false);
  render();
}

function filtered() {
  const q = state.query.trim().toLowerCase();
  let list = state.projects.slice();
  if (q) {
    list = list.filter((p) =>
      displayName(p).toLowerCase().includes(q) ||
      String(p.photoName || '').toLowerCase().includes(q));
  }
  const byUpdated = (a, b) => toMs(b.updatedAt) - toMs(a.updatedAt);
  if (state.sort === 'name') {
    list.sort((a, b) => displayName(a).localeCompare(displayName(b), undefined, { numeric: true, sensitivity: 'base' }) || byUpdated(a, b));
  } else if (state.sort === 'created') {
    list.sort((a, b) => toMs(b.createdAt) - toMs(a.createdAt) || byUpdated(a, b));
  } else {
    list.sort(byUpdated);
  }
  return list;
}

function recent() {
  return state.projects.slice().sort((a, b) => toMs(b.updatedAt) - toMs(a.updatedAt)).slice(0, RECENT_COUNT);
}

/* ---------- rendering ---------- */

function showSkeleton(on) {
  if (on && !el.skeleton.childElementCount) {
    for (let i = 0; i < 8; i++) {
      const c = document.createElement('div');
      c.className = 'sk-card';
      c.innerHTML = '<div class="sk-thumb"></div><div class="sk-line"></div><div class="sk-line"></div>';
      el.skeleton.appendChild(c);
    }
  }
  el.skeleton.hidden = !on;
}

const PLACEHOLDER_SVG = '<svg viewBox="0 0 28 28" aria-hidden="true"><rect x="3" y="5" width="22" height="18" rx="3"/><circle cx="10" cy="11" r="2"/><path d="M4 21l6-5 4 3 4-3 6 5"/></svg>';
const MORE_SVG = '<svg viewBox="0 0 16 16" aria-hidden="true"><circle cx="3.5" cy="8" r="1.3"/><circle cx="8" cy="8" r="1.3"/><circle cx="12.5" cy="8" r="1.3"/></svg>';

function buildCard(p, section) {
  const card = document.createElement('div');
  card.className = 'card';
  card.tabIndex = 0;
  card.setAttribute('role', 'listitem');
  card.dataset.id = p.id;
  card.dataset.section = section;
  const name = displayName(p);
  card.setAttribute('aria-label', name);

  const thumb = document.createElement('div');
  thumb.className = 'thumb';
  thumb.style.setProperty('--ratio', String(ratioOf(p)));
  if (p.thumb) {
    const img = document.createElement('img');
    img.alt = '';
    img.decoding = 'async';
    img.loading = 'lazy';
    img.draggable = false;
    img.src = p.thumb;
    thumb.appendChild(img);
  } else {
    const ph = document.createElement('div');
    ph.className = 'thumb-placeholder';
    ph.innerHTML = PLACEHOLDER_SVG;
    const label = document.createElement('span');
    label.textContent = p.photoName || 'No preview yet';
    ph.appendChild(label);
    thumb.appendChild(ph);
  }
  const renders = Number(p.renderCount) || 0;
  if (renders > 0) {
    const badge = document.createElement('span');
    badge.className = 'badge';
    badge.textContent = `${renders} ${renders === 1 ? 'render' : 'renders'}`;
    thumb.appendChild(badge);
  }
  card.appendChild(thumb);

  const body = document.createElement('div');
  body.className = 'card-body';
  const text = document.createElement('div');
  text.className = 'card-text';
  const title = document.createElement('p');
  title.className = 'card-name';
  title.textContent = name;
  title.title = name;
  const meta = document.createElement('p');
  meta.className = 'card-meta';
  const updated = toMs(p.updatedAt);
  meta.textContent = relativeTime(updated);
  meta.title = absoluteTime(updated);
  text.append(title, meta);

  const more = document.createElement('button');
  more.type = 'button';
  more.className = 'more';
  more.tabIndex = -1;
  more.setAttribute('aria-label', `More actions for ${name}`);
  more.setAttribute('aria-haspopup', 'menu');
  more.innerHTML = MORE_SVG;

  body.append(text, more);
  card.appendChild(body);
  return card;
}

function render() {
  const focused = document.activeElement && document.activeElement.closest
    ? document.activeElement.closest('.card') : null;
  const keep = focused ? { id: focused.dataset.id, section: focused.dataset.section } : null;

  if (!hasBridge) {
    el.note.hidden = false;
    el.empty.hidden = true;
    el.recentSection.hidden = true;
    el.allSection.hidden = false;
    el.allGrid.replaceChildren();
    el.allCount.textContent = '';
    el.noResults.hidden = true;
    return;
  }
  if (!state.loaded) return;

  const none = state.projects.length === 0;
  el.renderAllBtn.disabled = none || state.rendering;
  el.empty.hidden = !none;
  el.recentSection.hidden = true;
  el.allSection.hidden = none;
  if (none) {
    el.recentGrid.replaceChildren();
    el.allGrid.replaceChildren();
    return;
  }

  const searching = state.query.trim() !== '';
  const showRecent = !searching && state.projects.length > RECENT_COUNT;
  el.recentSection.hidden = !showRecent;
  el.recentGrid.replaceChildren(...(showRecent ? recent().map((p) => buildCard(p, 'recent')) : []));

  const list = filtered();
  el.allGrid.replaceChildren(...list.map((p) => buildCard(p, 'all')));
  el.allCount.textContent = searching ? `${list.length} of ${state.projects.length}` : String(state.projects.length);
  el.noResults.hidden = list.length > 0;

  if (keep) {
    const again = document.querySelector(`.card[data-section="${keep.section}"][data-id="${CSS.escape(keep.id)}"]`)
      || document.querySelector(`.card[data-id="${CSS.escape(keep.id)}"]`);
    if (again) again.focus({ preventScroll: true });
  }
}

/* ---------- render all ---------- */

const SUMMARY_KEY = 'ringFitter.home.renderSummaryDismissed';
state.rendering = false;

function plural(n, one, many) {
  return `${n} ${n === 1 ? one : many}`;
}

function showSummary(summary) {
  if (!summary) { el.summary.hidden = true; return; }
  let dismissed = '';
  try { dismissed = localStorage.getItem(SUMMARY_KEY) || ''; } catch { /* storage not available */ }
  if (dismissed === summary.finishedAt) { el.summary.hidden = true; return; }
  const parts = [`${summary.rendered} rendered`, `${summary.skipped} skipped`, `${summary.failed} failed`];
  if (summary.notRun) parts.push(`${summary.notRun} not rendered`);
  const title = summary.kind === 'finishes' ? 'Render all finishes' : 'Render all';
  const head = summary.stopped ? `${title} stopped. ${summary.stopReason || ''}`.trim() : `${title} is done.`;
  const time = summary.seconds ? ` Total time ${summary.seconds} s.` : '';
  el.summaryLine.textContent = `${head} ${parts.join(', ')}.${time}`;
  const rows = (summary.items || []).map((item) => {
    const li = document.createElement('li');
    if (item.status === 'failed') li.className = 'is-failed';
    if (item.status === 'rendered') {
      const secs = item.renderSeconds ?? item.seconds;
      li.textContent = `${item.name}: rendered${secs ? ` in ${secs} s` : ''}.`;
    } else {
      const word = item.status === 'skipped' ? 'skipped' : item.status === 'failed' ? 'failed' : 'not rendered';
      li.textContent = `${item.name}: ${word}. ${item.reason || ''}`.trim();
    }
    return li;
  });
  el.summaryList.replaceChildren(...rows);
  el.summary.hidden = false;
  el.summary.dataset.finishedAt = summary.finishedAt;
}

async function loadRenderStatus() {
  if (!hasBridge || typeof bridge.renderAllStatus !== 'function') return;
  try {
    const status = await bridge.renderAllStatus();
    state.rendering = !!status?.running;
    showSummary(status?.summary || null);
  } catch { /* the summary is a comfort only */ }
  el.renderAllBtn.disabled = !state.projects.length || state.rendering;
}

async function renderProjects(ids) {
  if (state.rendering) return;
  const result = await call('renderAll', ids);
  if (!result) return;
  // A run with no project that can render ends at once. Show why.
  if (!result.started && result.summary) showSummary(result.summary);
  else if (!result.started && result.message && result.reason !== 'blender') showError(result.message);
}

async function renderFinishes(id) {
  if (state.rendering || !hasBridge || typeof bridge.renderFinishes !== 'function') return;
  const result = await call('renderFinishes', id);
  if (!result) return;
  if (!result.started && result.summary) showSummary(result.summary);
  else if (!result.started && result.message && result.reason !== 'blender') showError(result.message);
}

el.renderAllBtn.addEventListener('click', () => renderProjects([]));
el.summaryClose.addEventListener('click', () => {
  try { localStorage.setItem(SUMMARY_KEY, el.summary.dataset.finishedAt || ''); } catch { /* storage not available */ }
  el.summary.hidden = true;
});

/* ---------- actions ---------- */

async function newProject() {
  const ids = await call('newProjectDialog');
  if (ids !== undefined) await loadProjects();
}

async function openProject(id) {
  await call('openProject', id);
}

async function duplicateProject(id) {
  const newId = await call('duplicateProject', id);
  await loadProjects();
  if (newId) {
    const card = document.querySelector(`.card[data-section="all"][data-id="${CSS.escape(String(newId))}"]`);
    if (card) card.focus();
  }
}

async function showInFinder(id) {
  await call('showProjectInFinder', id);
}

async function deleteProject(id) {
  const p = state.projects.find((x) => x.id === id);
  if (!p) return;
  const ok = await confirmDialog(`Move “${displayName(p)}” to the Trash?`);
  if (!ok) return;
  const cards = allCards();
  const card = document.activeElement && document.activeElement.closest ? document.activeElement.closest('.card') : null;
  const idx = card ? cards.indexOf(card) : -1;
  await call('deleteProject', id);
  await loadProjects();
  const after = allCards().filter((c) => c.dataset.id !== id);
  if (idx >= 0 && after.length) after[Math.min(idx, after.length - 1)].focus();
}

function startRename(card) {
  if (!card || state.renamingId) return;
  const id = card.dataset.id;
  const p = state.projects.find((x) => x.id === id);
  if (!p) return;
  const title = card.querySelector('.card-name');
  const input = document.createElement('input');
  input.className = 'rename-input';
  input.type = 'text';
  input.value = displayName(p);
  input.setAttribute('aria-label', 'Project name');
  input.spellcheck = false;
  title.replaceWith(input);
  state.renamingId = id;
  input.focus();
  input.select();

  let done = false;
  const finish = async (save) => {
    if (done) return;
    done = true;
    const value = input.value.trim();
    state.renamingId = null;
    if (save && value && value !== displayName(p)) {
      title.textContent = value;
      input.replaceWith(title);
      card.focus();
      await call('renameProject', id, value);
      await loadProjects();
    } else {
      input.replaceWith(title);
      card.focus();
    }
  };
  input.addEventListener('keydown', (e) => {
    e.stopPropagation();
    if (e.key === 'Enter') { e.preventDefault(); finish(true); }
    else if (e.key === 'Escape') { e.preventDefault(); finish(false); }
  });
  input.addEventListener('click', (e) => e.stopPropagation());
  input.addEventListener('dblclick', (e) => e.stopPropagation());
  input.addEventListener('blur', () => finish(true));
}

/* ---------- menu ---------- */

function openMenu(card, x, y) {
  closeMenu();
  state.menu = { id: card.dataset.id, card };
  card.classList.add('is-menu');
  el.menu.hidden = false;
  const r = el.menu.getBoundingClientRect();
  const left = Math.max(8, Math.min(x, window.innerWidth - r.width - 8));
  const top = y + r.height + 8 > window.innerHeight ? Math.max(8, y - r.height) : y;
  el.menu.style.left = `${left}px`;
  el.menu.style.top = `${top}px`;
  const first = el.menu.querySelector('button');
  if (first) first.focus();
}

function closeMenu({ refocus = false } = {}) {
  if (!state.menu) return;
  const { card } = state.menu;
  card.classList.remove('is-menu');
  state.menu = null;
  el.menu.hidden = true;
  if (refocus && card.isConnected) card.focus();
}

el.menu.addEventListener('click', (e) => {
  const btn = e.target.closest('button[data-action]');
  if (!btn || !state.menu) return;
  const { id, card } = state.menu;
  closeMenu();
  runAction(btn.dataset.action, id, card);
});

el.menu.addEventListener('keydown', (e) => {
  const items = [...el.menu.querySelectorAll('button')];
  const i = items.indexOf(document.activeElement);
  if (e.key === 'ArrowDown') { e.preventDefault(); items[(i + 1) % items.length].focus(); }
  else if (e.key === 'ArrowUp') { e.preventDefault(); items[(i - 1 + items.length) % items.length].focus(); }
  else if (e.key === 'Escape') { e.preventDefault(); closeMenu({ refocus: true }); }
  else if (e.key === 'Tab') { e.preventDefault(); }
  e.stopPropagation();
});

function runAction(action, id, card) {
  if (action === 'open') openProject(id);
  else if (action === 'render') renderProjects([id]);
  else if (action === 'render-finishes') renderFinishes(id);
  else if (action === 'rename') startRename(card.isConnected ? card : findCard(id));
  else if (action === 'duplicate') duplicateProject(id);
  else if (action === 'finder') showInFinder(id);
  else if (action === 'delete') { if (card.isConnected) card.focus(); deleteProject(id); }
}

function findCard(id) {
  return document.querySelector(`.card[data-section="all"][data-id="${CSS.escape(id)}"]`);
}

/* ---------- confirm dialog ---------- */

function confirmDialog(title) {
  return new Promise((resolve) => {
    const prev = document.activeElement;
    el.dialogTitle.textContent = title;
    el.backdrop.hidden = false;
    state.dialog = { resolve };
    el.dialogConfirm.focus();
    const close = (value) => {
      if (!state.dialog) return;
      state.dialog = null;
      el.backdrop.hidden = true;
      el.dialogConfirm.removeEventListener('click', onYes);
      el.dialogCancel.removeEventListener('click', onNo);
      el.backdrop.removeEventListener('keydown', onKey);
      el.backdrop.removeEventListener('mousedown', onBackdrop);
      if (prev && prev.isConnected && prev.focus) prev.focus();
      resolve(value);
    };
    const onYes = () => close(true);
    const onNo = () => close(false);
    const onKey = (e) => {
      e.stopPropagation();
      if (e.key === 'Escape') { e.preventDefault(); close(false); }
      else if (e.key === 'Tab') {
        e.preventDefault();
        (document.activeElement === el.dialogConfirm ? el.dialogCancel : el.dialogConfirm).focus();
      }
    };
    const onBackdrop = (e) => { if (e.target === el.backdrop) close(false); };
    el.dialogConfirm.addEventListener('click', onYes);
    el.dialogCancel.addEventListener('click', onNo);
    el.backdrop.addEventListener('keydown', onKey);
    el.backdrop.addEventListener('mousedown', onBackdrop);
  });
}

/* ---------- card events (delegated) ---------- */

function cardFrom(e) {
  return e.target.closest ? e.target.closest('.card') : null;
}

document.addEventListener('click', (e) => {
  if (state.menu && !el.menu.contains(e.target)) {
    closeMenu();
    return;
  }
  const card = cardFrom(e);
  if (!card || state.renamingId) return;
  const more = e.target.closest('.more');
  if (more) {
    e.stopPropagation();
    const r = more.getBoundingClientRect();
    openMenu(card, r.right - 180, r.bottom + 4);
    return;
  }
  if (e.target.closest('.card-name')) {
    // Delay so a double-click on the name can start a rename instead.
    clearTimeout(card._openTimer);
    card._openTimer = setTimeout(() => openProject(card.dataset.id), 260);
    return;
  }
  openProject(card.dataset.id);
});

document.addEventListener('dblclick', (e) => {
  const card = cardFrom(e);
  if (!card) return;
  if (e.target.closest('.card-name')) {
    clearTimeout(card._openTimer);
    startRename(card);
  }
});

document.addEventListener('contextmenu', (e) => {
  const card = cardFrom(e);
  if (!card) return;
  e.preventDefault();
  if (state.renamingId) return;
  card.focus();
  openMenu(card, e.clientX, e.clientY);
});

function allCards() {
  return [...document.querySelectorAll('.grid .card')].filter((c) => c.offsetParent !== null);
}

function moveFocus(card, key) {
  const cards = allCards();
  const i = cards.indexOf(card);
  if (i < 0) return;
  if (key === 'ArrowRight') { cards[Math.min(cards.length - 1, i + 1)].focus(); return; }
  if (key === 'ArrowLeft') { cards[Math.max(0, i - 1)].focus(); return; }
  const cur = card.getBoundingClientRect();
  const cx = cur.left + cur.width / 2;
  const down = key === 'ArrowDown';
  const rows = cards
    .map((c) => ({ c, r: c.getBoundingClientRect() }))
    .filter(({ r }) => (down ? r.top >= cur.bottom - 1 : r.bottom <= cur.top + 1));
  if (!rows.length) return;
  const targetTop = down ? Math.min(...rows.map((x) => x.r.top)) : Math.max(...rows.map((x) => x.r.top));
  const row = rows.filter((x) => Math.abs(x.r.top - targetTop) < 2);
  row.sort((a, b) => Math.abs(a.r.left + a.r.width / 2 - cx) - Math.abs(b.r.left + b.r.width / 2 - cx));
  row[0].c.focus();
  row[0].c.scrollIntoView({ block: 'nearest' });
}

document.addEventListener('keydown', (e) => {
  const mod = e.metaKey || e.ctrlKey;
  if (state.dialog || state.menu) return;
  if (mod && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'n') {
    e.preventDefault();
    newProject();
    return;
  }
  if (mod && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'f') {
    e.preventDefault();
    el.search.focus();
    el.search.select();
    return;
  }
  if (state.renamingId) return;
  const target = e.target;
  if (target === el.search) {
    if (e.key === 'Escape' && el.search.value) {
      e.preventDefault();
      el.search.value = '';
      state.query = '';
      render();
    } else if (e.key === 'ArrowDown') {
      const first = allCards()[0];
      if (first) { e.preventDefault(); first.focus(); }
    }
    return;
  }
  const card = target && target.classList && target.classList.contains('card') ? target : null;
  if (!card) return;
  if (e.key === 'Enter' || e.key === ' ') {
    e.preventDefault();
    openProject(card.dataset.id);
  } else if (e.key === 'Backspace' || e.key === 'Delete') {
    e.preventDefault();
    deleteProject(card.dataset.id);
  } else if (e.key === 'F2') {
    e.preventDefault();
    startRename(card);
  } else if (e.key === 'ContextMenu' || (e.shiftKey && e.key === 'F10')) {
    e.preventDefault();
    const r = card.getBoundingClientRect();
    openMenu(card, r.left + 12, r.top + 12);
  } else if (e.key.startsWith('Arrow')) {
    e.preventDefault();
    moveFocus(card, e.key);
  }
});

/* ---------- header controls ---------- */

el.newBtn.addEventListener('click', newProject);
el.emptyNew.addEventListener('click', newProject);

el.search.addEventListener('input', () => {
  state.query = el.search.value;
  render();
});

el.sort.addEventListener('change', () => {
  state.sort = el.sort.value;
  try { localStorage.setItem(SORT_KEY, state.sort); } catch { /* storage not available */ }
  render();
});

window.addEventListener('resize', () => closeMenu());
window.addEventListener('scroll', () => closeMenu(), true);

/* ---------- drag and drop ---------- */

let dragDepth = 0;

function hasFiles(e) {
  const types = e.dataTransfer && e.dataTransfer.types;
  return !!types && [...types].includes('Files');
}

window.addEventListener('dragenter', (e) => {
  if (!hasFiles(e)) return;
  e.preventDefault();
  dragDepth += 1;
  el.dropOverlay.hidden = false;
});

window.addEventListener('dragover', (e) => {
  e.preventDefault();
  if (e.dataTransfer) e.dataTransfer.dropEffect = hasFiles(e) ? 'copy' : 'none';
});

window.addEventListener('dragleave', (e) => {
  if (!hasFiles(e)) return;
  dragDepth = Math.max(0, dragDepth - 1);
  if (dragDepth === 0) el.dropOverlay.hidden = true;
});

window.addEventListener('drop', async (e) => {
  e.preventDefault();
  dragDepth = 0;
  el.dropOverlay.hidden = true;
  const files = e.dataTransfer ? [...e.dataTransfer.files] : [];
  if (!files.length) return;
  const photos = files.filter((f) => PHOTO_EXT.test(f.name));
  if (!photos.length) {
    showError('Drop a PNG, JPG, WebP or HEIC photo.');
    return;
  }
  const ids = await call('newProjectFromFiles', photos);
  if (ids !== undefined) await loadProjects();
});

/* ---------- refresh on focus ---------- */

function refreshIfIdle() {
  if (!hasBridge || !state.loaded || isBusy()) return;
  loadProjects();
}
window.addEventListener('focus', refreshIfIdle);
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') refreshIfIdle();
});

// Update the "Edited 5 min ago" labels once a minute without a reload.
setInterval(() => {
  document.querySelectorAll('.card').forEach((card) => {
    const p = state.projects.find((x) => x.id === card.dataset.id);
    const meta = card.querySelector('.card-meta');
    if (p && meta) meta.textContent = relativeTime(toMs(p.updatedAt));
  });
}, 60000);

/* ---------- start ---------- */

if (hasBridge) {
  loadProjects({ initial: true });
  loadRenderStatus();
} else {
  el.renderAllBtn.hidden = true;
  render();
}
