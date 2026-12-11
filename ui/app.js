const workspaceEl = document.getElementById('workspace');
const projectNameEl = document.getElementById('project-name');
const cycleTextEl = document.getElementById('cycle-text');
const ringFillEl = document.getElementById('ring-fill');
const liveEl = document.getElementById('live');
const liveLabelEl = document.getElementById('live-label');
const updatedEl = document.getElementById('updated');
const filterEl = document.getElementById('filter');
const specPillsEl = document.getElementById('spec-pills');
const viewBoardBtn = document.getElementById('view-board');
const viewListBtn = document.getElementById('view-list');
const viewBacklogBtn = document.getElementById('view-backlog');
const backlogCountEl = document.getElementById('backlog-count');
const backlogBarEl = document.getElementById('backlog-bar');
const backlogFormEl = document.getElementById('backlog-form');
const backlogInputEl = document.getElementById('backlog-input');
const modelSelectEl = document.getElementById('model-select');
const autoSpawnBtn = document.getElementById('auto-spawn-btn');
const logsBtn = document.getElementById('logs-btn');
const logsCountEl = document.getElementById('logs-count');
const logPanelEl = document.getElementById('log-panel');
const logEntriesEl = document.getElementById('log-entries');
const logsClearBtn = document.getElementById('logs-clear');
const logsCloseBtn = document.getElementById('logs-close');
const toastEl = document.getElementById('toast');
const pruneDoneBtn = document.getElementById('prune-done');
const drawerBackdropEl = document.getElementById('drawer-backdrop');
const drawerKeyEl = document.getElementById('drawer-key');
const drawerBodyEl = document.getElementById('drawer-body');
const drawerCloseEl = document.getElementById('drawer-close');

let latest = null;
const savedViewMode = localStorage.getItem('ticketsViewMode');
let viewMode = savedViewMode === 'list' || savedViewMode === 'backlog' ? savedViewMode : 'board';
let selectedSpec = 'all';
let selectedTicketId = null;
let draggedTicketId = null;
let toastTimer = null;
let logsOpen = localStorage.getItem('ticketsLogsOpen') === 'true';
const logLines = [];
const specCache = new Map();

function esc(value) {
  return String(value).replace(/[&<>"']/g, (ch) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
  })[ch]);
}

function appendLogEntry(entry, renderNow = true) {
  logLines.push(entry.line);
  if (logLines.length > 200) logLines.shift();
  logsCountEl.textContent = String(logLines.length);
  if (!renderNow) return;
  const row = document.createElement('div');
  row.className = 'log-line';
  row.textContent = entry.line;
  logEntriesEl.appendChild(row);
  if (logEntriesEl.children.length > 200) logEntriesEl.removeChild(logEntriesEl.firstChild);
  logEntriesEl.scrollTop = logEntriesEl.scrollHeight;
}

function setLogsOpen(next) {
  logsOpen = next;
  localStorage.setItem('ticketsLogsOpen', String(next));
  logPanelEl.hidden = !next;
  logsBtn.setAttribute('aria-pressed', String(next));
  if (next) logEntriesEl.scrollTop = logEntriesEl.scrollHeight;
}
setLogsOpen(logsOpen);

function showToast(message, isError = false) {
  toastEl.textContent = message;
  toastEl.classList.toggle('error', isError);
  toastEl.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    toastEl.hidden = true;
  }, 5000);
}

