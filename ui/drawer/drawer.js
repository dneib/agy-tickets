import { loadReviewApi, loadSpecTextApi } from '../api/api.js';
import { agentBadge, esc, statusIcon, withPending } from '../ui-helpers/ui-helpers.js';

const STATUS_OPTIONS = [
    { key: 'backlog', label: 'Backlog' },
    { key: 'todo', label: 'Todo' },
    { key: 'in-progress', label: 'In Progress' },
    { key: 'done', label: 'Done' },
];

export function createDrawer({ backdropEl, keyEl, bodyEl, closeEl, reviewCache, actions }) {
    let currentTicketId = null;

    function closeDialog() {
        delete bodyEl.dataset.ticketId;
        currentTicketId = null;
        backdropEl.classList.remove('open');
        if (backdropEl.open) backdropEl.close();
    }

    closeEl.addEventListener('click', () => {
        actions.closeDrawer();
    });

    backdropEl.addEventListener('click', (e) => {
        if (e.target === backdropEl) actions.closeDrawer();
    });

    backdropEl.addEventListener('cancel', (e) => {
        e.preventDefault();
        actions.closeDrawer();
    });

    bodyEl.addEventListener('click', (e) => {
        if (!currentTicketId || !(e.target instanceof Element)) return;
        const ticketId = currentTicketId;

        const moveBtn = e.target.closest('[data-move-to]');
        if (moveBtn instanceof HTMLButtonElement) {
            const to = moveBtn.getAttribute('data-move-to');
            if (to) void withPending(moveBtn, () => actions.moveTicket(ticketId, to));
            return;
        }

        const depBtn = e.target.closest('[data-open-id]');
        if (depBtn) {
            const depId = depBtn.getAttribute('data-open-id');
            if (depId) actions.selectTicket(depId);
            return;
        }

        const btn = e.target.closest('button');
        if (!(btn instanceof HTMLButtonElement)) return;
        if (btn.id === 'drawer-spawn-btn') {
            void withPending(btn, () => actions.spawnAgent(ticketId));
        } else if (btn.id === 'drawer-handoff-btn') {
            void withPending(btn, () => actions.triggerManualHandoff(ticketId));
        } else if (btn.id === 'drawer-merge-btn') {
            void withPending(btn, () => actions.mergeTicketWorktree(ticketId));
        } else if (btn.id === 'drawer-edit-btn') {
            actions.toggleEdit(ticketId);
        }
    });

    bodyEl.addEventListener('submit', (e) => {
        if (!currentTicketId || !(e.target instanceof HTMLFormElement)) return;
        const ticketId = currentTicketId;

        if (e.target.id === 'drawer-followup-form') {
            e.preventDefault();
            const input = bodyEl.querySelector('#followup-input');
            const msg = input instanceof HTMLInputElement ? input.value.trim() : '';
            if (msg && actions.sendFollowup) {
                const submitBtn = e.target.querySelector('button[type="submit"]');
                void withPending(submitBtn, () => actions.sendFollowup(ticketId, msg));
                input.value = '';
            }
            return;
        }

        if (e.target.id === 'drawer-edit-form') {
            e.preventDefault();
            const title = bodyEl.querySelector('#edit-title');
            const scope = bodyEl.querySelector('#edit-scope');
            const blocked = bodyEl.querySelector('#edit-blocked');
            const criteria = bodyEl.querySelector('#edit-criteria');
            const submitBtn = e.target.querySelector('button[type="submit"]');
            void withPending(submitBtn, () =>
                actions.saveTicketEdits(ticketId, {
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
                }),
            );
        }
    });

    function render({ latest, selectedTicketId, editingTicketId }) {
        if (!latest || !selectedTicketId) {
            closeDialog();
            return;
        }
        const ticket = latest.tickets.find((t) => t.id === selectedTicketId);
        if (!ticket) {
            actions.clearSelected();
            closeDialog();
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

        const wasOpen = backdropEl.open;
        currentTicketId = ticket.id;
        backdropEl.classList.add('open');
        if (!wasOpen) backdropEl.showModal();

        keyEl.innerHTML =
            `${statusIcon(ticket.status, ticket.blocked)}` +
            `<span>${esc(ticket.key)}</span>` +
            `<span class="crumb-sep" aria-hidden="true">·</span>` +
            `<span>${esc(ticket.epic)}</span>`;

        const statusBtnsHtml = STATUS_OPTIONS.map(
            (opt) =>
                `<button type="button" class="status-opt" data-move-to="${opt.key}" aria-pressed="${ticket.status === opt.key}">` +
                `${statusIcon(opt.key, false)}${esc(opt.label)}</button>`,
        ).join('');

        const agentTags = [];
        if (ticket.branch) agentTags.push(`<span class="tag">${esc(ticket.branch)}</span>`);
        if (ticket.conversationId) {
            agentTags.push(agentBadge(ticket, latest));
            agentTags.push(
                `<span class="tag mono">${esc(ticket.conversationId.slice(0, 12))}</span>`,
            );
        }
        if (ticket.worktree) agentTags.push(`<span class="tag">${esc(ticket.worktree)}</span>`);

        const spawnBtn =
            ticket.status !== 'done'
                ? `<button type="button" id="drawer-spawn-btn" class="btn"${ticket.conversationId ? ' disabled' : ''}>` +
                  `${ticket.conversationId ? 'Agent spawned' : 'Spawn Agent (Worktree)'}</button>`
                : '';
        const handoffBtn =
            ticket.conversationId && ticket.handoff !== 'ready' && ticket.handoff !== 'merged'
                ? '<button type="button" id="drawer-handoff-btn" class="btn">Mark Handoff Ready</button>'
                : '';
        const mergeBtn =
            ticket.worktree && ticket.handoff !== 'merged'
                ? '<button type="button" id="drawer-merge-btn" class="btn btn-primary">Merge &amp; Finalize</button>'
                : '';
        const editToggleBtn =
            `<button type="button" id="drawer-edit-btn" class="btn">` +
            `${editingTicketId === ticket.id ? 'Cancel Edit' : 'Edit'}</button>`;

        const followupForm =
            ticket.conversationId && ticket.status !== 'done'
                ? '<form id="drawer-followup-form" class="edit-form followup-form">' +
                  '<label class="visually-hidden" for="followup-input">Follow-up instruction for agent</label>' +
                  '<div class="tag-row">' +
                  '<input id="followup-input" class="edit-input followup-input" placeholder="Send follow-up instruction to agent..." />' +
                  '<button type="submit" class="btn">Send</button>' +
                  '</div></form>'
                : '';

        const agentSection =
            agentTags.length || spawnBtn || handoffBtn || mergeBtn
                ? `<div><div class="drawer-section-label">Antigravity Worktree Agent</div>` +
                  `<div class="tag-row">${spawnBtn}${handoffBtn}${mergeBtn}${agentTags.join('')}</div>` +
                  `${followupForm}</div>`
                : '';

        const cachedReview = reviewCache.get(ticket.id);
        const reviewSection =
            ticket.worktree && ticket.handoff !== 'merged'
                ? `<div><div class="drawer-section-label">Diff &amp; Merge Readiness</div><div id="review-box" class="review-box">` +
                  (cachedReview
                      ? `<div class="tag-row">` +
                        `<span class="tag ${cachedReview.clean ? 'ready' : 'blocked'}">${cachedReview.clean ? 'Clean' : `Dirty (${cachedReview.dirtyFiles.length})`}</span>` +
                        `<span class="tag">${cachedReview.aheadCount} commit(s) ahead</span>` +
                        `<span class="tag ${cachedReview.mergeable ? 'ready' : 'blocked'}">${cachedReview.mergeable ? 'Mergeable' : 'Conflict'}</span>` +
                        `</div>` +
                        (cachedReview.diffStat
                            ? `<pre class="review-stat mono">${esc(cachedReview.diffStat)}</pre>`
                            : '') +
                        (cachedReview.mergeError
                            ? `<span class="tag blocked">${esc(cachedReview.mergeError)}</span>`
                            : '')
                      : '<span class="updated-label">Checking worktree...</span>') +
                  '</div></div>'
                : '';

        const editFormSection =
            editingTicketId === ticket.id
                ? '<form id="drawer-edit-form" class="edit-form">' +
                  '<div><label class="field-label" for="edit-title">Title</label>' +
                  `<input id="edit-title" class="edit-input" value="${esc(ticket.title)}" placeholder="Title" /></div>` +
                  '<div><label class="field-label" for="edit-scope">Scope (comma-separated paths)</label>' +
                  `<input id="edit-scope" class="edit-input" value="${esc(ticket.scope.join(', '))}" placeholder="src/foo.ts, ui/bar.js" /></div>` +
                  '<div><label class="field-label" for="edit-blocked">Blocked by (comma-separated IDs)</label>' +
                  `<input id="edit-blocked" class="edit-input" value="${esc(ticket.blockedBy.join(', '))}" placeholder="ticket-id-1, ticket-id-2" /></div>` +
                  '<div><label class="field-label" for="edit-criteria">Acceptance criteria (one per line)</label>' +
                  `<textarea id="edit-criteria" class="edit-textarea" placeholder="One criterion per line">${esc(ticket.criteria.join('\n'))}</textarea></div>` +
                  '<div class="tag-row"><button type="submit" class="btn btn-primary">Save Changes</button></div>' +
                  '</form>'
                : '';

        const commitSection = ticket.implementedIn
            ? `<div><div class="drawer-section-label">Implemented In</div><div class="tag-row"><span class="tag mono">${esc(ticket.implementedIn)}</span></div></div>`
            : '';

        const blockedSection = ticket.blockedBy.length
            ? `<div><div class="drawer-section-label">Blocked By</div><div class="tag-row">` +
              ticket.blockedBy
                  .map(
                      (dep) =>
                          `<button type="button" class="spec-chip" data-open-id="${esc(dep)}">${esc(dep)}</button>`,
                  )
                  .join('') +
              '</div></div>'
            : '';

        const scopeChips = ticket.scope.length
            ? `<div class="tag-row">${ticket.scope.map((s) => `<span class="tag">${esc(s)}</span>`).join('')}</div>`
            : '<span class="updated-label">No scope files specified</span>';

        const acItems = ticket.criteria.length
            ? `<ul class="ac-list">${ticket.criteria
                  .map(
                      (c) =>
                          `<li class="ac-item">${statusIcon(ticket.status, false)}<span>${esc(c)}</span></li>`,
                  )
                  .join('')}</ul>`
            : '<div class="empty">No acceptance criteria listed</div>';

        const specSection = ticket.spec
            ? `<div><div class="drawer-section-label">Spec · ${esc(ticket.spec)}</div><div id="spec-preview" class="spec-preview">Loading spec...</div></div>`
            : '';

        bodyEl.innerHTML =
            `<div class="drawer-title-row"><h2 id="drawer-title" class="drawer-title" tabindex="-1">${esc(ticket.title)}</h2>${editToggleBtn}</div>` +
            editFormSection +
            `<div><div class="drawer-section-label">Status</div><div class="status-picker" role="group" aria-label="Ticket status">${statusBtnsHtml}</div></div>` +
            agentSection +
            reviewSection +
            commitSection +
            blockedSection +
            `<div><div class="drawer-section-label">Scope</div>${scopeChips}</div>` +
            `<div><div class="drawer-section-label">Acceptance Criteria (${ticket.criteria.length})</div>${acItems}</div>` +
            specSection;
        bodyEl.dataset.ticketId = ticket.id;

        if (prevFollowupValue) {
            const nextFollowup = bodyEl.querySelector('#followup-input');
            if (nextFollowup) nextFollowup.value = prevFollowupValue;
        }
        if (prevEditValues) {
            const fields = [
                ['#edit-title', prevEditValues.title],
                ['#edit-scope', prevEditValues.scope],
                ['#edit-blocked', prevEditValues.blocked],
                ['#edit-criteria', prevEditValues.criteria],
            ];
            for (const [selector, val] of fields) {
                const input = bodyEl.querySelector(selector);
                if (input && typeof val === 'string') input.value = val;
            }
        }
        if (prevFocusId) {
            const nextFocus = bodyEl.querySelector(`#${prevFocusId}`);
            if (nextFocus) {
                nextFocus.focus();
                if (prevSelection && typeof nextFocus.setSelectionRange === 'function') {
                    nextFocus.setSelectionRange(prevSelection.start, prevSelection.end);
                }
            }
        } else if (!wasOpen || !sameTicket) {
            bodyEl.querySelector('#drawer-title')?.focus({ preventScroll: true });
        }

        if (ticket.worktree && ticket.handoff !== 'merged' && !cachedReview) {
            void loadReviewApi(ticket.id).then((review) => {
                if (review) {
                    reviewCache.set(ticket.id, review);
                    if (actions.getSelectedId() === ticket.id) actions.rerenderDrawer();
                }
            });
        }
        if (ticket.spec) {
            void loadSpecTextApi(ticket.spec).then((text) => {
                const target = bodyEl.querySelector('#spec-preview');
                if (target && actions.getSelectedId() === ticket.id) target.textContent = text;
            });
        }
    }

    return {
        render,
        isOpen: () => backdropEl.open,
    };
}
