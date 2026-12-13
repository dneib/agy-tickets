import { agentBadge, esc, relTime, shortSpec, statusBadge, statusIcon } from '../ui-helpers.ts';
import type { TicketStatus, ViewOptions } from '../types.ts';

const ALL_COLS: { key: TicketStatus; label: string }[] = [
  { key: 'in-progress', label: 'In Progress' },
  { key: 'todo', label: 'Todo' },
  { key: 'backlog', label: 'Backlog' },
  { key: 'done', label: 'Done' },
];

export function renderList({ workspaceEl, items, latest, selectedTicketId }: ViewOptions): void {
  workspaceEl.innerHTML = '<div class="list-wrap">' + (items.length ? ALL_COLS.map((col) => {
    const group = items.filter((t) => t.status === col.key);
    if (!group.length) return '';
    const rows = group.map((t) =>
      '<button type="button" class="list-row' + (selectedTicketId === t.id ? ' selected' : '') + '" data-ticket-id="' + esc(t.id) + '">'
      + statusIcon(t.status, t.blocked)
      + '<span class="row-key">' + esc(t.key) + '</span>'
      + '<span class="row-title">' + esc(t.title) + '</span>'
      + '<span class="row-hide-sm">'
        + (t.conversationId ? '<span style="margin-right:4px">' + agentBadge(t, latest) + '</span>' : '')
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