function statusIcon(status, blocked) {
  if (status === 'done') {
    return '<svg width="14" height="14" viewBox="0 0 16 16" fill="none" style="color:var(--ok);flex-shrink:0"><circle cx="8" cy="8" r="6.5" fill="currentColor" opacity=".18"/><circle cx="8" cy="8" r="6" stroke="currentColor" stroke-width="1.4"/><path d="M5.3 8.1l1.8 1.8 3.6-3.8" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>';
  }
  if (status === 'in-progress') {
    return '<svg width="14" height="14" viewBox="0 0 16 16" fill="none" style="color:var(--warn);flex-shrink:0"><circle cx="8" cy="8" r="6" stroke="currentColor" stroke-width="1.4"/><path d="M8 3.5A4.5 4.5 0 0 1 8 12.5Z" fill="currentColor"/></svg>';
  }
  if (blocked) {
    return '<svg width="14" height="14" viewBox="0 0 16 16" fill="none" style="color:var(--danger);flex-shrink:0"><circle cx="8" cy="8" r="6" stroke="currentColor" stroke-width="1.4"/><path d="M5.2 10.8L10.8 5.2" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/></svg>';
  }
  if (status === 'backlog') {
    return '<svg width="14" height="14" viewBox="0 0 16 16" fill="none" style="color:var(--text-3);opacity:.75;flex-shrink:0"><circle cx="8" cy="8" r="6" stroke="currentColor" stroke-width="1.4" stroke-dasharray="1.5 2.5"/></svg>';
  }
  return '<svg width="14" height="14" viewBox="0 0 16 16" fill="none" style="color:var(--text-3);flex-shrink:0"><circle cx="8" cy="8" r="6" stroke="currentColor" stroke-width="1.4" stroke-dasharray="2.4 2"/></svg>';
}

function shortSpec(spec) {
  return spec ? spec.replace(/^docs\/specs\//, '').replace(/\.md$/, '') : '';
}

function relTime(iso) {
  const sec = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 1000));
  if (sec < 60) return sec + 's';
  if (sec < 3600) return Math.round(sec / 60) + 'm';
  if (sec < 86400) return Math.round(sec / 3600) + 'h';
  return Math.round(sec / 86400) + 'd';
}

function statusBadge(ticket) {
  if (ticket.status === 'done') return '<span class="tag ready">Done</span>';
  if (ticket.status === 'in-progress') return '<span class="tag active">In Progress</span>';
  if (ticket.status === 'backlog') {
    return ticket.blocked ? '<span class="tag blocked">Blocked</span>' : '<span class="tag">Backlog</span>';
  }
  return ticket.blocked ? '<span class="tag blocked">Blocked</span>' : '<span class="tag">Ready</span>';
}

function agentBadge(ticket) {
  let handoffTag = '';
  if (ticket.handoff === 'ready') handoffTag = '<span class="tag ready">Handoff: Ready</span>';
  else if (ticket.handoff === 'blocked') handoffTag = '<span class="tag blocked">Handoff: Blocked</span>';
  else if (ticket.handoff === 'merged') handoffTag = '<span class="tag ready">Merged</span>';
  if (!ticket.conversationId || ticket.handoff === 'ready' || ticket.handoff === 'merged') {
    return handoffTag;
  }
  if (ticket.agentState === 'running') return handoffTag + '<span class="tag running">Agent: Working</span>';
  if (ticket.agentState === 'idle') {
    return handoffTag + '<span class="tag" title="Antigravity turn is idle — may still be waiting on background tasks or input until /api/handoff is called">Agent: Idle / Waiting</span>';
  }
  if (ticket.agentState === 'cancelling') return handoffTag + '<span class="tag active">Agent: Stopping</span>';
  return handoffTag + '<span class="tag active">Agent</span>';
}

function filteredTickets(snapshot) {
  const query = filterEl.value.trim().toLowerCase();
  return snapshot.tickets.filter((t) => {
    if (selectedSpec !== 'all' && t.spec !== selectedSpec) return false;
    if (!query) return true;
    return [t.key, t.id, t.title, t.spec, t.implementedIn, t.branch, t.scope.join(' ')]
      .some((s) => s.toLowerCase().includes(query));
  });
}

async function moveTicket(id, to) {
  const res = await fetch('/api/move', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ id, to }),
  });
  if (res.ok) {
    const snap = await res.json();
    render(snap);
    if (snap.warning) {
      showToast(snap.warning, true);
    } else if (snap.spawn) {
      showToast(
        snap.spawn.ok
          ? (snap.spawn.reused ? 'Reused agent ' : 'Spawned agent ') + snap.spawn.conversationId + ' in ' + snap.spawn.branch
          : 'Auto-spawn skipped: ' + snap.spawn.error,
        !snap.spawn.ok,
      );
    }
  }
}

