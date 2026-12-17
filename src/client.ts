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
  SpawnResult,
  TicketStatus,
  TicketSummary,
  WaveSkip,
  WorktreeReview,
} from './types.ts';
import { inspectTicketWorktree } from './worktree.ts';

const SERVER_FILE = '.agy-tickets-server.json';

export type TicketMoveResult =
  DashboardSnapshot | { movedFrom: TicketStatus; pruned: string[] } | null;
export type TicketHandoffResponse = DashboardSnapshot & { handoff?: HandoffEvent };
export type TicketFinalizeResponse = DashboardSnapshot & { pruned?: string[] };
export type TicketAbortResponse = DashboardSnapshot & {
  aborted?: {
    ticketId: string;
    removedWorktree: boolean;
    removedBranch: boolean;
    warning?: string;
  };
};
export type TicketMergeResponse = DashboardSnapshot & {
  merged?: { commit: string; baseBranch: string };
  pruned?: string[];
};
export type TicketSpawnResponse = DashboardSnapshot & { spawn?: SpawnResult };
export type TicketWaveResponse = DashboardSnapshot & {
  spawned?: SpawnResult[];
  skipped?: WaveSkip[];
};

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
  writeFileSync(
    tmpPath,
    `${JSON.stringify(info, null, 2)}
`,
    'utf8',
  );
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

async function getJson<T>(url: string, label: string, timeoutMs = 1500): Promise<T> {
  const res = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) });
  if (!res.ok) {
    throw new HttpStatusError(res.status, `${label} HTTP ${res.status}: ${await res.text()}`);
  }
  return (await res.json()) as T;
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
  move: (id: string, to: TicketStatus) => Promise<TicketMoveResult>;
  review: (id: string) => Promise<WorktreeReview>;
  handoff: (input: {
    id: string;
    commit?: string;
    summary?: string;
    status?: 'ready' | 'blocked';
    force?: boolean;
  }) => Promise<TicketHandoffResponse>;
  finalize: (id: string, archive?: boolean) => Promise<TicketFinalizeResponse>;
  abort: (id: string, archive?: boolean) => Promise<TicketAbortResponse>;
  merge: (id: string, archive?: boolean) => Promise<TicketMergeResponse>;
  spawn: (id: string, model?: string) => Promise<TicketSpawnResponse>;
  spawnWave: (maxConcurrency?: number, ids?: string[]) => Promise<TicketWaveResponse>;
  spawnStacked: (options?: {
    maxConcurrency?: number;
    ids?: string[];
    category?: string;
    ticketId?: string;
  }) => Promise<TicketWaveResponse>;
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
        const snapshot = await getJson<DashboardSnapshot>(
          `${target.url}/api/tickets`,
          'tickets',
          2000,
        );
        return { running: true, port: target.port, url: target.url, snapshot };
      } catch {
        return { running: false, port: target.port, url: target.url };
      }
    },
    list() {
      return withFallback(
        () => getJson<DashboardSnapshot>(`${target.url}/api/tickets`, 'tickets'),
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
      return withFallback<TicketMoveResult>(
        () => postJson<DashboardSnapshot>(`${target.url}/api/move`, { id, to }, 'move'),
        () => store.move(id, to),
      );
    },
    review(id) {
      return withFallback(
        () =>
          getJson<WorktreeReview>(
            `${target.url}/api/review?id=${encodeURIComponent(id)}`,
            'review',
            15_000,
          ),
        () => inspectTicketWorktree(config, id),
      );
    },
    handoff(input) {
      return postJson<TicketHandoffResponse>(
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
      return postJson<TicketFinalizeResponse>(
        `${target.url}/api/finalize`,
        { id, archive },
        'finalize',
      );
    },
    abort(id, archive = true) {
      return postJson<TicketAbortResponse>(`${target.url}/api/abort`, { id, archive }, 'abort');
    },
    merge(id, archive = true) {
      return postJson<TicketMergeResponse>(`${target.url}/api/merge`, { id, archive }, 'merge');
    },
    spawn(id, model) {
      return postJson<TicketSpawnResponse>(
        `${target.url}/api/spawn`,
        model ? { id, model } : { id },
        'spawn',
      );
    },
    spawnWave(maxConcurrency, ids) {
      return postJson<TicketWaveResponse>(
        `${target.url}/api/spawn-wave`,
        {
          ...(maxConcurrency ? { maxConcurrency } : {}),
          ...(ids && ids.length > 0 ? { ids } : {}),
        },
        'spawn-wave',
      );
    },
    spawnStacked(options = {}) {
      return postJson<TicketWaveResponse>(
        `${target.url}/api/spawn-stacked`,
        {
          ...(options.maxConcurrency ? { maxConcurrency: options.maxConcurrency } : {}),
          ...(options.ids && options.ids.length > 0 ? { ids: options.ids } : {}),
          ...(options.category ? { category: options.category } : {}),
          ...(options.ticketId ? { id: options.ticketId } : {}),
        },
        'spawn-stacked',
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
          const data = await postJson<TicketFinalizeResponse>(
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
