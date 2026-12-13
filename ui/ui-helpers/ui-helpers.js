const ENTITIES = {
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
};
const viewTemplateCache = new Map();

export async function loadTemplates(path) {
    const cached = viewTemplateCache.get(path);
    if (cached) return cached;
    const res = await fetch(`/${path}`);
    if (!res.ok) throw new Error(`Unable to load ${path}`);
    const html = await res.text();
    const document = new DOMParser().parseFromString(html, 'text/html');
    const templates = new Map(
        [...document.querySelectorAll('template')].map((template) => [template.id, template]),
    );
    viewTemplateCache.set(path, templates);
    return templates;
}

export function cloneTemplate(templates, id) {
    const template = templates.get(id);
    if (!template) throw new Error(`Missing view template #${id}`);
    return template.content.cloneNode(true);
}

export function esc(value) {
    return String(value).replace(/[&<>"']/g, (ch) => ENTITIES[ch] ?? ch);
}
export function statusIcon(status, blocked) {
    if (status === 'done') {
        return '<svg width="14" height="14" viewBox="0 0 16 16" fill="none" style="color:var(--ok);flex-shrink:0"><circle cx="8" cy="8" r="6.5" fill="currentColor" opacity=".18"/><circle cx="8" cy="8" r="6" stroke="currentColor" stroke-width="1.4"/><path d="M5.3 8.1l1.8 1.8 3.6-3.8" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>';
    }
    if (status === 'in-progress') {
        return '<svg width="14" height="14" viewBox="0 0 16 16" fill="none" style="color:var(--warn);flex-shrink:0"><circle cx="8" cy="8" r="6" stroke="currentColor" stroke-width="1.4"/><path d="M8 3.5A4.5 4.5 0 0 1 8 12.5Z" fill="currentColor"/></svg>';
    }
    if (blocked) {
        return '<svg width="14" height="14" viewBox="0 0 16 16" fill="none" style="color:var(--danger);flex-shrink:0"><circle cx="8" cy="8" r="6" stroke="currentColor" stroke-width="1.4"/><path d="M5.2 10.8L10.8 5.2" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/></svg>';
    }
    if (status === 'backlog') {
        return '<svg width="14" height="14" viewBox="0 0 16 16" fill="none" style="color:var(--text-3);opacity:.75;flex-shrink:0"><circle cx="8" cy="8" r="6" stroke="currentColor" stroke-width="1.4" stroke-dasharray="1.5 2.5"/></svg>';
    }
    return '<svg width="14" height="14" viewBox="0 0 16 16" fill="none" style="color:var(--text-3);flex-shrink:0"><circle cx="8" cy="8" r="6" stroke="currentColor" stroke-width="1.4" stroke-dasharray="2.4 2"/></svg>';
}
export function shortSpec(spec) {
    return spec ? spec.replace(/^docs\/specs\//, '').replace(/\.md$/, '') : '';
}
export function relTime(iso) {
    const sec = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 1000));
    if (sec < 60) return sec + 's';
    if (sec < 3600) return Math.round(sec / 60) + 'm';
    if (sec < 86400) return Math.round(sec / 3600) + 'h';
    return Math.round(sec / 86400) + 'd';
}
export function statusBadge(ticket) {
    if (ticket.status === 'done') return '<span class="tag ready">Done</span>';
    if (ticket.status === 'in-progress') return '<span class="tag active">In Progress</span>';
    if (ticket.status === 'backlog') {
        return ticket.blocked
            ? '<span class="tag blocked">Blocked</span>'
            : '<span class="tag">Backlog</span>';
    }
    return ticket.blocked
        ? '<span class="tag blocked">Blocked</span>'
        : '<span class="tag">Ready</span>';
}
export function agentBadge(ticket, latest) {
    let tags = '';
    if (ticket.conflictsWith && ticket.conflictsWith.length > 0) {
        tags +=
            '<span class="tag conflict">Conflict: ' +
            esc(ticket.conflictsWith.join(', ')) +
            '</span>';
    }
    if (ticket.model) {
        tags += '<span class="tag mono">' + esc(ticket.model) + '</span>';
    }
    let handoffTag = '';
    if (ticket.handoff === 'ready') handoffTag = '<span class="tag ready">Handoff: Ready</span>';
    else if (ticket.handoff === 'blocked')
        handoffTag = '<span class="tag blocked">Handoff: Blocked</span>';
    else if (ticket.handoff === 'merged') handoffTag = '<span class="tag ready">Merged</span>';
    if (!ticket.conversationId || ticket.handoff === 'ready' || ticket.handoff === 'merged') {
        return tags + handoffTag;
    }
    const staleLimitMin = (latest && latest.automation && latest.automation.staleMinutes) || 10;
    const idleMinutes = ticket.agentUpdatedAt
        ? Math.max(0, Math.floor((Date.now() - new Date(ticket.agentUpdatedAt).getTime()) / 60000))
        : 0;
    if (ticket.agentState === 'running')
        return tags + handoffTag + '<span class="tag running">Agent: Working</span>';
    if (ticket.agentState === 'idle') {
        const staleCls = idleMinutes >= staleLimitMin ? ' stale' : '';
        const idleLabel =
            idleMinutes > 0 ? 'Agent: Idle ' + idleMinutes + 'm' : 'Agent: Idle / Waiting';
        return (
            tags +
            handoffTag +
            '<span class="tag' +
            staleCls +
            '" title="Antigravity turn is idle — may still be waiting on background tasks or input until /api/handoff is called">' +
            idleLabel +
            '</span>'
        );
    }
    if (ticket.agentState === 'cancelling')
        return tags + handoffTag + '<span class="tag active">Agent: Stopping</span>';
    return tags + handoffTag + '<span class="tag active">Agent</span>';
}
export function createToast(toastEl) {
    let toastTimer;
    return function showToast(message, isError = false, action = null) {
        toastEl.innerHTML = '';
        const span = document.createElement('span');
        span.textContent = message;
        toastEl.appendChild(span);
        if (action) {
            const btn = document.createElement('button');
            btn.type = 'button';
            btn.className = 'promote-btn';
            btn.style.marginLeft = '8px';
            btn.textContent = action.label;
            btn.addEventListener('click', action.onClick);
            toastEl.appendChild(btn);
        }
        toastEl.classList.toggle('error', isError);
        toastEl.hidden = false;
        if (toastTimer !== undefined) clearTimeout(toastTimer);
        toastTimer = setTimeout(() => {
            toastEl.hidden = true;
        }, 6000);
    };
}