async function spawnAgent(id) {
  const res = await fetch('/api/spawn', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ id }),
  });
  const snap = await res.json();
  if (snap.tickets) render(snap);
  if (snap.spawn) {
    showToast(
      snap.spawn.ok
        ? (snap.spawn.reused ? 'Agent already active: ' : 'Spawned agent ') + snap.spawn.conversationId + ' in ' + snap.spawn.branch
        : 'Spawn failed: ' + snap.spawn.error,
      !snap.spawn.ok,
    );
  }
}

async function triggerManualHandoff(id) {
  const res = await fetch('/api/handoff', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ id, summary: 'Marked ready manually from dashboard' }),
  });
  if (res.ok) {
    render(await res.json());
    showToast('Marked ' + id + ' handoff ready');
  } else {
    showToast('Handoff failed: ' + (await res.text()), true);
  }
}

async function toggleAutoSpawn() {
  const next = !(latest && latest.automation && latest.automation.autoSpawn);
  const res = await fetch('/api/config', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ autoSpawn: next }),
  });
  if (res.ok) render(await res.json());
}

async function setAgentModel(model) {
  const res = await fetch('/api/config', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ model }),
  });
  if (res.ok) render(await res.json());
}

async function pruneDoneTickets() {
  const res = await fetch('/api/prune', { method: 'POST' });
  if (res.ok) render(await res.json());
}

async function createBacklogItem(title) {
  const res = await fetch('/api/create', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ title }),
  });
  if (res.ok) {
    backlogInputEl.value = '';
    render(await res.json());
  }
}

async function loadSpecText(specPath) {
  if (specCache.has(specPath)) return specCache.get(specPath);
  const res = await fetch('/api/spec?path=' + encodeURIComponent(specPath));
  const text = res.ok ? await res.text() : 'Spec preview unavailable.';
  specCache.set(specPath, text);
  return text;
}

