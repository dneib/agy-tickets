import { esc, relTime, shortSpec, statusIcon } from '../ui-helpers.ts';
import type { ViewOptions } from '../types.ts';

export function renderBacklog({ workspaceEl, items, selectedTicketId, onMoveTicket }: ViewOptions): void {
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
      if (id) void onMoveTicket(id, 'todo');
    });
  }
}
