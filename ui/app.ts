import {
  connectEvents,
  createBacklogApi,
  fetchMetricsApi,
  mergeTicketApi,
  moveTicketApi,
  pruneDoneApi,
  saveTicketEditsApi,
  spawnAgentApi,
  spawnWaveApi,
  triggerManualHandoffApi,
  updateConfigApi,
  type TicketEdits,
} from './api.ts';
import { renderDrawer } from './drawer.ts';
import { createCommandPalette } from './palette.ts';
import { createToast, esc, shortSpec } from './ui-helpers.ts';
import { renderBacklog } from './views/backlog.ts';
import { renderBoard } from './views/board.ts';
import { renderGraph } from './views/graph.ts';
import { renderList } from './views/list.ts';
import type { LogEntry, Snapshot, SnapshotResponse, ViewMode, ViewOptions, WorktreeReview } from './types.ts';

/** Typed element lookup that fails loudly if a required node is missing. */
function el<T extends Element>(id: string): T {
  const node = document.querySelector<T>(`#${id}`);
  if (!node) throw new Error('Missing element #' + id);
  return node;
}

const workspaceEl = el<HTMLElement>('workspace');
const projectNameEl = el<HTMLElement>('project-name');
const cycleTextEl = el<HTMLElement>('cycle-text');
const ringFillEl = el<SVGCircleElement>('ring-fill');
const liveEl = el<HTMLElement>('live');
const liveLabelEl = el<HTMLElement>('live-label');
const updatedEl = el<HTMLElement>('updated');
const filterEl = el<HTMLInputElement>('filter');
const specPillsEl = el<HTMLElement>('spec-pills');
const viewBoardBtn = el<HTMLElement>('view-board');
const viewListBtn = el<HTMLElement>('view-list');
const viewBacklogBtn = el<HTMLElement>('view-backlog');
const viewGraphBtn = el<HTMLElement>('view-graph');
const backlogCountEl = el<HTMLElement>('backlog-count');
const backlogBarEl = el<HTMLElement>('backlog-bar');
const backlogFormEl = el<HTMLFormElement>('backlog-form');
const backlogInputEl = el<HTMLInputElement>('backlog-input');
const modelSelectEl = el<HTMLSelectElement>('model-select');
const spawnWaveBtn = el<HTMLElement>('spawn-wave-btn');
const autoSpawnBtn = el<HTMLElement>('auto-spawn-btn');
const notifyBtn = el<HTMLElement>('notify-btn');
const logsBtn = el<HTMLElement>('logs-btn');
const cmdBtn = el<HTMLElement>('cmd-btn');
const logsCountEl = el<HTMLElement>('logs-count');
const metricsSummaryEl = el<HTMLElement>('metrics-summary');
const logPanelEl = el<HTMLElement>('log-panel');
const logEntriesEl = el<HTMLElement>('log-entries');
const logsClearBtn = el<HTMLElement>('logs-clear');
const logsCloseBtn = el<HTMLElement>('logs-close');
const pruneDoneBtn = el<HTMLElement>('prune-done');
const drawerBackdropEl = el<HTMLElement>('drawer-backdrop');
const drawerKeyEl = el<HTMLElement>('drawer-key');
const drawerBodyEl = el<HTMLElement>('drawer-body');
const drawerCloseEl = el<HTMLElement>('drawer-close');

const showToast = createToast(el<HTMLElement>('toast'));

const VIEWS: Record<ViewMode, (opts: ViewOptions) => void> = {
  board: renderBoard,
  list: renderList,
  backlog: renderBacklog,
  graph: renderGraph,
};

let latest: Snapshot | null = null;
const savedViewMode = localStorage.getItem('ticketsViewMode');
let viewMode: ViewMode = savedViewMode && savedViewMode in VIEWS ? (savedViewMode as ViewMode) : 'board';
let selectedSpec = 'all';
let selectedTicketId: string | null = null;
let editingTicketId: string | null = null;
let draggedTicketId: string | null = null;
let logsOpen = localStorage.getItem('ticketsLogsOpen') === 'true';
let alertsEnabled = localStorage.getItem('ticketsAlerts') === 'true';
const logLines: string[] = [];
const reviewCache = new Map<string, WorktreeReview>();