function renderDrawer() {
  if (!latest || !selectedTicketId) {
    drawerBackdropEl.classList.remove('open');
    return;
  }
  const ticket = latest.tickets.find((t) => t.id === selectedTicketId);
  if (!ticket) {
    selectedTicketId = null;
    drawerBackdropEl.classList.remove('open');
    return;
  }
  drawerBackdropEl.classList.add('open');
  drawerKeyEl.innerHTML = statusIcon(ticket.status, ticket.blocked)
    + '<span>' + esc(ticket.key) + '</span>'
    + '<span class="crumb-sep">·</span>'
    + '<span>' + esc(ticket.epic) + '</span>';

  const statusBtns = [
    { key: 'backlog', label: 'Backlog' },
    { key: 'todo', label: 'Todo' },
    { key: 'in-progress', label: 'In Progress' },
    { key: 'done', label: 'Done' },
  ]
    .map((opt) =>
      '<button type="button" class="status-opt" data-move-to="' + opt.key + '" aria-pressed="' + (ticket.status === opt.key) + '">'
      + statusIcon(opt.key, false) + esc(opt.label) + '</button>',
    )
    .join('');

  const agentTags = [];
  if (ticket.branch) agentTags.push('<span class="tag">' + esc(ticket.branch) + '</span>');
  if (ticket.conversationId) {
    agentTags.push(agentBadge(ticket));
    agentTags.push('<span class="tag mono">' + esc(ticket.conversationId.slice(0, 12)) + '</span>');
  }
  if (ticket.worktree) agentTags.push('<span class="tag">' + esc(ticket.worktree) + '</span>');
  const spawnBtn = ticket.status !== 'done'
    ? '<button type="button" id="drawer-spawn-btn" class="promote-btn"' + (ticket.conversationId ? ' disabled' : '') + '>'
      + (ticket.conversationId ? 'Agent spawned' : 'Spawn Agent (Worktree)')
      + '</button>'
    : '';
  const handoffBtn = ticket.conversationId && ticket.handoff !== 'ready' && ticket.handoff !== 'merged'
    ? '<button type="button" id="drawer-handoff-btn" class="promote-btn">Mark Handoff Ready</button>'
    : '';
  const agentSection = (agentTags.length || spawnBtn || handoffBtn)
    ? '<div><div class="drawer-section-label">Antigravity Worktree Agent</div><div class="tag-row">'
      + spawnBtn + handoffBtn + agentTags.join('') + '</div></div>'
    : '';

  const commitSection = ticket.implementedIn
    ? '<div><div class="drawer-section-label">Implemented In</div><div class="tag-row"><span class="tag mono">' + esc(ticket.implementedIn) + '</span></div></div>'
    : '';

  const blockedSection = ticket.blockedBy.length
    ? '<div><div class="drawer-section-label">Blocked By</div><div class="tag-row">'
      + ticket.blockedBy.map((dep) => '<button type="button" class="spec-chip" data-open-id="' + esc(dep) + '">' + esc(dep) + '</button>').join('')
      + '</div></div>'
    : '';

  const scopeChips = ticket.scope.length
    ? '<div class="tag-row">' + ticket.scope.map((s) => '<span class="tag">' + esc(s) + '</span>').join('') + '</div>'
    : '<span class="updated-label">No scope files specified</span>';

  const acItems = ticket.criteria.length
    ? '<ul class="ac-list">' + ticket.criteria.map((c) => '<li class="ac-item">' + statusIcon(ticket.status, false) + '<span>' + esc(c) + '</span></li>').join('') + '</ul>'
    : '<div class="empty">No acceptance criteria listed</div>';

  const specSection = ticket.spec
    ? '<div><div class="drawer-section-label">Spec · ' + esc(ticket.spec) + '</div><div id="spec-preview" class="spec-preview">Loading spec...</div></div>'
    : '';

  drawerBodyEl.innerHTML =
    '<h2 id="drawer-title" class="drawer-title">' + esc(ticket.title) + '</h2>'
    + '<div><div class="drawer-section-label">Status</div><div class="status-picker">' + statusBtns + '</div></div>'
    + agentSection
    + commitSection
    + blockedSection
    + '<div><div class="drawer-section-label">Scope</div>' + scopeChips + '</div>'
    + '<div><div class="drawer-section-label">Acceptance Criteria (' + ticket.criteria.length + ')</div>' + acItems + '</div>'
    + specSection;

  const drawerSpawnBtn = document.getElementById('drawer-spawn-btn');
  if (drawerSpawnBtn) {
    drawerSpawnBtn.addEventListener('click', () => {
      void spawnAgent(ticket.id);
    });
  }
  const drawerHandoffBtn = document.getElementById('drawer-handoff-btn');
  if (drawerHandoffBtn) {
    drawerHandoffBtn.addEventListener('click', () => {
      void triggerManualHandoff(ticket.id);
    });
  }
  for (const btn of drawerBodyEl.querySelectorAll('[data-move-to]')) {
    btn.addEventListener('click', () => {
      void moveTicket(ticket.id, btn.getAttribute('data-move-to'));
    });
  }
  for (const btn of drawerBodyEl.querySelectorAll('[data-open-id]')) {
    btn.addEventListener('click', () => {
      selectedTicketId = btn.getAttribute('data-open-id');
      renderDrawer();
    });
  }
  if (ticket.spec) {
    void loadSpecText(ticket.spec).then((text) => {
      const target = document.getElementById('spec-preview');
      if (target && selectedTicketId === ticket.id) target.textContent = text;
    });
  }
}

