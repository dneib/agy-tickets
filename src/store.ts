import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { basename, dirname, join, relative, resolve, sep } from 'node:path';
import { parseTicketMarkdown, serializeBacklogTicket, slugifyTitle } from './markdown.ts';
import {
  SAFE_ID_RE,
  STATUSES,
  type DashboardAutomation,
  type DashboardSnapshot,
  type PersistedRuntimeState,
  type TicketRuntimeState,
  type TicketStatus,
  type TicketSummary,
} from './types.ts';

const STATE_FILE = '.agy-tickets-state.json';

interface CachedTicketEntry {
  mtimeMs: number;
  size: number;
  parsed: Omit<TicketSummary, 'blocked'>;
}

interface CachedRuntimeState {
  mtimeMs: number;
  size: number;
  state: PersistedRuntimeState;
}

function cloneRuntimeState(state: PersistedRuntimeState): PersistedRuntimeState {
  const tickets: Record<string, TicketRuntimeState> = {};
  for (const [id, entry] of Object.entries(state.tickets)) {
    tickets[id] = { ...entry };
  }
  return {
    ...(state.automation ? { automation: { ...state.automation } } : {}),
    tickets,
  };
}

const DEFAULT_AUTOMATION: DashboardAutomation = {
  autoSpawn: false,
  antigravityReady: false,
  model: 'gemini-4-hydrogen-medium',
};

export function findPrunableTickets(
  tickets: readonly TicketSummary[],
  options: { skipActiveWorktrees?: boolean } = {},
): TicketSummary[] {
  const openSpecs = new Set(
    tickets.filter((item) => item.status !== 'done' && item.spec).map((item) => item.spec),
  );
  const referencedByOpen = new Set(
    tickets.filter((item) => item.status !== 'done').flatMap((item) => item.blockedBy),
  );
  return tickets.filter((item) => {
    if (item.status !== 'done') return false;
    if (options.skipActiveWorktrees && item.worktree && item.handoff !== 'merged') {
      return false;
    }
    return (!item.spec || !openSpecs.has(item.spec)) && !referencedByOpen.has(item.id);
  });
}

/**
 * High-performance ticket store caching parsed markdown and runtime state per (mtimeMs, size).
 *
 * Ownership note: When the dashboard daemon is running, it is the single writer for
 * `.agy-tickets-state.json` (CLI/MCP mutations route through HTTP to avoid lost read-modify-write
 * updates). Direct local writes are only intended as an offline fallback when no daemon is active.
 */
export class TicketStore {
  private readonly ticketsRoot: string;
  private readonly projectName: string;
  private readonly fileCache = new Map<string, CachedTicketEntry>();
  private runtimeCache: CachedRuntimeState | null = null;

  constructor(ticketsRoot: string, projectName?: string) {
    this.ticketsRoot = resolve(ticketsRoot);
    const parent = dirname(this.ticketsRoot);
    const inferred =
      basename(this.ticketsRoot) === 'tickets' && basename(parent) === 'docs'
        ? basename(dirname(parent))
        : basename(parent) || basename(this.ticketsRoot);
    this.projectName = projectName || inferred || 'Project';
  }

  readRuntimeState(): PersistedRuntimeState {
    const statePath = join(this.ticketsRoot, STATE_FILE);
    if (!existsSync(statePath)) {
      this.runtimeCache = null;
      return { tickets: {} };
    }
    try {
      const stat = statSync(statePath);
      if (
        this.runtimeCache &&
        this.runtimeCache.mtimeMs === stat.mtimeMs &&
        this.runtimeCache.size === stat.size
      ) {
        return cloneRuntimeState(this.runtimeCache.state);
      }
      const parsed = JSON.parse(readFileSync(statePath, 'utf8')) as Partial<PersistedRuntimeState>;
      const normalized: PersistedRuntimeState = {
        ...(parsed.automation ? { automation: parsed.automation } : {}),
        tickets: parsed.tickets && typeof parsed.tickets === 'object' ? parsed.tickets : {},
      };
      this.runtimeCache = { mtimeMs: stat.mtimeMs, size: stat.size, state: normalized };
      return cloneRuntimeState(normalized);
    } catch {
      this.runtimeCache = null;
      return { tickets: {} };
    }
  }

