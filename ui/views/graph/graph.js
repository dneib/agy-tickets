import { cloneTemplate, esc } from '../../ui-helpers/ui-helpers.js';

export function renderGraph({ workspaceEl, items, templates }) {
    if (!items.length) {
        workspaceEl.replaceChildren(cloneTemplate(templates, 'graph-empty').firstElementChild);
        return;
    }
    const byId = new Map(items.map((t) => [t.id, t]));
    const depthMemo = new Map();
    const getDepth = (id, seen = new Set()) => {
        if (depthMemo.has(id))
            return depthMemo.get(id);
        if (seen.has(id))
            return 0;
        seen.add(id);
        const item = byId.get(id);
        if (!item || !item.blockedBy.length)
            return 0;
        const d = 1 + Math.max(...item.blockedBy.map((dep) => getDepth(dep, seen)));
        depthMemo.set(id, d);
        return d;
    };
    const cols = new Map();
    for (const ticket of items) {
        const depth = getDepth(ticket.id);
        if (!cols.has(depth))
            cols.set(depth, []);
        cols.get(depth)?.push(ticket);
    }
    const nodeW = 210;
    const nodeH = 54;
    const gapX = 56;
    const gapY = 18;
    const pos = new Map();
    let maxRows = 1;
    const sortedLayers = [...cols.keys()].sort((a, b) => a - b);
    for (const layer of sortedLayers) {
        const list = cols.get(layer);
        if (!list)
            continue;
        maxRows = Math.max(maxRows, list.length);
        list.forEach((ticket, idx) => {
            pos.set(ticket.id, { x: 20 + layer * (nodeW + gapX), y: 20 + idx * (nodeH + gapY) });
        });
    }
    const svgW = Math.max(480, 40 + sortedLayers.length * (nodeW + gapX));
    const svgH = Math.max(180, 40 + maxRows * (nodeH + gapY));
    const view = cloneTemplate(templates, 'graph-view').firstElementChild;
    const svg = view.querySelector('.dag-svg');
    svg.setAttribute('width', String(svgW));
    svg.setAttribute('height', String(svgH));
    svg.setAttribute('viewBox', `0 0 ${svgW} ${svgH}`);
    for (const ticket of items) {
        const toPos = pos.get(ticket.id);
        if (!toPos)
            continue;
        for (const dep of ticket.blockedBy) {
            const fromPos = pos.get(dep);
            if (!fromPos)
                continue;
            const edge = cloneTemplate(templates, 'graph-edge').firstElementChild;
            const x1 = fromPos.x + nodeW;
            const y1 = fromPos.y + nodeH / 2;
            const x2 = toPos.x;
            const y2 = toPos.y + nodeH / 2;
            edge.setAttribute('d', `M${x1} ${y1} C${x1 + 28} ${y1} ${x2 - 28} ${y2} ${x2} ${y2}`);
            svg.appendChild(edge);
        }
    }
    for (const ticket of items) {
        const position = pos.get(ticket.id);
        if (!position)
            continue;
        const node = cloneTemplate(templates, 'graph-node').firstElementChild;
        node.dataset.ticketId = ticket.id;
        node.setAttribute('transform', `translate(${position.x},${position.y})`);
        node.classList.add(ticket.status === 'done'
            ? 'done'
            : ticket.status === 'in-progress'
                ? 'in-progress'
                : ticket.blocked ? 'blocked' : '');
        node.querySelector('.dag-node-key').textContent = ticket.key + ' · ' + ticket.status;
        node.querySelector('.dag-node-title').textContent =
            ticket.title.length > 26 ? ticket.title.slice(0, 25) + '…' : ticket.title;
        svg.appendChild(node);
    }
    workspaceEl.replaceChildren(view);
}