function render(snapshot) {
  latest = snapshot;
  projectNameEl.textContent = snapshot.projectName;
  const activeTotal = snapshot.counts.todo + snapshot.counts.inProgress + snapshot.counts.done;
  const backlogSuffix = snapshot.counts.backlog > 0 ? ' · ' + snapshot.counts.backlog + ' backlog' : '';
  cycleTextEl.innerHTML = '<strong>' + snapshot.counts.done + ' / ' + activeTotal + '</strong> · ' + snapshot.percentDone + '% · ' + snapshot.counts.inProgress + ' active' + backlogSuffix;
  ringFillEl.style.strokeDashoffset = String(47.12 * (1 - snapshot.percentDone / 100));
  updatedEl.textContent = 'Synced ' + new Date(snapshot.generatedAt).toLocaleTimeString();

  viewBoardBtn.setAttribute('aria-pressed', String(viewMode === 'board'));
  viewListBtn.setAttribute('aria-pressed', String(viewMode === 'list'));
  viewBacklogBtn.setAttribute('aria-pressed', String(viewMode === 'backlog'));
  backlogBarEl.hidden = viewMode !== 'backlog';
  backlogCountEl.textContent = String(snapshot.counts.backlog);

  const autoOn = Boolean(snapshot.automation && snapshot.automation.autoSpawn);
  const agReady = Boolean(snapshot.automation && snapshot.automation.antigravityReady);
  const activeModel = (snapshot.automation && snapshot.automation.model) || 'gemini-4-hydrogen-medium';
  if (![...modelSelectEl.options].some((opt) => opt.value === activeModel)) {
    const customOpt = document.createElement('option');
    customOpt.value = activeModel;
    customOpt.textContent = activeModel;
    modelSelectEl.appendChild(customOpt);
  }
  modelSelectEl.value = activeModel;
  autoSpawnBtn.setAttribute('aria-pressed', String(autoOn));
  autoSpawnBtn.textContent = 'Auto-spawn: ' + (autoOn ? 'On' : 'Off');
  autoSpawnBtn.title = agReady
    ? 'Connected to Antigravity ConversationService (model: ' + snapshot.automation.model + ')'
    : 'Antigravity env not detected (launch from Antigravity or set ANTIGRAVITY_LS_ADDRESS / ANTIGRAVITY_CSRF_TOKEN)';
  pruneDoneBtn.hidden = snapshot.counts.prunable === 0;
  pruneDoneBtn.textContent = 'Prune done (' + snapshot.counts.prunable + ')';

  if (selectedSpec !== 'all' && !snapshot.specs.includes(selectedSpec)) selectedSpec = 'all';
  const specButtons = ['<button type="button" class="spec-chip" data-spec="all" aria-pressed="' + (selectedSpec === 'all') + '">All specs</button>']
    .concat(snapshot.specs.map((s) => '<button type="button" class="spec-chip" data-spec="' + esc(s) + '" aria-pressed="' + (selectedSpec === s) + '">' + esc(shortSpec(s)) + '</button>'));
  specPillsEl.innerHTML = specButtons.join('');
  for (const btn of specPillsEl.querySelectorAll('[data-spec]')) {
    btn.addEventListener('click', () => {
      selectedSpec = btn.getAttribute('data-spec') || 'all';
      render(latest);
    });
  }

  const items = filteredTickets(snapshot);
  const activeCols = [
    { key: 'todo', label: 'Todo' },
    { key: 'in-progress', label: 'In Progress' },
    { key: 'done', label: 'Done' },
  ];
  const allCols = [
    { key: 'in-progress', label: 'In Progress' },
    { key: 'todo', label: 'Todo' },
    { key: 'backlog', label: 'Backlog' },
    { key: 'done', label: 'Done' },
  ];

  if (viewMode === 'board') {
    workspaceEl.innerHTML = '<div class="board-grid">' + activeCols.map((col) => {
      const group = items.filter((t) => t.status === col.key);
      const cards = group.length ? group.map((t) => {
        const specTag = t.spec ? '<span class="tag">' + esc(shortSpec(t.spec)) + '</span>' : '';
        const commitTag = t.implementedIn ? '<span class="tag mono">' + esc(t.implementedIn) + '</span>' : '';
        const acTag = t.criteria.length ? '<span class="tag">' + t.criteria.length + ' AC</span>' : '';
        const scopeSummary = t.scope.length ? '<span class="tag">' + esc(t.scope[0]) + (t.scope.length > 1 ? ' +' + (t.scope.length - 1) : '') + '</span>' : '';
        return '<button type="button" draggable="true" class="card' + (selectedTicketId === t.id ? ' selected' : '') + '" data-ticket-id="' + esc(t.id) + '">'
          + '<div class="card-top"><span class="issue-key-wrap">' + statusIcon(t.status, t.blocked) + '<span>' + esc(t.key) + '</span></span>' + statusBadge(t) + '</div>'
          + '<h2 class="card-title">' + esc(t.title) + '</h2>'
          + '<div class="tag-row">' + agentBadge(t) + specTag + commitTag + scopeSummary + acTag + '</div>'
          + '</button>';
      }).join('') : '<div class="empty">No issues</div>';
      return '<section class="col" data-status-col="' + col.key + '"><div class="col-head"><span class="col-title">' + statusIcon(col.key, false) + esc(col.label) + '</span><span class="col-count">' + group.length + '</span></div>' + cards + '</section>';
    }).join('') + '</div>';

    for (const colEl of workspaceEl.querySelectorAll('[data-status-col]')) {
      const targetStatus = colEl.getAttribute('data-status-col');
      colEl.addEventListener('dragover', (e) => { e.preventDefault(); colEl.classList.add('drag-over'); });
      colEl.addEventListener('dragleave', () => colEl.classList.remove('drag-over'));
      colEl.addEventListener('drop', (e) => {
        e.preventDefault();
        colEl.classList.remove('drag-over');
        if (draggedTicketId && targetStatus) {
          void moveTicket(draggedTicketId, targetStatus);
          draggedTicketId = null;
        }
      });
    }
  } else if (viewMode === 'backlog') {
    const backlogItems = items.filter((t) => t.status === 'backlog');
    workspaceEl.innerHTML = backlogItems.length
      ? '<div class="list-wrap">'
        + '<div class="list-group-head">' + statusIcon('backlog', false) + '<span>Backlog</span><span class="col-count">' + backlogItems.length + '</span></div>'
        + backlogItems.map((t) =>
          '<div role="button" tabindex="0" class="list-row' + (selectedTicketId === t.id ? ' selected' : '') + '" data-ticket-id="' + esc(t.id) + '">'
          + statusIcon(t.status, t.blocked)
          + '<span class="row-key">' + esc(t.key) + '</span>'
          + '<span class="row-title">' + esc(t.title) + '</span>'
          + '<span class="row-hide-sm">' + (t.spec ? '<span class="tag">' + esc(shortSpec(t.spec)) + '</span>' : '') + '</span>'
          + '<span class="row-hide-sm updated-label">' + relTime(t.updatedAt) + '</span>'
          + '<button type="button" class="promote-btn" data-promote-id="' + esc(t.id) + '">→ Todo</button>'
          + '</div>',
        ).join('')
        + '</div>'
      : '<div class="empty-board"><strong>Backlog is empty</strong>Add items above or place markdown files in <code>docs/tickets/backlog/</code>. Promote items to <code>Todo</code> when ready to work on them.</div>';

    for (const btn of workspaceEl.querySelectorAll('[data-promote-id]')) {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const id = btn.getAttribute('data-promote-id');
        if (id) void moveTicket(id, 'todo');
      });
    }
  } else {
    workspaceEl.innerHTML = '<div class="list-wrap">' + (items.length ? allCols.map((col) => {
      const group = items.filter((t) => t.status === col.key);
      if (!group.length) return '';
      const rows = group.map((t) =>
        '<button type="button" class="list-row' + (selectedTicketId === t.id ? ' selected' : '') + '" data-ticket-id="' + esc(t.id) + '">'
        + statusIcon(t.status, t.blocked)
        + '<span class="row-key">' + esc(t.key) + '</span>'
        + '<span class="row-title">' + esc(t.title) + '</span>'
        + '<span class="row-hide-sm">'
          + (t.conversationId ? '<span style="margin-right:4px">' + agentBadge(t) + '</span>' : '')
          + (t.implementedIn ? '<span class="tag mono" style="margin-right:4px">' + esc(t.implementedIn) + '</span>' : '')
          + (t.spec ? '<span class="tag">' + esc(shortSpec(t.spec)) + '</span>' : '')
          + '</span>'
        + '<span>' + statusBadge(t) + '</span>'
        + '<span class="row-hide-sm updated-label">' + relTime(t.updatedAt) + '</span>'
        + '</button>',
      ).join('');
      return '<div class="list-group-head">' + statusIcon(col.key, false) + '<span>' + esc(col.label) + '</span><span class="col-count">' + group.length + '</span></div>' + rows;
    }).join('') : '<div class="empty-board"><strong>All caught up</strong>No matching issues in <code>docs/tickets/</code>.</div>') + '</div>';
  }

  for (const el of workspaceEl.querySelectorAll('[data-ticket-id]')) {
    const id = el.getAttribute('data-ticket-id');
    el.addEventListener('click', () => {
      selectedTicketId = id;
      render(latest);
    });
    if (el.tagName !== 'BUTTON') {
      el.addEventListener('keydown', (e) => {
        if (e.target === el && (e.key === 'Enter' || e.key === ' ')) {
          e.preventDefault();
          selectedTicketId = id;
          render(latest);
        }
      });
    }
    el.addEventListener('dragstart', () => {
      draggedTicketId = id;
    });
  }
  renderDrawer();
}

