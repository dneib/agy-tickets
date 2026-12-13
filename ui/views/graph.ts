import { esc } from '../ui-helpers.ts';
import type { Ticket, ViewOptions } from '../types.ts';

export function renderGraph({ workspaceEl, items }: ViewOptions): void {
  if (!items.length) {
    workspaceEl.innerHTML = '<div class="empty-board"><strong>No issues to graph</strong>Create tickets or clear filters to inspect dependencies.</div>';
    return;
  }
  const byId = new Map(items.map((t) => [t.id, t]));
  const depthMemo = new Map<string, number>();
  const getDepth = (id: string, seen: Set<string> = new Set()): number => {
    if (depthMemo.has(id)) return depthMemo.get(id) as number;
    if (seen.has(id)) return 0;
    seen.add(id);
    const item = byId.get(id);
    if (!item || !item.blockedBy.length) return 0;
    const d = 1 + Math.max(...item.blockedBy.map((dep) => getDepth(dep, seen)));
    depthMemo.set(id, d);
    return d;
  };
  const cols = new Map<number, Ticket[]>();
  for (const t of items) {
    const d = getDepth(t.id);
    if (!cols.has(d)) cols.set(d, []);
    cols.get(d)?.push(t);
  }
  const nodeW = 210;
  const nodeH = 54;
  const gapX = 56;
  const gapY = 18;
  const pos = new Map<string, { x: number; y: number }>();
  let maxRows = 1;
  const sortedLayers = [...cols.keys()].sort((a, b) => a - b);
  for (const layer of sortedLayers) {
    const list = cols.get(layer);
    if (!list) continue;
    maxRows = Math.max(maxRows, list.length);
    list.forEach((t, idx) => {
      pos.set(t.id, { x: 20 + layer * (nodeW + gapX), y: 20 + idx * (nodeH + gapY) });
    });
  }
  const svgW = Math.max(480, 40 + sortedLayers.length * (nodeW + gapX));
  const svgH = Math.max(180, 40 + maxRows * (nodeH + gapY));
  const edges: string[] = [];
  for (const t of items) {
    const toPos = pos.get(t.id);
    if (!toPos) continue;
    for (const dep of t.blockedBy) {
      const fromPos = pos.get(dep);
      if (!fromPos) continue;
      const x1 = fromPos.x + nodeW;
      const y1 = fromPos.y + nodeH / 2;
      const x2 = toPos.x;
      const y2 = toPos.y + nodeH / 2;
      edges.push('<path d="M' + x1 + ' ' + y1 + ' C' + (x1 + 28) + ' ' + y1 + ' ' + (x2 - 28) + ' ' + y2 + ' ' + x2 + ' ' + y2 + '" fill="none" stroke="var(--border)" stroke-width="1.6" />');
    }
  }
  const nodes = items.map((t) => {
    const p = pos.get(t.id);
    const cls = t.status === 'done' ? 'done' : t.status === 'in-progress' ? 'in-progress' : (t.blocked ? 'blocked' : '');
    const label = t.title.length > 26 ? t.title.slice(0, 25) + '…' : t.title;
    return '<g class="dag-node ' + cls + '" data-ticket-id="' + esc(t.id) + '" transform="translate(' + p?.x + ',' + p?.y + ')">'
      + '<rect width="' + nodeW + '" height="' + nodeH + '" />'
      + '<text x="12" y="21" font-weight="600">' + esc(t.key + ' · ' + t.status) + '</text>'
      + '<text x="12" y="40" opacity="0.85">' + esc(label) + '</text>'
      + '</g>';
  }).join('');
  workspaceEl.innerHTML = '<div class="dag-wrap"><svg class="dag-svg" width="' + svgW + '" height="' + svgH + '" viewBox="0 0 ' + svgW + ' ' + svgH + '">' + edges.join('') + nodes + '</svg></div>';
}
