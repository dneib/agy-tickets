import { isEditableTarget } from './shortcuts.js';

export function getWorkspaceTicketFocusEl(workspaceEl, ticketId) {
    if (!ticketId) return null;
    const escaped = CSS.escape(ticketId);
    const host = workspaceEl.querySelector(`[data-ticket-id="${escaped}"]`);
    if (!host) return null;
    return host.querySelector('.backlog-row-main') ?? host;
}

export function getWorkspaceFocusableTickets(workspaceEl, viewMode) {
    const selector =
        viewMode === 'board'
            ? '.card[data-ticket-id]'
            : viewMode === 'backlog'
              ? '.backlog-row-main'
              : '.list-row[data-ticket-id]';
    return [...workspaceEl.querySelectorAll(selector)].filter((el) =>
        typeof el.checkVisibility === 'function' ? el.checkVisibility() : true,
    );
}

export function applyRovingTabindex(workspaceEl, viewMode, focusedTicketId) {
    const items = getWorkspaceFocusableTickets(workspaceEl, viewMode);
    if (!items.length) return null;
    let active = focusedTicketId ? getWorkspaceTicketFocusEl(workspaceEl, focusedTicketId) : null;
    if (!active || !items.includes(active)) active = items[0];

    for (const item of items) {
        item.setAttribute('tabindex', item === active ? '0' : '-1');
    }
    return active;
}

export function stepWorkspaceTicket(workspaceEl, viewMode, focusedTicketId, delta) {
    const items = getWorkspaceFocusableTickets(workspaceEl, viewMode);
    if (!items.length) return null;
    const current = focusedTicketId
        ? getWorkspaceTicketFocusEl(workspaceEl, focusedTicketId)
        : null;
    const curIdx = current ? items.indexOf(current) : -1;
    const isAlreadyFocused =
        document.activeElement instanceof Element && items.includes(document.activeElement);
    const nextIdx =
        curIdx === -1
            ? delta > 0
                ? 0
                : items.length - 1
            : isAlreadyFocused
              ? (curIdx + delta + items.length) % items.length
              : curIdx;
    const next = items[nextIdx];
    for (const item of items) item.setAttribute('tabindex', item === next ? '0' : '-1');
    next.focus({ preventScroll: true });
    next.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    return next.closest('[data-ticket-id]')?.getAttribute('data-ticket-id') ?? null;
}

function findSpatialCandidate(current, candidates, direction) {
    const curRect = current.getBoundingClientRect();
    const curCx = curRect.left + curRect.width / 2;
    const curCy = curRect.top + curRect.height / 2;
    const tolerance = 2;

    const aligned = [];
    const fallback = [];

    for (const el of candidates) {
        if (el === current) continue;
        const r = el.getBoundingClientRect();
        let gap = 0;
        let overlaps = false;
        let perpOffset = 0;

        if (direction === 'ArrowRight') {
            if (r.left < curRect.right - tolerance) continue;
            gap = r.left - curRect.right;
            overlaps = r.bottom > curRect.top + tolerance && r.top < curRect.bottom - tolerance;
            perpOffset = Math.abs(r.top + r.height / 2 - curCy);
        } else if (direction === 'ArrowLeft') {
            if (r.right > curRect.left + tolerance) continue;
            gap = curRect.left - r.right;
            overlaps = r.bottom > curRect.top + tolerance && r.top < curRect.bottom - tolerance;
            perpOffset = Math.abs(r.top + r.height / 2 - curCy);
        } else if (direction === 'ArrowDown') {
            if (r.top < curRect.bottom - tolerance) continue;
            gap = r.top - curRect.bottom;
            overlaps = r.right > curRect.left + tolerance && r.left < curRect.right - tolerance;
            perpOffset = Math.abs(r.left + r.width / 2 - curCx);
        } else if (direction === 'ArrowUp') {
            if (r.bottom > curRect.top + tolerance) continue;
            gap = curRect.top - r.bottom;
            overlaps = r.right > curRect.left + tolerance && r.left < curRect.right - tolerance;
            perpOffset = Math.abs(r.left + r.width / 2 - curCx);
        }

        const score = Math.max(0, gap) + (overlaps ? 0.5 : 2.5) * perpOffset;
        (overlaps ? aligned : fallback).push({ el, score });
    }

    const pool = aligned.length ? aligned : fallback;
    if (!pool.length) return null;
    pool.sort((a, b) => a.score - b.score);
    return pool[0].el;
}

export function attachWorkspaceNavigation({ workspaceEl, getViewMode, onFocusTicket }) {
    function moveFocusTo(target) {
        const viewMode = getViewMode();
        const items = getWorkspaceFocusableTickets(workspaceEl, viewMode);
        if (items.includes(target)) {
            for (const item of items) item.setAttribute('tabindex', item === target ? '0' : '-1');
        }
        target.focus({ preventScroll: true });
        target.scrollIntoView({ block: 'nearest', inline: 'nearest' });
        const host = target.closest('[data-ticket-id]');
        const id = host ? host.getAttribute('data-ticket-id') : null;
        if (id) onFocusTicket(id);
    }

    workspaceEl.addEventListener('focusin', (e) => {
        if (!(e.target instanceof Element)) return;
        const host = e.target.closest('[data-ticket-id]');
        const id = host ? host.getAttribute('data-ticket-id') : null;
        if (!id) return;
        onFocusTicket(id);
        const items = getWorkspaceFocusableTickets(workspaceEl, getViewMode());
        if (items.includes(e.target)) {
            for (const item of items) item.setAttribute('tabindex', item === e.target ? '0' : '-1');
        }
    });

    workspaceEl.addEventListener('keydown', (e) => {
        if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey) return;
        if (!['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(e.key)) return;

        const target = e.composedPath()[0];
        if (!(target instanceof Element) || isEditableTarget(target)) return;

        const viewMode = getViewMode();
        if (viewMode === 'backlog') {
            if (e.key === 'ArrowRight' && target.classList.contains('backlog-row-main')) {
                const promote = target.closest('.backlog-row')?.querySelector('[data-promote-id]');
                if (promote instanceof HTMLElement) {
                    e.preventDefault();
                    moveFocusTo(promote);
                }
                return;
            }
            if (e.key === 'ArrowLeft' && target.hasAttribute('data-promote-id')) {
                const main = target.closest('.backlog-row')?.querySelector('.backlog-row-main');
                if (main instanceof HTMLElement) {
                    e.preventDefault();
                    moveFocusTo(main);
                }
                return;
            }
        }

        const candidates = getWorkspaceFocusableTickets(workspaceEl, viewMode);
        if (!candidates.includes(target)) return;

        let next = null;
        if (viewMode === 'board') {
            next = findSpatialCandidate(target, candidates, e.key);
        } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
            const idx = candidates.indexOf(target);
            const nextIdx = e.key === 'ArrowDown' ? idx + 1 : idx - 1;
            if (nextIdx >= 0 && nextIdx < candidates.length) next = candidates[nextIdx];
        }

        if (!next) return;
        e.preventDefault();
        moveFocusTo(next);
    });
}
