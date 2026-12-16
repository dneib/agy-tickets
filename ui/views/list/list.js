import {
    agentBadge,
    cloneTemplate,
    esc,
    relTime,
    shortSpec,
    categoryTag,
    statusBadge,
    statusIcon,
    ticketToneIndex,
} from '../../ui-helpers/ui-helpers.js';

const ALL_COLS = [
    { key: 'in-progress', label: 'In Progress' },
    { key: 'todo', label: 'Todo' },
    { key: 'backlog', label: 'Backlog' },
    { key: 'done', label: 'Done' },
];

export function renderList({ workspaceEl, items, latest, selectedTicketId, templates }) {
    const view = cloneTemplate(
        templates,
        items.length ? 'list-view' : 'list-empty',
    ).firstElementChild;
    if (items.length) {
        for (const col of ALL_COLS) {
            const group = items.filter((t) => t.status === col.key);
            if (!group.length) continue;
            const head = cloneTemplate(templates, 'list-group-head').firstElementChild;
            head.querySelector('.list-group-icon').innerHTML = statusIcon(col.key, false);
            head.querySelector('.list-group-label').textContent = col.label;
            head.querySelector('.col-count').textContent = String(group.length);
            view.appendChild(head);
            for (const ticket of group) {
                const row = cloneTemplate(templates, 'list-row').firstElementChild;
                row.dataset.ticketId = ticket.id;
                row.dataset.tone = String(ticketToneIndex(ticket));
                row.classList.toggle('selected', selectedTicketId === ticket.id);
                row.querySelector('.list-status-icon').innerHTML = statusIcon(
                    ticket.status,
                    ticket.blocked,
                );
                row.querySelector('.row-key').textContent = ticket.key;
                row.querySelector('.row-title').textContent = ticket.title;
                const tags = row.querySelector('.list-tags');
                tags.innerHTML = ticket.conversationId
                    ? '<span style="margin-right:4px">' + agentBadge(ticket, latest) + '</span>'
                    : '';
                if (ticket.implementedIn)
                    tags.insertAdjacentHTML(
                        'beforeend',
                        '<span class="tag mono" style="margin-right:4px">' +
                            esc(ticket.implementedIn) +
                            '</span>',
                    );
                if (ticket.scope.length) tags.insertAdjacentHTML('beforeend', categoryTag(ticket));
                else if (ticket.spec)
                    tags.insertAdjacentHTML(
                        'beforeend',
                        '<span class="tag">' + esc(shortSpec(ticket.spec)) + '</span>',
                    );
                row.querySelector('.list-status-badge').innerHTML = statusBadge(ticket);
                row.querySelector('.updated-label').textContent = relTime(ticket.updatedAt);
                view.appendChild(row);
            }
        }
    }
    workspaceEl.replaceChildren(view);
}
