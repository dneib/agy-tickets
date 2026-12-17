import { loadReviewApi, loadSpecTextApi } from '../api/api.js';
import { agentBadge, esc, statusIcon } from '../ui-helpers/ui-helpers.js';
export function renderDrawer({
    backdropEl,
    keyEl,
    bodyEl,
    latest,
    selectedTicketId,
    editingTicketId,
    reviewCache,
    actions,
}) {
    if (!latest || !selectedTicketId) {
        delete bodyEl.dataset.ticketId;
        backdropEl.classList.remove('open');
        return;
    }
    const ticket = latest.tickets.find((t) => t.id === selectedTicketId);
    if (!ticket) {
        actions.clearSelected();
        delete bodyEl.dataset.ticketId;
        backdropEl.classList.remove('open');
        return;
    }
    const sameTicket = bodyEl.dataset.ticketId === ticket.id;
    const prevFocus = document.activeElement;
    const prevFocusId =
        sameTicket && prevFocus && bodyEl.contains(prevFocus) && prevFocus.id
            ? prevFocus.id
            : null;
    const prevSelection =
        prevFocusId &&
        typeof prevFocus.selectionStart === 'number' &&
        typeof prevFocus.selectionEnd === 'number'
            ? { start: prevFocus.selectionStart, end: prevFocus.selectionEnd }
            : null;
    const prevFollowupValue = sameTicket
        ? (bodyEl.querySelector('#followup-input')?.value ?? '')
        : '';
    const prevEditValues =
        sameTicket && editingTicketId === ticket.id
            ? {
                  title: bodyEl.querySelector('#edit-title')?.value,
                  scope: bodyEl.querySelector('#edit-scope')?.value,
                  blocked: bodyEl.querySelector('#edit-blocked')?.value,
                  criteria: bodyEl.querySelector('#edit-criteria')?.value,
              }
            : null;
    backdropEl.classList.add('open');
    keyEl.innerHTML =
        statusIcon(ticket.status, ticket.blocked) +
        '<span>' +
        esc(ticket.key) +
        '</span>' +
        '<span class="crumb-sep">·</span>' +
        '<span>' +
        esc(ticket.epic) +
        '</span>';
    const statusBtns = [
        { key: 'backlog', label: 'Backlog' },
        { key: 'todo', label: 'Todo' },
        { key: 'in-progress', label: 'In Progress' },
        { key: 'done', label: 'Done' },
    ];
    const statusBtnsHtml = statusBtns
        .map(
            (opt) =>
                '<button type="button" class="status-opt" data-move-to="' +
                opt.key +
                '" aria-pressed="' +
                (ticket.status === opt.key) +
                '">' +
                statusIcon(opt.key, false) +
                esc(opt.label) +
                '</button>',
        )
        .join('');
    const agentTags = [];
    if (ticket.branch) agentTags.push('<span class="tag">' + esc(ticket.branch) + '</span>');
    if (ticket.conversationId) {
        agentTags.push(agentBadge(ticket, latest));
        agentTags.push(
            '<span class="tag mono">' + esc(ticket.conversationId.slice(0, 12)) + '</span>',
        );
    }
    if (ticket.worktree) agentTags.push('<span class="tag">' + esc(ticket.worktree) + '</span>');
    const spawnBtn =
        ticket.status !== 'done'
            ? '<button type="button" id="drawer-spawn-btn" class="promote-btn"' +
              (ticket.conversationId ? ' disabled' : '') +
              '>' +
              (ticket.conversationId ? 'Agent spawned' : 'Spawn Agent (Worktree)') +
              '</button>'
            : '';
    const handoffBtn =
        ticket.conversationId && ticket.handoff !== 'ready' && ticket.handoff !== 'merged'
            ? '<button type="button" id="drawer-handoff-btn" class="promote-btn">Mark Handoff Ready</button>'
            : '';
    const mergeBtn =
        ticket.worktree && ticket.handoff !== 'merged'
            ? '<button type="button" id="drawer-merge-btn" class="promote-btn">Merge &amp; Finalize</button>'
            : '';
    const editToggleBtn =
        '<button type="button" id="drawer-edit-btn" class="promote-btn">' +
        (editingTicketId === ticket.id ? 'Cancel Edit' : 'Edit') +
        '</button>';
    const followupForm =
        ticket.conversationId && ticket.status !== 'done'
            ? '<form id="drawer-followup-form" class="edit-form" style="margin-top:8px"><div class="tag-row"><input id="followup-input" class="edit-input" placeholder="Send follow-up instruction to agent..." style="flex:1 1 auto" /><button type="submit" class="promote-btn">Send</button></div></form>'
            : '';
    const agentSection =
        agentTags.length || spawnBtn || handoffBtn || mergeBtn
            ? '<div><div class="drawer-section-label">Antigravity Worktree Agent</div><div class="tag-row">' +
              spawnBtn +
              handoffBtn +
              mergeBtn +
              agentTags.join('') +
              '</div>' +
              followupForm +
              '</div>'
            : '';
    const cachedReview = reviewCache.get(ticket.id);
    const reviewSection =
        ticket.worktree && ticket.handoff !== 'merged'
            ? '<div><div class="drawer-section-label">Diff &amp; Merge Readiness</div><div id="review-box" class="review-box">' +
              (cachedReview
                  ? '<div class="tag-row">' +
                    '<span class="tag ' +
                    (cachedReview.clean ? 'ready' : 'blocked') +
                    '">' +
                    (cachedReview.clean
                        ? 'Clean'
                        : 'Dirty (' + cachedReview.dirtyFiles.length + ')') +
                    '</span>' +
                    '<span class="tag">' +
                    cachedReview.aheadCount +
                    ' commit(s) ahead</span>' +
                    '<span class="tag ' +
                    (cachedReview.mergeable ? 'ready' : 'blocked') +
                    '">' +
                    (cachedReview.mergeable ? 'Mergeable' : 'Conflict') +
                    '</span>' +
                    '</div>' +
                    (cachedReview.diffStat
                        ? '<pre class="review-stat mono">' + esc(cachedReview.diffStat) + '</pre>'
                        : '') +
                    (cachedReview.mergeError
                        ? '<span class="tag blocked">' + esc(cachedReview.mergeError) + '</span>'
                        : '')
                  : '<span class="updated-label">Checking worktree...</span>') +
              '</div></div>'
            : '';
    const editFormSection =
        editingTicketId === ticket.id
            ? '<form id="drawer-edit-form" class="edit-form">' +
              '<input id="edit-title" class="edit-input" value="' +
              esc(ticket.title) +
              '" placeholder="Title" />' +
              '<input id="edit-scope" class="edit-input" value="' +
              esc(ticket.scope.join(', ')) +
              '" placeholder="Scope (comma-separated paths)" />' +
              '<input id="edit-blocked" class="edit-input" value="' +
              esc(ticket.blockedBy.join(', ')) +
              '" placeholder="Blocked by (comma-separated IDs)" />' +
              '<textarea id="edit-criteria" class="edit-textarea" placeholder="Acceptance criteria (one per line)">' +
              esc(ticket.criteria.join('\n')) +
              '</textarea>' +
              '<div class="tag-row"><button type="submit" class="promote-btn">Save Changes</button></div>' +
              '</form>'
            : '';
    const commitSection = ticket.implementedIn
        ? '<div><div class="drawer-section-label">Implemented In</div><div class="tag-row"><span class="tag mono">' +
          esc(ticket.implementedIn) +
          '</span></div></div>'
        : '';
    const blockedSection = ticket.blockedBy.length
        ? '<div><div class="drawer-section-label">Blocked By</div><div class="tag-row">' +
          ticket.blockedBy
              .map(
                  (dep) =>
                      '<button type="button" class="spec-chip" data-open-id="' +
                      esc(dep) +
                      '">' +
                      esc(dep) +
                      '</button>',
              )
              .join('') +
          '</div></div>'
        : '';
    const scopeChips = ticket.scope.length
        ? '<div class="tag-row">' +
          ticket.scope.map((s) => '<span class="tag">' + esc(s) + '</span>').join('') +
          '</div>'
        : '<span class="updated-label">No scope files specified</span>';
    const acItems = ticket.criteria.length
        ? '<ul class="ac-list">' +
          ticket.criteria
              .map(
                  (c) =>
                      '<li class="ac-item">' +
                      statusIcon(ticket.status, false) +
                      '<span>' +
                      esc(c) +
                      '</span></li>',
              )
              .join('') +
          '</ul>'
        : '<div class="empty">No acceptance criteria listed</div>';
    const specSection = ticket.spec
        ? '<div><div class="drawer-section-label">Spec · ' +
          esc(ticket.spec) +
          '</div><div id="spec-preview" class="spec-preview">Loading spec...</div></div>'
        : '';
    bodyEl.innerHTML =
        '<div style="display:flex;align-items:flex-start;justify-content:space-between;gap:8px">' +
        '<h2 id="drawer-title" class="drawer-title">' +
        esc(ticket.title) +
        '</h2>' +
        editToggleBtn +
        '</div>' +
        editFormSection +
        '<div><div class="drawer-section-label">Status</div><div class="status-picker">' +
        statusBtnsHtml +
        '</div></div>' +
        agentSection +
        reviewSection +
        commitSection +
        blockedSection +
        '<div><div class="drawer-section-label">Scope</div>' +
        scopeChips +
        '</div>' +
        '<div><div class="drawer-section-label">Acceptance Criteria (' +
        ticket.criteria.length +
        ')</div>' +
        acItems +
        '</div>' +
        specSection;
    bodyEl.dataset.ticketId = ticket.id;
    if (prevFollowupValue) {
        const nextFollowup = document.getElementById('followup-input');
        if (nextFollowup) nextFollowup.value = prevFollowupValue;
    }
    if (prevEditValues) {
        const nextTitle = document.getElementById('edit-title');
        const nextScope = document.getElementById('edit-scope');
        const nextBlocked = document.getElementById('edit-blocked');
        const nextCriteria = document.getElementById('edit-criteria');
        if (nextTitle && typeof prevEditValues.title === 'string') {
            nextTitle.value = prevEditValues.title;
        }
        if (nextScope && typeof prevEditValues.scope === 'string') {
            nextScope.value = prevEditValues.scope;
        }
        if (nextBlocked && typeof prevEditValues.blocked === 'string') {
            nextBlocked.value = prevEditValues.blocked;
        }
        if (nextCriteria && typeof prevEditValues.criteria === 'string') {
            nextCriteria.value = prevEditValues.criteria;
        }
    }
    if (prevFocusId) {
        const nextFocus = document.getElementById(prevFocusId);
        if (nextFocus) {
            nextFocus.focus();
            if (prevSelection && typeof nextFocus.setSelectionRange === 'function') {
                nextFocus.setSelectionRange(prevSelection.start, prevSelection.end);
            }
        }
    }
    document.getElementById('drawer-spawn-btn')?.addEventListener('click', () => {
        void actions.spawnAgent(ticket.id);
    });
    document.getElementById('drawer-handoff-btn')?.addEventListener('click', () => {
        void actions.triggerManualHandoff(ticket.id);
    });
    document.getElementById('drawer-merge-btn')?.addEventListener('click', () => {
        void actions.mergeTicketWorktree(ticket.id);
    });
    document.getElementById('drawer-followup-form')?.addEventListener('submit', (e) => {
        e.preventDefault();
        const input = document.getElementById('followup-input');
        const msg = input && typeof input.value === 'string' ? input.value.trim() : '';
        if (msg && actions.sendFollowup) {
            void actions.sendFollowup(ticket.id, msg);
            input.value = '';
        }
    });
    document.getElementById('drawer-edit-btn')?.addEventListener('click', () => {
        actions.toggleEdit(ticket.id);
    });
    document.getElementById('drawer-edit-form')?.addEventListener('submit', (e) => {
        e.preventDefault();
        const title = document.getElementById('edit-title');
        const scope = document.getElementById('edit-scope');
        const blocked = document.getElementById('edit-blocked');
        const criteria = document.getElementById('edit-criteria');
        void actions.saveTicketEdits(ticket.id, {
            title: title.value,
            scope: scope.value
                .split(',')
                .map((s) => s.trim())
                .filter(Boolean),
            blockedBy: blocked.value
                .split(',')
                .map((s) => s.trim())
                .filter(Boolean),
            criteria: criteria.value
                .split(/\r?\n/)
                .map((s) => s.trim())
                .filter(Boolean),
        });
    });
    if (ticket.worktree && ticket.handoff !== 'merged' && !cachedReview) {
        void loadReviewApi(ticket.id).then((review) => {
            if (review) {
                reviewCache.set(ticket.id, review);
                if (actions.getSelectedId() === ticket.id) actions.rerenderDrawer();
            }
        });
    }
    for (const btn of bodyEl.querySelectorAll('[data-move-to]')) {
        btn.addEventListener('click', () => {
            const to = btn.getAttribute('data-move-to');
            if (to) void actions.moveTicket(ticket.id, to);
        });
    }
    for (const btn of bodyEl.querySelectorAll('[data-open-id]')) {
        btn.addEventListener('click', () => {
            const depId = btn.getAttribute('data-open-id');
            if (depId) actions.selectTicket(depId);
        });
    }
    if (ticket.spec) {
        void loadSpecTextApi(ticket.spec).then((text) => {
            const target = document.getElementById('spec-preview');
            if (target && actions.getSelectedId() === ticket.id) target.textContent = text;
        });
    }
}
