import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { get as httpGet } from 'node:http';
import { join } from 'node:path';
import { TicketStore } from './store.ts';
import type {
  DashboardSnapshot,
  HandoffEvent,
  ProjectConfig,
  ServerDiscoveryInfo,
  TicketStatus,
  TicketSummary,
  WorktreeReview,
} from './types.ts';
import { inspectTicketWorktree } from './worktree.ts';

const SERVER_FILE = '.agy-tickets-server.json';

function isProcessAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException)?.code === 'EPERM';
  }
}

export function readServerDiscovery(ticketsRoot: string): ServerDiscoveryInfo | null {
  const filePath = join(ticketsRoot, SERVER_FILE);
  if (!existsSync(filePath)) return null;
  try {
    const info = JSON.parse(readFileSync(filePath, 'utf8')) as Partial<ServerDiscoveryInfo>;
    if (
      typeof info.pid !== 'number' ||
      typeof info.port !== 'number' ||
      typeof info.url !== 'string'
    ) {
      return null;
    }
    if (!isProcessAlive(info.pid)) {
      try {
        unlinkSync(filePath);
      } catch {
        // Ignore stale discovery cleanup failure
      }
      return null;
    }
    return {
      pid: info.pid,
      port: info.port,
      url: info.url,
      startedAt: typeof info.startedAt === 'string' ? info.startedAt : '',
    };
  } catch {
    return null;
  }
}

export function writeServerDiscovery(ticketsRoot: string, info: ServerDiscoveryInfo): void {
  mkdirSync(ticketsRoot, { recursive: true });
  const filePath = join(ticketsRoot, SERVER_FILE);
  const tmpPath = `${filePath}.${process.pid}.tmp`;
  writeFileSync(tmpPath, `${JSON.stringify(info, null, 2)}\n`, 'utf8');
  renameSync(tmpPath, filePath);
}

export function removeServerDiscovery(ticketsRoot: string, pid = process.pid): void {
  const filePath = join(ticketsRoot, SERVER_FILE);
  if (!existsSync(filePath)) return;
  try {
    const info = JSON.parse(readFileSync(filePath, 'utf8')) as Partial<ServerDiscoveryInfo>;
    if (info.pid === pid) unlinkSync(filePath);
  } catch {
    // Ignore cleanup errors on shutdown
  }
}

export function resolveServerTarget(
  config: ProjectConfig,
  options?: { port?: number; portExplicit?: boolean },
): { port: number; url: string; discovered: boolean } {
  if (options?.portExplicit && options.port) {
    return { port: options.port, url: `http://127.0.0.1:${options.port}`, discovered: false };
  }
  const discovered = readServerDiscovery(config.ticketsRoot);
  if (discovered) {
    return { port: discovered.port, url: discovered.url, discovered: true };
  }
  const port = options?.port ?? 4310;
  return { port, url: `http://127.0.0.1:${port}`, discovered: false };
}

class HttpStatusError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

async function postJson<T>(url: string, body: unknown, label: string): Promise<T> {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!res.ok) {
    throw new HttpStatusError(res.status, `${label} HTTP ${res.status}: ${await res.text()}`);
  }
  return (await res.json()) as T;
}

export interface TicketClient {
  readonly port: number;
  readonly url: string;
  status: () => Promise<{
    running: boolean;
    port: number;
    url: string;
    snapshot?: DashboardSnapshot;
  }>;
  list: () => Promise<DashboardSnapshot>;
  createBacklog: (title: string) => Promise<TicketSummary | null>;
  move: (
    id: string,
    to: TicketStatus,
  ) => Promise<DashboardSnapshot | { movedFrom: TicketStatus; pruned: string[] } | null>;
  review: (id: string) => Promise<WorktreeReview>;
  handoff: (input: {
    id: string;
    commit?: string;
    summary?: string;
    status?: 'ready' | 'blocked';
    force?: boolean;
  }) => Promise<DashboardSnapshot & { handoff?: HandoffEvent }>;
  finalize: (id: string, archive?: boolean) => Promise<DashboardSnapshot & { pruned?: string[] }>;
  merge: (
    id: string,
    archive?: boolean,
  ) => Promise<
    DashboardSnapshot & {
      merged?: { commit: string; baseBranch: string };
      pruned?: string[];
    }
  >;
  spawn: (
    id: string,
    model?: string,
  ) => Promise<
    DashboardSnapshot & {
      spawn?: {
        ok: boolean;
        ticketId: string;
        conversationId?: string;
        branch?: string;
        error?: string;
      };
    }
  >;
  spawnWave: (
    maxConcurrency?: number,
  ) => Promise<DashboardSnapshot & { spawned?: { ok: boolean; ticketId: string }[] }>;
  followup: (id: string, message: string) => Promise<{ ok: true; conversationId: string }>;
  prune: () => Promise<{ pruned: string[]; snapshot: DashboardSnapshot }>;
  waitHandoff: (timeoutSeconds?: number) => Promise<HandoffEvent | null>;
}

