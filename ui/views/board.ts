import { agentBadge, esc, shortSpec, statusBadge, statusIcon } from '../ui-helpers.ts';
import type { TicketStatus, ViewOptions } from '../types.ts';

const ACTIVE_COLS: { key: TicketStatus; label: string }[] = [
  { key: 'todo', label: 'Todo' },
  { key: 'in-progress', label: 'In Progress' },
  { key: 'done', label: 'Done' },
];

export function renderBoard({ workspaceEl, items, latest, selectedTicketId, getDraggedId, clearDraggedId, onMoveTicket }: ViewOptions): void {
  workspaceEl.innerHTML = '<div class="board-grid">' + ACTIVE_COLS.map((col) => {
    const group = items.filter((t) => t.status === col.key);
    const cards = group.length ? group.map((t) => {
      const specTag = t.spec ? '<span class="tag">' + esc(shortSpec(t.spec)) + '</span>' : '';
      const commitTag = t.implementedIn ? '<span class="tag mono">' + esc(t.implementedIn) + '</span>' : '';
      const acTag = t.criteria.length ? '<span class="tag">' + t.criteria.length + ' AC</span>' : '';
      const scopeSummary = t.scope.length ? '<span class="tag">' + esc(t.scope[0]) + (t.scope.length > 1 ? ' +' + (t.scope.length - 1) : '') + '</span>' : '';
      return '<button type="button" draggable="true" class="card' + (selectedTicketId === t.id ? ' selected' : '') + '" data-ticket-id="' + esc(t.id) + '">'
        + '<div class="card-top"><span class="issue-key-wrap">' + statusIcon(t.status, t.blocked) + '<span>' + esc(t.key) + '</span></span>' + statusBadge(t) + '</div>'
        + '<h2 class="card-title">' + esc(t.title) + '</h2>'
        + '<div class="tag-row">' + agentBadge(t, latest) + specTag + commitTag + scopeSummary + acTag + '</div>'
        + '</button>';
    }).join('') : '<div class="empty">No issues</div>';
    return '<section class="col" data-status-col="' + col.key + '"><div class="col-head"><span class="col-title">' + statusIcon(col.key, false) + esc(col.label) + '</span><span class="col-count">' + group.length + '</span></div>' + cards + '</section>';
  }).join('') + '</div>';

  for (const colEl of workspaceEl.querySelectorAll('[data-status-col]')) {
    const targetStatus = colEl.getAttribute('data-status-col');
    colEl.addEventListener('dragover', (e) => {
      e.preventDefault();
      colEl.classList.add('drag-over');
    });
    colEl.addEventListener('dragleave', () => colEl.classList.remove('drag-over'));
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