backlogFormEl.addEventListener('submit', (e) => {
  e.preventDefault();
  const title = backlogInputEl.value.trim();
  if (title) void createBacklogItem(title);
});

viewBoardBtn.addEventListener('click', () => { viewMode = 'board'; localStorage.setItem('ticketsViewMode', 'board'); if (latest) render(latest); });
viewListBtn.addEventListener('click', () => { viewMode = 'list'; localStorage.setItem('ticketsViewMode', 'list'); if (latest) render(latest); });
viewBacklogBtn.addEventListener('click', () => { viewMode = 'backlog'; localStorage.setItem('ticketsViewMode', 'backlog'); if (latest) render(latest); });
autoSpawnBtn.addEventListener('click', () => { void toggleAutoSpawn(); });
modelSelectEl.addEventListener('change', () => { void setAgentModel(modelSelectEl.value); });
logsBtn.addEventListener('click', () => { setLogsOpen(!logsOpen); });
logsCloseBtn.addEventListener('click', () => { setLogsOpen(false); });
logsClearBtn.addEventListener('click', () => {
  logLines.length = 0;
  logEntriesEl.innerHTML = '';
  logsCountEl.textContent = '0';
});
pruneDoneBtn.addEventListener('click', () => { void pruneDoneTickets(); });
filterEl.addEventListener('input', () => { if (latest) render(latest); });
drawerCloseEl.addEventListener('click', () => { selectedTicketId = null; if (latest) render(latest); });
drawerBackdropEl.addEventListener('click', (e) => {
  if (e.target === drawerBackdropEl) { selectedTicketId = null; if (latest) render(latest); }
});