  private writeRuntimeState(state: PersistedRuntimeState): void {
    mkdirSync(this.ticketsRoot, { recursive: true });
    const statePath = join(this.ticketsRoot, STATE_FILE);
    const tmpPath = `${statePath}.${process.pid}.tmp`;
    writeFileSync(tmpPath, `${JSON.stringify(state, null, 2)}\n`, 'utf8');
    renameSync(tmpPath, statePath);
    try {
      const stat = statSync(statePath);
      this.runtimeCache = {
        mtimeMs: stat.mtimeMs,
        size: stat.size,
        state: cloneRuntimeState(state),
      };
    } catch {
      this.runtimeCache = null;
    }
  }

  updateTicketRuntime(ticketId: string, patch: Partial<TicketRuntimeState>): void {
    const state = this.readRuntimeState();
    const current: TicketRuntimeState = { ...state.tickets[ticketId] };
    for (const [key, val] of Object.entries(patch) as [
      keyof TicketRuntimeState,
      string | undefined,
    ][]) {
      if (val === undefined) continue;
      if (val === '') delete current[key];
      else current[key] = val;
    }
    if (Object.keys(current).length === 0) {
      delete state.tickets[ticketId];
    } else {
      state.tickets[ticketId] = current;
    }
    this.writeRuntimeState(state);
  }

  deleteTicketRuntime(ticketId: string): void {
    const state = this.readRuntimeState();
    if (!state.tickets[ticketId]) return;
    delete state.tickets[ticketId];
    this.writeRuntimeState(state);
  }

  getAutomationState(): { autoSpawn?: boolean; model?: string } {
    return this.readRuntimeState().automation ?? {};
  }

  updateAutomationState(patch: { autoSpawn?: boolean; model?: string }): void {
    const state = this.readRuntimeState();
    state.automation = { ...state.automation, ...patch };
    this.writeRuntimeState(state);
  }

  scan(automation: DashboardAutomation = DEFAULT_AUTOMATION): DashboardSnapshot {
    const rawTickets: Omit<TicketSummary, 'blocked'>[] = [];
    const seenPaths = new Set<string>();

    for (const status of STATUSES) {
      const folder = join(this.ticketsRoot, status);
      if (!existsSync(folder)) continue;
      const files = readdirSync(folder)
        .filter((name) => name.endsWith('.md'))
        .sort();
      for (const file of files) {
        const fullPath = join(folder, file);
        seenPaths.add(fullPath);
        const stat = statSync(fullPath);
        const cached = this.fileCache.get(fullPath);
        if (cached && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size) {
          rawTickets.push(cached.parsed);
          continue;
        }
        const id = basename(file, '.md');
        const text = readFileSync(fullPath, 'utf8');
        const parsed = parseTicketMarkdown(id, status, text, new Date(stat.mtimeMs).toISOString());
        this.fileCache.set(fullPath, { mtimeMs: stat.mtimeMs, size: stat.size, parsed });
        rawTickets.push(parsed);
      }
    }

    for (const key of this.fileCache.keys()) {
      if (!seenPaths.has(key)) this.fileCache.delete(key);
    }

    const runtime = this.readRuntimeState();
    const doneIds = new Set(
      rawTickets.filter((item) => item.status === 'done').map((item) => item.id),
    );
    const tickets: TicketSummary[] = rawTickets.map((item) => {
      const rt = runtime.tickets[item.id];
      return {
        ...item,
        model: rt?.model ?? item.model,
        implementedIn: rt?.implementedIn ?? item.implementedIn,
        branch: rt?.branch ?? item.branch,
        worktree: rt?.worktree ?? item.worktree,
        conversationId: rt?.conversationId ?? item.conversationId,
        spawnerId: rt?.spawnerId ?? item.spawnerId,
        spawnedAt: rt?.spawnedAt ?? item.spawnedAt,
        handoff: rt?.handoff ?? item.handoff,
        blocked:
          (item.status === 'todo' || item.status === 'backlog') &&
          item.blockedBy.some((dep) => !doneIds.has(dep)),
      };
    });

    const backlog = tickets.filter((item) => item.status === 'backlog').length;
    const todo = tickets.filter((item) => item.status === 'todo').length;
    const inProgress = tickets.filter((item) => item.status === 'in-progress').length;
    const done = tickets.filter((item) => item.status === 'done').length;
    const blocked = tickets.filter((item) => item.status === 'todo' && item.blocked).length;
    const ready = todo - blocked;
    const prunable = findPrunableTickets(tickets).length;
    const activeTotal = todo + inProgress + done;
    const total = tickets.length;
    const percentDone = activeTotal > 0 ? Math.round((done / activeTotal) * 100) : 0;
    const specs = [...new Set(tickets.map((item) => item.spec).filter(Boolean))].sort();

    return {
      projectName: this.projectName,
      ticketsRoot: this.ticketsRoot,
      total,
      percentDone,
      counts: { backlog, todo, inProgress, done, ready, blocked, prunable },
      automation,
      specs,
      generatedAt: new Date().toISOString(),
      tickets,
    };
  }

