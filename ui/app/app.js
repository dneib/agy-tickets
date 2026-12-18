import {
    connectEvents,
    createBacklogApi,
    mergeTicketApi,
    moveTicketApi,
    pruneDoneApi,
    saveTicketEditsApi,
    sendFollowupApi,
    spawnAgentApi,
    spawnWaveApi,
    triggerManualHandoffApi,
    updateConfigApi,
} from '../api/api.js';
import { createDrawer } from '../drawer/drawer.js';
import {
    applyRovingTabindex,
    attachWorkspaceNavigation,
    getWorkspaceTicketFocusEl,
    stepWorkspaceTicket,
} from '../keyboard/roving-nav.js';
import { createShortcutsDialog } from '../keyboard/shortcuts-dialog.js';
import { createShortcutManager, isEditableTarget } from '../keyboard/shortcuts.js';
import { createLogPanel } from '../logs/logs.js';
import { createNotifier } from '../notifications/notifications.js';
import { createCommandPalette } from '../palette/palette.js';
import {
    cloneTemplate,
    createToast,
    esc,
    loadTemplates,
    relTime,
    shortSpec,
    withPending,
} from '../ui-helpers/ui-helpers.js';
import { renderBacklog } from '../views/backlog/backlog.js';
import { renderBoard } from '../views/board/board.js';
import { renderList } from '../views/list/list.js';
/** Typed element lookup that fails loudly if a required node is missing. */
function el(id) {
    const node = document.querySelector(`#${id}`);
    if (!node) throw new Error('Missing element #' + id);
    return node;
}
const [
    boardTemplates,
    listTemplates,
    backlogTemplates,
    drawerTemplates,
    paletteTemplates,
    shortcutsTemplates,
    helperTemplates,
] = await Promise.all([
    loadTemplates('views/board/board.html'),
    loadTemplates('views/list/list.html'),
    loadTemplates('views/backlog/backlog.html'),
    loadTemplates('drawer/drawer.html'),
    loadTemplates('palette/palette.html'),
    loadTemplates('keyboard/shortcuts-dialog.html'),
    loadTemplates('ui-helpers/ui-helpers.html'),
]);
document.querySelector('#drawer-host')?.replaceChildren(cloneTemplate(drawerTemplates, 'drawer'));
document
    .querySelector('#palette-host')
    ?.replaceChildren(cloneTemplate(paletteTemplates, 'palette'));
document
    .querySelector('#shortcuts-host')
    ?.replaceChildren(cloneTemplate(shortcutsTemplates, 'shortcuts-dialog'));