function appendLogEntry(entry: LogEntry, renderNow = true) {
  logLines.push(entry.line);
  if (logLines.length > 200) logLines.shift();
  logsCountEl.textContent = String(logLines.length);
  if (!renderNow) return;
  const row = document.createElement('div');
  row.className = 'log-line';
  row.textContent = entry.line;
  logEntriesEl.appendChild(row);
  if (logEntriesEl.children.length > 200 && logEntriesEl.firstChild) {
    logEntriesEl.removeChild(logEntriesEl.firstChild);
  }
  logEntriesEl.scrollTop = logEntriesEl.scrollHeight;
}

function setLogsOpen(next: boolean) {
  logsOpen = next;
  localStorage.setItem('ticketsLogsOpen', String(next));
  logPanelEl.hidden = !next;
  logsBtn.setAttribute('aria-pressed', String(next));
  if (next) logEntriesEl.scrollTop = logEntriesEl.scrollHeight;
}
setLogsOpen(logsOpen);

function updateNotifyButton() {
  const active = alertsEnabled && typeof Notification !== 'undefined' && Notification.permission === 'granted';
  notifyBtn.setAttribute('aria-pressed', String(active));
  notifyBtn.textContent = 'Alerts: ' + (active ? 'On' : 'Off');
}
updateNotifyButton();

function maybeNotify(entry: LogEntry) {
  if (!alertsEnabled || typeof Notification === 'undefined' || Notification.permission !== 'granted') return;
  if (entry.event === 'agent.handoff') {
    new Notification('Ticket Handoff: ' + (entry.fields.ticket || ''), {
      body: 'Reason: ' + (entry.fields.reason || 'handoff') + (entry.fields.commit ? ' (' + entry.fields.commit + ')' : ''),
    });
  } else if (entry.event === 'ticket.claim') {
    new Notification('Ticket Claimed: ' + (entry.fields.ticket || ''), {
      body: 'Moved to In Progress while Auto-spawn is Off',
    });
  }
}

async function refreshMetrics() {
  try {
    const m = await fetchMetricsApi();
    if (!m) return;
    const avgSec = m.avgCycleMs ? Math.round(m.avgCycleMs / 1000) + 's avg' : 'no cycles yet';
    metricsSummaryEl.textContent = m.totalCompleted + ' completed · ' + avgSec;
  } catch {
    // Ignore metrics fetch error
  }
}

function filteredTickets(snapshot: Snapshot): Snapshot['tickets'] {
  const query = filterEl.value.trim().toLowerCase();
  return snapshot.tickets.filter((t) => {
    if (selectedSpec !== 'all' && t.spec !== selectedSpec) return false;
    if (!query) return true;
    return [t.key, t.id, t.title, t.spec, t.implementedIn, t.branch, t.scope.join(' ')]
      .some((s) => s.toLowerCase().includes(query));
  });
}

async function moveTicket(id: string, to: string) {
  const snap = await moveTicketApi(id, to);
  if (!snap) return;
  render(snap);
  if (snap.warning) {
    showToast(snap.warning, true);
  } else if (snap.spawn) {
    showToast(
      snap.spawn.ok
        ? (snap.spawn.reused ? 'Reused agent ' : 'Spawned agent ') + (snap.spawn.conversationId ?? '') + ' in ' + (snap.spawn.branch ?? '')
        : 'Auto-spawn skipped: ' + (snap.spawn.error ?? ''),
      !snap.spawn.ok,
    );
  }
}

