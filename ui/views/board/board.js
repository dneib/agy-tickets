import {
    agentBadge,
    categoryTag,
    cloneTemplate,
    esc,
    shortSpec,
    statusBadge,
    statusIcon,
    ticketToneIndex,
} from '../../ui-helpers/ui-helpers.js';

const ACTIVE_COLS = [
    { key: 'todo', label: 'Todo' },
    { key: 'in-progress', label: 'In Progress' },
    { key: 'done', label: 'Done' },
];

export function renderBoard({
    workspaceEl,
    items,
    latest,
    selectedTicketId,
    getDraggedId,
    clearDraggedId,
    onMoveTicket,
    templates,
}) {
    const view = cloneTemplate(templates, 'board-view').firstElementChild;
    for (const col of ACTIVE_COLS) {
        const group = items.filter((t) => t.status === col.key);
        const column = cloneTemplate(templates, 'board-column').firstElementChild;
        column.dataset.statusCol = col.key;
        const title = column.querySelector('.col-title');
        title.innerHTML = statusIcon(col.key, false) + esc(col.label);
        column.querySelector('.col-count').textContent = String(group.length);
        if (group.length === 0) {
            const empty = document.createElement('div');
            empty.className = 'empty';
            empty.textContent = 'No issues';
            column.appendChild(empty);
        } else {
            for (const ticket of group) {
                const card = cloneTemplate(templates, 'board-card').firstElementChild;
                card.dataset.ticketId = ticket.id;
                card.dataset.tone = String(ticketToneIndex(ticket));
                card.classList.toggle('selected', selectedTicketId === ticket.id);
                card.querySelector('.card-status-icon').innerHTML = statusIcon(
                    ticket.status,
                    ticket.blocked,
                );
                card.querySelector('.card-key').textContent = ticket.key;
                card.querySelector('.card-status-badge').innerHTML = statusBadge(ticket);
                card.querySelector('.card-title').textContent = ticket.title;
                const tags = card.querySelector('.card-tags');
                tags.innerHTML = agentBadge(ticket, latest);
                if (ticket.spec) {
                    tags.insertAdjacentHTML(
                        'beforeend',
                        `<span class="tag">${esc(shortSpec(ticket.spec))}</span>`,
                    );
                }
                if (ticket.implementedIn) {
                    tags.insertAdjacentHTML(
                        'beforeend',
                        `<span class="tag mono">${esc(ticket.implementedIn)}</span>`,
                    );
                }
                if (ticket.scope.length) {
                    tags.insertAdjacentHTML(
                        'beforeend',
                        categoryTag(ticket) +
                            (ticket.scope.length > 1
                                ? `<span class="tag">+${ticket.scope.length - 1} scope</span>`
                                : ''),
                    );
                }
                if (ticket.criteria.length) {
                    tags.insertAdjacentHTML(
                        'beforeend',
                        `<span class="tag">${ticket.criteria.length} AC</span>`,
                    );
                }
                column.appendChild(card);
            }
        }
        view.appendChild(column);
    }
    workspaceEl.replaceChildren(view);
    for (const colEl of workspaceEl.querySelectorAll('[data-status-col]')) {
        const targetStatus = colEl.getAttribute('data-status-col');
        colEl.addEventListener('dragover', (e) => {
            e.preventDefault();
            colEl.classList.add('drag-over');
        });
        colEl.addEventListener('dragleave', (e) => {
            if (!(e.relatedTarget instanceof Node) || !colEl.contains(e.relatedTarget)) {
                colEl.classList.remove('drag-over');
            }
        });
        colEl.addEventListener('drop', (e) => {
            e.preventDefault();
            colEl.classList.remove('drag-over');
            const draggedId = getDraggedId();
            if (draggedId && targetStatus) {
                void onMoveTicket(draggedId, targetStatus);
                clearDraggedId();
            }
        });
    }
}