window.addEventListener('keydown', (e) => {
  const tag = document.activeElement ? document.activeElement.tagName : '';
  const inInput = tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';
  if (e.key === 'Escape') {
    if (selectedTicketId) { selectedTicketId = null; if (latest) render(latest); }
    else if (inInput && document.activeElement instanceof HTMLElement) { document.activeElement.blur(); }
    return;
  }
  if (inInput || e.metaKey || e.ctrlKey || e.altKey) return;
  if (e.key === '/') { e.preventDefault(); filterEl.focus(); filterEl.select(); }
  else if (e.key.toLowerCase() === 'b') { viewBoardBtn.click(); }
  else if (e.key.toLowerCase() === 'l') { viewListBtn.click(); }
  else if (e.key.toLowerCase() === 'g') { viewBacklogBtn.click(); }
  else if (e.key.toLowerCase() === 'o') { logsBtn.click(); }
});

function connect() {
  const source = new EventSource('/events');
  source.onopen = () => { liveEl.classList.add('connected'); liveLabelEl.textContent = 'Live'; };
  source.addEventListener('logs', (event) => {
    const entries = JSON.parse(event.data);
    logLines.length = 0;
    logEntriesEl.innerHTML = '';
    for (const entry of entries) appendLogEntry(entry, true);
  });
  source.addEventListener('log', (event) => {
    appendLogEntry(JSON.parse(event.data), true);
  });
  source.onmessage = (event) => render(JSON.parse(event.data));
  source.onerror = () => { liveEl.classList.remove('connected'); liveLabelEl.textContent = 'Reconnecting'; };
}
connect();