async function spawnAgent(id: string, modelOverride?: string) {
  const snap = await spawnAgentApi(id, modelOverride);
  if (snap.tickets) render(snap);
  if (snap.spawn) {
    const retryAction =
      !snap.spawn.ok && snap.spawn.fallbackSuggested
        ? {
            label: 'Retry ' + snap.spawn.fallbackSuggested,
            onClick: () => void spawnAgent(id, snap.spawn.fallbackSuggested),
          }
        : null;
    showToast(
      snap.spawn.ok
        ? (snap.spawn.reused ? 'Agent already active: ' : 'Spawned agent ') + (snap.spawn.conversationId ?? '') + ' in ' + (snap.spawn.branch ?? '')
        : 'Spawn failed: ' + (snap.spawn.error ?? ''),
      !snap.spawn.ok,
      retryAction,
    );
  }
}

async function spawnWave() {
  const snap = await spawnWaveApi();
  if (!snap) return;
  render(snap);
  const count = Array.isArray(snap.spawned) ? snap.spawned.filter((s) => s.ok).length : 0;
  showToast('Wave spawned ' + count + ' ticket(s)');
}

async function mergeTicketWorktree(id: string) {
  const result = await mergeTicketApi(id);
  if (result.ok) {
    reviewCache.delete(id);
    render(result.data);
    showToast('Merged ' + id + ' (' + (result.data.merged ? result.data.merged.commit : '') + ')');
  } else {
    showToast('Merge blocked: ' + result.error, true);
  }
}

async function saveTicketEdits(id: string, patch: TicketEdits) {
  const result = await saveTicketEditsApi(id, patch);
  if (result.ok) {
    editingTicketId = null;
    render(result.data);
    showToast('Updated ' + id);
  } else {
    showToast('Update failed: ' + result.error, true);
  }
}

async function triggerManualHandoff(id: string) {
  const result = await triggerManualHandoffApi(id);
  if (result.ok) {
    render(result.data);
    showToast('Marked ' + id + ' handoff ready');
  } else {
    showToast('Handoff failed: ' + result.error, true);
  }
}

async function toggleAutoSpawn() {
  const next = !(latest && latest.automation && latest.automation.autoSpawn);
  const snap = await updateConfigApi({ autoSpawn: next });
  if (snap) render(snap);
}

async function setAgentModel(model: string) {
  const snap = await updateConfigApi({ model });
  if (snap) render(snap);
}

async function pruneDoneTickets() {
  const snap = await pruneDoneApi();
  if (snap) render(snap);
}

async function createBacklogItem(title: string) {
  const snap = await createBacklogApi(title);
  if (snap) {
    backlogInputEl.value = '';
    render(snap);
  }
}

function drawDrawer() {
  renderDrawer({
    backdropEl: drawerBackdropEl,
    keyEl: drawerKeyEl,
    bodyEl: drawerBodyEl,
    latest,
    selectedTicketId,
    editingTicketId,
    reviewCache,
    actions: {
      spawnAgent,
      triggerManualHandoff,
      mergeTicketWorktree,
      saveTicketEdits,
      moveTicket,
      toggleEdit: (id: string) => {
        editingTicketId = editingTicketId === id ? null : id;
        drawDrawer();
      },
      selectTicket: (id: string) => {
        selectedTicketId = id;
        drawDrawer();
      },
      clearSelected: () => {
        selectedTicketId = null;
      },
      getSelectedId: () => selectedTicketId,
      rerenderDrawer: drawDrawer,
    },
  });
}

function render(snapshot: Snapshot) {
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
  viewGraphBtn.setAttribute('aria-pressed', String(viewMode === 'graph'));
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
      if (latest) render(latest);
    });
  }

  const items = filteredTickets(snapshot);
  const viewRenderer = VIEWS[viewMode] ?? VIEWS.board;
  viewRenderer({
    workspaceEl,
    items,
    latest,
    selectedTicketId,
    getDraggedId: () => draggedTicketId,
    clearDraggedId: () => { draggedTicketId = null; },
    onMoveTicket: moveTicket,
  });

  for (const elNode of workspaceEl.querySelectorAll('[data-ticket-id]')) {
    const id = elNode.getAttribute('data-ticket-id');
    elNode.addEventListener('click', () => {
      selectedTicketId = id;
      if (latest) render(latest);
    });
    elNode.addEventListener('dragstart', () => {
      draggedTicketId = id;
    });
  }
  drawDrawer();
}

