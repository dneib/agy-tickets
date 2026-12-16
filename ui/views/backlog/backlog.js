import {
    categoryTag,
    cloneTemplate,
    relTime,
    statusIcon,
    ticketToneIndex,
} from '../../ui-helpers/ui-helpers.js';

export function renderBacklog({ workspaceEl, items, selectedTicketId, onMoveTicket, templates }) {
    const backlogItems = items.filter((t) => t.status === 'backlog');
    const view = cloneTemplate(
        templates,
        backlogItems.length ? 'backlog-view' : 'backlog-empty',
    ).firstElementChild;
    if (backlogItems.length) {
        for (const ticket of backlogItems) {
            const row = cloneTemplate(templates, 'backlog-row').firstElementChild;
            row.dataset.ticketId = ticket.id;
            row.dataset.tone = String(ticketToneIndex(ticket));
            row.classList.toggle('selected', selectedTicketId === ticket.id);
            row.querySelector('.backlog-status-icon').innerHTML = statusIcon(
                ticket.status,
                ticket.blocked,
            );
            row.querySelector('.row-key').textContent = ticket.key;
            row.querySelector('.row-title').textContent = ticket.title;
            row.querySelector('.backlog-spec').innerHTML = categoryTag(ticket);
            row.querySelector('.updated-label').textContent = relTime(ticket.updatedAt);
            const promote = row.querySelector('[data-promote-id]');
            if (promote) promote.dataset.promoteId = ticket.id;
            view.appendChild(row);
        }
    }
    workspaceEl.replaceChildren(view);
    for (const btn of workspaceEl.querySelectorAll('[data-promote-id]')) {
        btn.addEventListener('click', (e) => {
            e.stopPropagation();
            const id = btn.getAttribute('data-promote-id');
            if (id) void onMoveTicket(id, 'todo');
        });
    }
}