  pruneCompleted(options: { skipActiveWorktrees?: boolean } = {}): string[] {
    const snapshot = this.scan();
    const pruned: string[] = [];
    for (const ticket of findPrunableTickets(snapshot.tickets, options)) {
      const filePath = join(this.ticketsRoot, 'done', `${ticket.id}.md`);
      if (existsSync(filePath)) {
        unlinkSync(filePath);
        this.fileCache.delete(filePath);
        this.deleteTicketRuntime(ticket.id);
        pruned.push(ticket.id);
      }
    }
    return pruned.sort();
  }

  move(
    ticketId: string,
    targetStatus: TicketStatus,
    autoPrune = true,
  ): { movedFrom: TicketStatus; pruned: string[] } | null {
    if (!SAFE_ID_RE.test(ticketId) || !STATUSES.includes(targetStatus)) return null;
    const fileName = `${ticketId}.md`;
    for (const currentStatus of STATUSES) {
      const sourcePath = join(this.ticketsRoot, currentStatus, fileName);
      if (!existsSync(sourcePath)) continue;
      if (currentStatus !== targetStatus) {
        const targetDir = join(this.ticketsRoot, targetStatus);
        mkdirSync(targetDir, { recursive: true });
        renameSync(sourcePath, join(targetDir, fileName));
        this.fileCache.delete(sourcePath);
      }
      const pruned =
        targetStatus === 'done' && autoPrune
          ? this.pruneCompleted({ skipActiveWorktrees: true })
          : [];
      return { movedFrom: currentStatus, pruned };
    }
    return null;
  }

  createBacklog(rawTitle: string): TicketSummary | null {
    const title = rawTitle.trim().replace(/\r?\n/g, ' ');
    if (!title) return null;
    const base = `backlog-${slugifyTitle(title)}`;
    let id = base;
    let counter = 2;
    while (STATUSES.some((status) => existsSync(join(this.ticketsRoot, status, `${id}.md`)))) {
      id = `${base}-${counter++}`;
    }
    const backlogDir = join(this.ticketsRoot, 'backlog');
    mkdirSync(backlogDir, { recursive: true });
    const fullPath = join(backlogDir, `${id}.md`);
    const body = serializeBacklogTicket(title);
    writeFileSync(fullPath, body, 'utf8');
    const stat = statSync(fullPath);
    const parsed = parseTicketMarkdown(id, 'backlog', body, new Date(stat.mtimeMs).toISOString());
    this.fileCache.set(fullPath, { mtimeMs: stat.mtimeMs, size: stat.size, parsed });
    return { ...parsed, blocked: false };
  }
}

export function scanTickets(
  ticketsRoot: string,
  automation: DashboardAutomation = DEFAULT_AUTOMATION,
): DashboardSnapshot {
  return new TicketStore(ticketsRoot).scan(automation);
}

export function pruneCompletedTickets(ticketsRoot: string): string[] {
  return new TicketStore(ticketsRoot).pruneCompleted();
}

export function moveTicketStatus(
  ticketsRoot: string,
  ticketId: string,
  targetStatus: TicketStatus,
  autoPrune = true,
): TicketStatus | null {
  return new TicketStore(ticketsRoot).move(ticketId, targetStatus, autoPrune)?.movedFrom ?? null;
}

export function createBacklogTicket(ticketsRoot: string, rawTitle: string): TicketSummary | null {
  return new TicketStore(ticketsRoot).createBacklog(rawTitle);
}

/** Reads a markdown spec while guarding against directory traversal outside specsRoot. */
export function readSpecDocument(
  repoRoot: string,
  specsRoot: string,
  requestedSpec: string,
): string | null {
  if (!requestedSpec || !requestedSpec.endsWith('.md')) return null;
  const resolved = resolve(repoRoot, requestedSpec);
  const rel = relative(resolve(specsRoot), resolved);
  if (!rel || rel.startsWith('..') || rel.includes(`..${sep}`) || !existsSync(resolved)) {
    return null;
  }
  return readFileSync(resolved, 'utf8');
}