const palette = createCommandPalette({
  dialogEl: el<HTMLDialogElement>('cmd-dialog'),
  inputEl: el<HTMLInputElement>('cmd-input'),
  listEl: el<HTMLElement>('cmd-list'),
  getItems: (query: string) => {
    const q = query.trim().toLowerCase();
    const actions = [
      { label: 'Action: Toggle Auto-spawn', hint: 'Automation', run: () => void toggleAutoSpawn() },
      { label: 'Action: Spawn Ready Wave', hint: 'Worktrees', run: () => void spawnWave() },
      { label: 'Action: Prune Completed', hint: 'Cleanup', run: () => void pruneDoneTickets() },
      { label: 'Action: Toggle Live Logs', hint: 'O', run: () => setLogsOpen(!logsOpen) },
      { label: 'View: Board / List / Backlog / Graph', hint: 'B / L / G / D', run: () => viewGraphBtn.click() },
    ];
    const ticketItems = latest
      ? latest.tickets.map((t) => ({
          label: t.key + ': ' + t.title,
          hint: t.status,
          run: () => {
            selectedTicketId = t.id;
            if (latest) render(latest);
          },
        }))
      : [];
    return [...actions, ...ticketItems]
      .filter((item) => !q || item.label.toLowerCase().includes(q) || item.hint.toLowerCase().includes(q))
      .slice(0, 14);
  },
});

function setViewMode(mode: ViewMode) {
  viewMode = mode;
  localStorage.setItem('ticketsViewMode', mode);
  if (latest) render(latest);
}

backlogFormEl.addEventListener('submit', (e) => {
  e.preventDefault();
  const title = backlogInputEl.value.trim();
  if (title) void createBacklogItem(title);
});
viewBoardBtn.addEventListener('click', () => setViewMode('board'));
viewListBtn.addEventListener('click', () => setViewMode('list'));
viewBacklogBtn.addEventListener('click', () => setViewMode('backlog'));
viewGraphBtn.addEventListener('click', () => setViewMode('graph'));
spawnWaveBtn.addEventListener('click', () => { void spawnWave(); });
autoSpawnBtn.addEventListener('click', () => { void toggleAutoSpawn(); });
notifyBtn.addEventListener('click', async () => {
  if (typeof Notification === 'undefined') {
    showToast('Browser notifications not supported here', true);
    return;
  }
  if (!alertsEnabled && Notification.permission !== 'granted') {
    const perm = await Notification.requestPermission();
    if (perm !== 'granted') {
      showToast('Notification permission denied', true);
      return;
    }
  }
  alertsEnabled = !alertsEnabled;
  localStorage.setItem('ticketsAlerts', String(alertsEnabled));
  updateNotifyButton();
});
cmdBtn.addEventListener('click', () => palette.open());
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
drawerCloseEl.addEventListener('click', () => { selectedTicketId = null; editingTicketId = null; if (latest) render(latest); });
drawerBackdropEl.addEventListener('click', (e) => {
  if (e.target === drawerBackdropEl) { selectedTicketId = null; editingTicketId = null; if (latest) render(latest); }
});

connectEvents({
  onOpen: () => {
    liveEl.classList.add('connected');
    liveLabelEl.textContent = 'Live';
    void refreshMetrics();
  },
  onLogs: (entries) => {
    logLines.length = 0;
    logEntriesEl.innerHTML = '';
    for (const entry of entries) appendLogEntry(entry, true);
  },
  onLog: (entry) => {
    appendLogEntry(entry, true);
    maybeNotify(entry);
    if (entry.event === 'agent.handoff' || entry.event === 'ticket.merge' || entry.event === 'ticket.finalize') {
      void refreshMetrics();
    }
  },
  onSnapshot: (snapshot) => render(snapshot),
  onError: () => {
    liveEl.classList.remove('connected');
    liveLabelEl.textContent = 'Reconnecting';
  },
});