/** Creates a unified client that talks to a live daemon when reachable or falls back locally. */
export function createTicketClient(options: {
  config: ProjectConfig;
  port?: number;
  portExplicit?: boolean;
}): TicketClient {
  const { config } = options;
  const target = resolveServerTarget(config, options);
  const store = new TicketStore(config.ticketsRoot, config.projectName);

  async function withFallback<T>(
    remoteFn: () => Promise<T>,
    localFn: () => Promise<T> | T,
  ): Promise<T> {
    try {
      return await remoteFn();
    } catch (err) {
      if (err instanceof HttpStatusError) throw err;
      return await localFn();
    }
  }

  return {
    port: target.port,
    url: target.url,
    async status() {
      try {
        const res = await fetch(`${target.url}/api/tickets`, {
          signal: AbortSignal.timeout(2000),
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const snapshot = (await res.json()) as DashboardSnapshot;
        return { running: true, port: target.port, url: target.url, snapshot };
      } catch {
        return { running: false, port: target.port, url: target.url };
      }
    },
    list() {
      return withFallback(
        async () => {
          const res = await fetch(`${target.url}/api/tickets`, {
            signal: AbortSignal.timeout(1500),
          });
          if (!res.ok) throw new HttpStatusError(res.status, `tickets HTTP ${res.status}`);
          return (await res.json()) as DashboardSnapshot;
        },
        () => store.scan(),
      );
    },
    createBacklog(title) {
      return withFallback(
        async () => {
          const data = await postJson<DashboardSnapshot & { created?: TicketSummary }>(
            `${target.url}/api/create`,
            { title },
            'create',
          );
          return data.created ?? null;
        },
        () => store.createBacklog(title),
      );
    },
    move(id, to) {
      return withFallback<DashboardSnapshot | { movedFrom: TicketStatus; pruned: string[] } | null>(
        () => postJson<DashboardSnapshot>(`${target.url}/api/move`, { id, to }, 'move'),
        () => store.move(id, to),
      );
    },
    review(id) {
      return withFallback(
        async () => {
          const res = await fetch(`${target.url}/api/review?id=${encodeURIComponent(id)}`, {
            signal: AbortSignal.timeout(1500),
          });
          if (!res.ok) throw new HttpStatusError(res.status, `review HTTP ${res.status}`);
          return (await res.json()) as WorktreeReview;
        },
        () => inspectTicketWorktree(config, id),
      );
    },
    handoff(input) {
      return postJson<DashboardSnapshot & { handoff?: HandoffEvent }>(
        `${target.url}/api/handoff`,
        {
          id: input.id,
          commit: input.commit ?? '',
          summary: input.summary ?? '',
          status: input.status ?? 'ready',
          force: Boolean(input.force),
        },
        'handoff',
      );
    },
    finalize(id, archive = true) {
      return postJson<DashboardSnapshot & { pruned?: string[] }>(
        `${target.url}/api/finalize`,
        { id, archive },
        'finalize',
      );
    },
    merge(id, archive = true) {
      return postJson<
        DashboardSnapshot & {
          merged?: { commit: string; baseBranch: string };
          pruned?: string[];
        }
      >(`${target.url}/api/merge`, { id, archive }, 'merge');
    },
    spawn(id, model) {
      return postJson<
        DashboardSnapshot & {
          spawn?: {
            ok: boolean;
            ticketId: string;
            conversationId?: string;
            branch?: string;
            error?: string;
          };
        }
      >(`${target.url}/api/spawn`, model ? { id, model } : { id }, 'spawn');
    },
    spawnWave(maxConcurrency) {
      return postJson<DashboardSnapshot & { spawned?: { ok: boolean; ticketId: string }[] }>(
        `${target.url}/api/spawn-wave`,
        maxConcurrency ? { maxConcurrency } : {},
        'spawn-wave',
      );
    },
    followup(id, message) {
      return postJson<{ ok: true; conversationId: string }>(
        `${target.url}/api/followup`,
        { id, message },
        'followup',
      );
    },
    prune() {
      return withFallback(
        async () => {
          const data = await postJson<DashboardSnapshot & { pruned?: string[] }>(
            `${target.url}/api/prune`,
            {},
            'prune',
          );
          return { pruned: data.pruned ?? [], snapshot: data };
        },
        () => {
          const pruned = store.pruneCompleted();
          return { pruned, snapshot: store.scan() };
        },
      );
    },
    async waitHandoff(timeoutSeconds) {
      const query = timeoutSeconds ? `?timeout=${timeoutSeconds}` : '';
      const { status, body } = await new Promise<{ status: number; body: string }>(
        (resolveReq, rejectReq) => {
          const req = httpGet(`${target.url}/api/wait-handoff${query}`, (res) => {
            const chunks: Buffer[] = [];
            res.on('data', (chunk: Buffer) => chunks.push(chunk));
            res.on('end', () =>
              resolveReq({
                status: res.statusCode ?? 0,
                body: Buffer.concat(chunks).toString('utf8'),
              }),
            );
          });
          req.setTimeout(0);
          req.on('error', rejectReq);
        },
      );
      if (status === 204) return null;
      if (status < 200 || status >= 300) {
        throw new HttpStatusError(status, `wait-handoff HTTP ${status}: ${body}`);
      }
      return JSON.parse(body) as HandoffEvent;
    },
  };
}