document.querySelector('#toast-host')?.replaceChildren(cloneTemplate(helperTemplates, 'toast'));
const workspaceEl = el('workspace');
const projectNameEl = el('project-name');
const cycleTextEl = el('cycle-text');
const ringFillEl = el('ring-fill');
const liveEl = el('live');
const liveLabelEl = el('live-label');
const updatedEl = el('updated');
const filterEl = el('filter');
const specPillsEl = el('spec-pills');
const viewBoardBtn = el('view-board');
const viewListBtn = el('view-list');
const viewBacklogBtn = el('view-backlog');
const themeSystemBtn = el('theme-system');
const themeLightBtn = el('theme-light');
const themeDarkBtn = el('theme-dark');
const backlogCountEl = el('backlog-count');
const backlogBarEl = el('backlog-bar');
const backlogFormEl = el('backlog-form');
const backlogInputEl = el('backlog-input');
const modelSelectEl = el('model-select');
const spawnWaveBtn = el('spawn-wave-btn');
const autoSpawnBtn = el('auto-spawn-btn');
const notifyBtn = el('notify-btn');
const logsBtn = el('logs-btn');
const cmdBtn = el('cmd-btn');
const shortcutsBtn = el('shortcuts-btn');
const logsCountEl = el('logs-count');
const metricsSummaryEl = el('metrics-summary');
const logPanelEl = el('log-panel');
const logEntriesEl = el('log-entries');
const logsClearBtn = el('logs-clear');
const logsCloseBtn = el('logs-close');
const pruneDoneBtn = el('prune-done');
const drawerBackdropEl = el('drawer-backdrop');
const drawerKeyEl = el('drawer-key');
const drawerBodyEl = el('drawer-body');
const drawerCloseEl = el('drawer-close');
const showToast = createToast(el('toast'));
const VIEWS = {
    board: (opts) => renderBoard({ ...opts, templates: boardTemplates }),
    list: (opts) => renderList({ ...opts, templates: listTemplates }),
    backlog: (opts) => renderBacklog({ ...opts, templates: backlogTemplates }),
};
let latest = null;
const savedViewMode = localStorage.getItem('ticketsViewMode');
let viewMode = savedViewMode && savedViewMode in VIEWS ? savedViewMode : 'board';
let selectedSpec = 'all';
let selectedTicketId = null;
let focusedTicketId = null;
let editingTicketId = null;
let draggedTicketId = null;
const savedTheme = localStorage.getItem('ticketsTheme');
let themeMode = savedTheme === 'light' || savedTheme === 'dark' ? savedTheme : 'system';
function applyTheme(next) {
    themeMode = next === 'light' || next === 'dark' ? next : 'system';
    if (themeMode === 'system') {
        delete document.documentElement.dataset.theme;
        localStorage.removeItem('ticketsTheme');
    } else {
        document.documentElement.dataset.theme = themeMode;
        localStorage.setItem('ticketsTheme', themeMode);
    }
    themeSystemBtn.setAttribute('aria-pressed', String(themeMode === 'system'));
    themeLightBtn.setAttribute('aria-pressed', String(themeMode === 'light'));
    themeDarkBtn.setAttribute('aria-pressed', String(themeMode === 'dark'));
}
applyTheme(themeMode);
const logPanel = createLogPanel({
    panelEl: logPanelEl,
    entriesEl: logEntriesEl,
    countEl: logsCountEl,
    toggleBtn: logsBtn,
    clearBtn: logsClearBtn,
    closeBtn: logsCloseBtn,
    metricsEl: metricsSummaryEl,
});
const notifier = createNotifier({ notifyBtn, showToast });
const reviewCache = new Map();
function closeDrawer() {
    const prevId = selectedTicketId;
    const focusInsideDrawer =
        document.activeElement instanceof Node && drawerBackdropEl.contains(document.activeElement);
    selectedTicketId = null;
    editingTicketId = null;
    if (prevId) focusedTicketId = prevId;
    if (latest) render(latest);
    if (focusInsideDrawer && prevId) {
        getWorkspaceTicketFocusEl(workspaceEl, prevId)?.focus({ preventScroll: true });
    }
}
const drawer = createDrawer({
    backdropEl: drawerBackdropEl,
    keyEl: drawerKeyEl,
    bodyEl: drawerBodyEl,
    closeEl: drawerCloseEl,
    reviewCache,
    actions: {
        spawnAgent,
        sendFollowup,
        triggerManualHandoff,
        mergeTicketWorktree,
        saveTicketEdits,
        moveTicket,
        closeDrawer,
        toggleEdit: (id) => {
            editingTicketId = editingTicketId === id ? null : id;
            drawDrawer();
        },
        selectTicket: (id) => {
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
function filteredTickets(snapshot) {
    const query = filterEl.value.trim().toLowerCase();
    return snapshot.tickets.filter((t) => {
        if (selectedSpec !== 'all' && t.spec !== selectedSpec) return false;
        if (!query) return true;
        return [t.key, t.id, t.title, t.spec, t.implementedIn, t.branch, t.scope.join(' ')].some(
            (s) => s.toLowerCase().includes(query),
        );
    });
}
async function moveTicket(id, to) {
    const result = await moveTicketApi(id, to);
    if (!result.ok) {
        showToast('Move failed: ' + result.error, true);
        return;
    }
    const snap = result.data;
    render(snap);
    if (snap.warning) {
        showToast(snap.warning, true);
    } else if (snap.spawn) {
        showToast(
            snap.spawn.ok
                ? (snap.spawn.reused ? 'Reused agent ' : 'Spawned agent ') +
                      (snap.spawn.conversationId ?? '') +
                      ' in ' +
                      (snap.spawn.branch ?? '')
                : 'Auto-spawn skipped: ' + (snap.spawn.error ?? ''),
            !snap.spawn.ok,
        );
    }
}
async function spawnAgent(id, modelOverride) {
    const result = await spawnAgentApi(id, modelOverride);
    const snap = result.data;
    if (snap && snap.tickets) render(snap);
    if (snap && snap.spawn) {
        const retryAction =
            !snap.spawn.ok && snap.spawn.fallbackSuggested
                ? {
                      label: 'Retry ' + snap.spawn.fallbackSuggested,
                      onClick: () => void spawnAgent(id, snap.spawn.fallbackSuggested),
                  }
                : null;
        showToast(
            snap.spawn.ok
                ? (snap.spawn.reused ? 'Agent already active: ' : 'Spawned agent ') +
                      (snap.spawn.conversationId ?? '') +
                      ' in ' +
                      (snap.spawn.branch ?? '')
                : 'Spawn failed: ' + (snap.spawn.error ?? ''),
            !snap.spawn.ok,
            retryAction,
        );
    } else if (!result.ok) {
        showToast('Spawn failed: ' + (result.error ?? 'Unknown error'), true);
    }
}
async function spawnWave() {
    const result = await spawnWaveApi();
    if (!result.ok) {
        showToast('Spawn wave failed: ' + result.error, true);
        return;
    }
    const snap = result.data;
    render(snap);
    const count = Array.isArray(snap.spawned) ? snap.spawned.filter((s) => s.ok).length : 0;
    showToast('Wave spawned ' + count + ' ticket(s)');
}
async function mergeTicketWorktree(id) {
    const result = await mergeTicketApi(id);
    if (result.ok) {
        reviewCache.delete(id);
        render(result.data);
        showToast(
            'Merged ' + id + ' (' + (result.data.merged ? result.data.merged.commit : '') + ')',
        );
    } else {
        showToast('Merge blocked: ' + result.error, true);
    }
}
async function saveTicketEdits(id, patch) {
    const result = await saveTicketEditsApi(id, patch);
    if (result.ok) {
        editingTicketId = null;
        render(result.data);
        showToast('Updated ' + id);
    } else {
        showToast('Update failed: ' + result.error, true);
    }
}
async function sendFollowup(id, message) {
    const result = await sendFollowupApi(id, message);
    if (result.ok) {
        showToast('Sent follow-up to ' + id);
    } else {
        showToast('Follow-up failed: ' + result.error, true);
    }
}
async function triggerManualHandoff(id) {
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
    const result = await updateConfigApi({ autoSpawn: next });
    if (!result.ok) {
        showToast('Config update failed: ' + result.error, true);
        return;
    }
    render(result.data);
}
async function setAgentModel(model) {
    const result = await updateConfigApi({ model });
    if (!result.ok) {
        showToast('Model update failed: ' + result.error, true);
        return;
    }
    render(result.data);
}
async function pruneDoneTickets() {
    const result = await pruneDoneApi();
    if (!result.ok) {
        showToast('Prune failed: ' + result.error, true);
        return;
    }
    render(result.data);
}
async function createBacklogItem(title) {
    const result = await createBacklogApi(title);
    if (!result.ok) {
        showToast('Create backlog failed: ' + result.error, true);
        return;
    }
    backlogInputEl.value = '';
    render(result.data);
}
function drawDrawer() {
    drawer.render({
        latest,
        selectedTicketId,
        editingTicketId,
    });
}
function render(snapshot) {
    const activeEl = document.activeElement;
    const prevSpec =
        activeEl instanceof Element && specPillsEl.contains(activeEl)
            ? activeEl.getAttribute('data-spec')
            : null;
    const prevWorkspaceHost =
        activeEl instanceof Element && workspaceEl.contains(activeEl)
            ? activeEl.closest('[data-ticket-id]')
            : null;
    const prevWorkspaceTicketId = prevWorkspaceHost?.getAttribute('data-ticket-id') ?? null;
    const prevPromoteFocus = Boolean(
        activeEl instanceof Element && activeEl.hasAttribute('data-promote-id'),
    );

    latest = snapshot;
    projectNameEl.textContent = snapshot.projectName;
    const activeTotal = snapshot.counts.todo + snapshot.counts.inProgress + snapshot.counts.done;
    const backlogSuffix =
        snapshot.counts.backlog > 0 ? ' · ' + snapshot.counts.backlog + ' backlog' : '';
    cycleTextEl.innerHTML =
        '<strong>' +
        snapshot.counts.done +
        ' / ' +
        activeTotal +
        '</strong> · ' +
        snapshot.percentDone +
        '% · ' +
        snapshot.counts.inProgress +
        ' active' +
        backlogSuffix;
    ringFillEl.style.strokeDashoffset = String(47.12 * (1 - snapshot.percentDone / 100));
    updatedEl.textContent = 'Synced ' + new Date(snapshot.generatedAt).toLocaleTimeString();
    viewBoardBtn.setAttribute('aria-pressed', String(viewMode === 'board'));
    viewListBtn.setAttribute('aria-pressed', String(viewMode === 'list'));
    viewBacklogBtn.setAttribute('aria-pressed', String(viewMode === 'backlog'));
    backlogBarEl.hidden = viewMode !== 'backlog';
    backlogCountEl.textContent = String(snapshot.counts.backlog);
    const autoOn = Boolean(snapshot.automation && snapshot.automation.autoSpawn);
    const agReady = Boolean(snapshot.automation && snapshot.automation.antigravityReady);
    const activeModel =
        (snapshot.automation && snapshot.automation.model) || 'gemini-4-hydrogen-medium';
    if (activeModel && ![...modelSelectEl.options].some((opt) => opt.value === activeModel)) {
        const opt = document.createElement('option');
        opt.value = activeModel;
        opt.textContent = activeModel + ' (custom)';
        modelSelectEl.appendChild(opt);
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
    const specButtons = [
        '<button type="button" class="spec-chip" data-spec="all" aria-pressed="' +
            (selectedSpec === 'all') +
            '">All specs</button>',
    ].concat(
        snapshot.specs.map(
            (s) =>
                '<button type="button" class="spec-chip" data-spec="' +
                esc(s) +
                '" aria-pressed="' +
                (selectedSpec === s) +
                '">' +
                esc(shortSpec(s)) +
                '</button>',
        ),
    );
    specPillsEl.innerHTML = specButtons.join('');

    const items = filteredTickets(snapshot);
    const viewRenderer = VIEWS[viewMode] ?? VIEWS.board;
    viewRenderer({
        workspaceEl,
        items,
        latest,
        selectedTicketId,
        getDraggedId: () => draggedTicketId,
        clearDraggedId: () => {
            draggedTicketId = null;
        },
        onMoveTicket: moveTicket,
    });

    const activeTicketEl = applyRovingTabindex(workspaceEl, viewMode, focusedTicketId);
    if (activeTicketEl) {
        const activeId = activeTicketEl.closest('[data-ticket-id]')?.getAttribute('data-ticket-id');
        if (activeId) focusedTicketId = activeId;
    }

    if (prevSpec !== null) {
        specPillsEl
            .querySelector(`[data-spec="${CSS.escape(prevSpec)}"]`)
            ?.focus({ preventScroll: true });
    } else if (prevWorkspaceTicketId) {
        const host = workspaceEl.querySelector(
            `[data-ticket-id="${CSS.escape(prevWorkspaceTicketId)}"]`,
        );
        const restoreTarget = prevPromoteFocus
            ? host?.querySelector('[data-promote-id]')
            : getWorkspaceTicketFocusEl(workspaceEl, prevWorkspaceTicketId);
        (restoreTarget ?? activeTicketEl)?.focus({ preventScroll: true });
    }

    drawDrawer();
}
const palette = createCommandPalette({
    dialogEl: el('cmd-dialog'),
    inputEl: el('cmd-input'),
    listEl: el('cmd-list'),
    getItems: (query) => {
        const q = query.trim().toLowerCase();
        const actions = [
            {
                label: 'Action: Toggle Auto-spawn',
                hint: 'Automation',
                run: () => void toggleAutoSpawn(),
            },
            { label: 'Action: Spawn Ready Wave', hint: 'Worktrees', run: () => void spawnWave() },
            {
                label: 'Action: Prune Completed',
                hint: 'Cleanup',
                run: () => void pruneDoneTickets(),
            },
            {
                label: 'Action: Toggle Live Logs',
                hint: 'Logs',
                run: () => logPanel.setOpen(!logPanel.isOpen()),
            },
            {
                label: 'Action: Keyboard Shortcuts',
                hint: 'Config',
                run: () => shortcutsDialog.open(),
            },
            { label: 'View: Board', hint: 'Kanban', run: () => setViewMode('board') },
            { label: 'View: List', hint: 'Grouped', run: () => setViewMode('list') },
            { label: 'View: Backlog', hint: 'Queue', run: () => setViewMode('backlog') },
            { label: 'Theme: System', hint: 'Appearance', run: () => applyTheme('system') },
            { label: 'Theme: Light', hint: 'Appearance', run: () => applyTheme('light') },
            { label: 'Theme: Dark', hint: 'Appearance', run: () => applyTheme('dark') },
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
            .filter(
                (item) =>
                    !q ||
                    item.label.toLowerCase().includes(q) ||
                    item.hint.toLowerCase().includes(q),
            )
            .slice(0, 14);
    },
});
const shortcutManager = createShortcutManager({
    onChange: () => shortcutManager.syncAriaKeyShortcuts(),
});
shortcutManager.syncAriaKeyShortcuts();
const shortcutsDialog = createShortcutsDialog({
    dialogEl: el('shortcuts-dialog'),
    groupsEl: el('shortcuts-groups'),
    resetBtn: el('shortcuts-reset'),
    closeBtn: el('shortcuts-close'),
    manager: shortcutManager,
});
attachWorkspaceNavigation({
    workspaceEl,
    getViewMode: () => viewMode,
    onFocusTicket: (id) => {
        focusedTicketId = id;
    },
});

function stepDrawerTicket(delta) {
    if (!latest || !selectedTicketId) return;
    const items = filteredTickets(latest);
    if (!items.length) return;
    const idx = items.findIndex((t) => t.id === selectedTicketId);
    const nextIdx = idx === -1 ? 0 : (idx + delta + items.length) % items.length;
    selectedTicketId = items[nextIdx].id;
    focusedTicketId = selectedTicketId;
    editingTicketId = null;
    render(latest);
}

const SHORTCUT_HANDLERS = {
    palette: () => {
        if (palette.isOpen()) palette.close();
        else palette.open();
    },
    filter: () => {
        filterEl.focus();
        filterEl.select();
    },
    nextTicket: () => {
        if (drawer.isOpen()) stepDrawerTicket(1);
        else {
            const id = stepWorkspaceTicket(workspaceEl, viewMode, focusedTicketId, 1);
            if (id) focusedTicketId = id;
        }
    },
    prevTicket: () => {
        if (drawer.isOpen()) stepDrawerTicket(-1);
        else {
            const id = stepWorkspaceTicket(workspaceEl, viewMode, focusedTicketId, -1);
            if (id) focusedTicketId = id;
        }
    },
    toggleLogs: () => logPanel.setOpen(!logPanel.isOpen()),
    help: () => {
        if (shortcutsDialog.isOpen()) shortcutsDialog.close();
        else shortcutsDialog.open();
    },
    drawerFollowup: () => {
        const input = drawerBodyEl.querySelector('#followup-input');
        if (input instanceof HTMLInputElement) input.focus();
    },
    drawerEdit: () => drawerBodyEl.querySelector('#drawer-edit-btn')?.click(),
};

document.addEventListener('keydown', (e) => {
    if (shortcutsDialog.isOpen()) return;
    const drawerOpen = drawer.isOpen();
    const action = shortcutManager.matchEvent(e, { drawerOpen });

    if (action === 'palette') {
        e.preventDefault();
        SHORTCUT_HANDLERS.palette();
        return;
    }
    if (palette.isOpen()) return;

    if (action && SHORTCUT_HANDLERS[action]) {
        e.preventDefault();
        SHORTCUT_HANDLERS[action]();
        return;
    }

    if (drawerOpen) return;

    if (e.key === 'Escape' && selectedTicketId) {
        closeDrawer();
        return;
    }

    if (
        !e.defaultPrevented &&
        !e.metaKey &&
        !e.ctrlKey &&
        !e.altKey &&
        ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(e.key) &&
        !isEditableTarget(e.target) &&
        !(e.target instanceof Element && workspaceEl.contains(e.target)) &&
        !(e.target instanceof Element && logPanelEl.contains(e.target))
    ) {
        const target = applyRovingTabindex(workspaceEl, viewMode, focusedTicketId);
        if (target) {
            e.preventDefault();
            target.focus({ preventScroll: true });
            target.scrollIntoView({ block: 'nearest', inline: 'nearest' });
            const id = target.closest('[data-ticket-id]')?.getAttribute('data-ticket-id');
            if (id) focusedTicketId = id;
        }
    }
});

filterEl.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    e.preventDefault();
    if (filterEl.value) {
        filterEl.value = '';
        if (latest) render(latest);
    } else {
        filterEl.blur();
        applyRovingTabindex(workspaceEl, viewMode, focusedTicketId)?.focus({ preventScroll: true });
    }
});
function setViewMode(mode) {
    viewMode = mode;
    localStorage.setItem('ticketsViewMode', mode);
    if (latest) render(latest);
}
backlogFormEl.addEventListener('submit', (e) => {
    e.preventDefault();
    const title = backlogInputEl.value.trim();
    const submitBtn = backlogFormEl.querySelector('button[type="submit"]');
    if (title) void withPending(submitBtn, () => createBacklogItem(title));
});
viewBoardBtn.addEventListener('click', () => setViewMode('board'));
viewListBtn.addEventListener('click', () => setViewMode('list'));
viewBacklogBtn.addEventListener('click', () => setViewMode('backlog'));
themeSystemBtn.addEventListener('click', () => applyTheme('system'));
themeLightBtn.addEventListener('click', () => applyTheme('light'));
themeDarkBtn.addEventListener('click', () => applyTheme('dark'));
spawnWaveBtn.addEventListener('click', () => {
    void withPending(spawnWaveBtn, () => spawnWave());
});
autoSpawnBtn.addEventListener('click', () => {
    void toggleAutoSpawn();
});
cmdBtn.addEventListener('click', () => palette.open());
shortcutsBtn.addEventListener('click', () => shortcutsDialog.open());
modelSelectEl.addEventListener('change', () => {
    void setAgentModel(modelSelectEl.value);
});
pruneDoneBtn.addEventListener('click', () => {
    void withPending(pruneDoneBtn, () => pruneDoneTickets());
});
filterEl.addEventListener('input', () => {
    if (latest) render(latest);
});
specPillsEl.addEventListener('click', (e) => {
    const target = e.target instanceof Element ? e.target.closest('[data-spec]') : null;
    if (!target) return;
    selectedSpec = target.getAttribute('data-spec') || 'all';
    if (latest) render(latest);
});
workspaceEl.addEventListener('click', (e) => {
    const target = e.target instanceof Element ? e.target.closest('[data-ticket-id]') : null;
    if (!target) return;
    const id = target.getAttribute('data-ticket-id');
    selectedTicketId = id;
    if (id) focusedTicketId = id;
    if (latest) render(latest);
});
workspaceEl.addEventListener('dragstart', (e) => {
    const target = e.target instanceof Element ? e.target.closest('[data-ticket-id]') : null;
    if (!target) return;
    draggedTicketId = target.getAttribute('data-ticket-id');
    target.classList.add('dragging');
});
workspaceEl.addEventListener('dragend', (e) => {
    const target = e.target instanceof Element ? e.target.closest('[data-ticket-id]') : null;
    if (target) target.classList.remove('dragging');
});
connectEvents({
    onOpen: () => {
        liveEl.classList.add('connected');
        liveLabelEl.textContent = 'Live';
        void logPanel.refreshMetrics();
    },
    onLogs: (entries) => logPanel.replaceAll(entries),
    onLog: (entry) => {
        logPanel.append(entry, true);
        notifier.maybeNotify(entry);
        if (
            entry.event === 'agent.handoff' ||
            entry.event === 'ticket.merge' ||
            entry.event === 'ticket.finalize' ||
            entry.event === 'fs.change'
        ) {
            const ticketId = entry.fields['ticket'];
            if (typeof ticketId === 'string') reviewCache.delete(ticketId);
            else reviewCache.clear();
        }
        if (
            entry.event === 'agent.handoff' ||
            entry.event === 'ticket.merge' ||
            entry.event === 'ticket.finalize'
        ) {
            void logPanel.refreshMetrics();
        }
    },
    onSnapshot: (snapshot) => render(snapshot),
    onError: () => {
        liveEl.classList.remove('connected');
        liveLabelEl.textContent = 'Reconnecting';
    },
});
setInterval(() => {
    for (const node of workspaceEl.querySelectorAll('[data-rel-iso]')) {
        const iso = node.getAttribute('data-rel-iso');
        if (iso) node.textContent = relTime(iso);
    }
}, 30_000);
