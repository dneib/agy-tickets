import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { createConversation, getConversationRunState } from './antigravity.ts';
import { loadProjectConfig, resolveAntigravityConfig } from './config.ts';
import { createLogger, type Logger } from './logger.ts';
import { upsertTicketField } from './markdown.ts';
import { buildTicketPrompt } from './prompt.ts';
import { readSpecDocument, TicketStore } from './store.ts';
import {
  STATUSES,
  SAFE_ID_RE,
  type AgentRunState,
  type AntigravityConfig,
  type DashboardSnapshot,
  type ProjectConfig,
  type SpawnResult,
  type TicketStatus,
} from './types.ts';
import { watchTicketFolders } from './watcher.ts';
import { ensureTicketWorktree } from './worktree.ts';

const DEFAULT_PORT = 4310;
const AGENT_STATE_TTL_MS = 3000;

export interface DashboardHandle {
  server: Server;
  port: number;
  url: string;
  close: () => Promise<void>;
}

function readJsonBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  return new Promise((resolvePromise, rejectPromise) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size > 8192) {
        rejectPromise(new Error('Body too large'));
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      try {
        const text = Buffer.concat(chunks).toString('utf8');
        resolvePromise(text ? (JSON.parse(text) as Record<string, unknown>) : {});
      } catch (err) {
        rejectPromise(err);
      }
    });
    req.on('error', rejectPromise);
  });
}

function loadStaticUiBuffers(): { html: Buffer; css: Buffer; js: Buffer } {
  const uiDir = resolve(import.meta.dirname, '..', 'ui');
  return {
    html: readFileSync(join(uiDir, 'index.html')),
    css: readFileSync(join(uiDir, 'styles.css')),
    js: readFileSync(join(uiDir, 'app.js')),
  };
}

export async function spawnTicketAgent(options: {
  config: ProjectConfig;
  store: TicketStore;
  ticketId: string;
  antigravity?: AntigravityConfig | null;
  logger?: Logger;
}): Promise<SpawnResult> {
  const { config, store, ticketId, logger } = options;
  const ticket = store.scan().tickets.find((item) => item.id === ticketId);
  if (!ticket) {
    return { ok: false, ticketId, error: 'Ticket not found' };
  }
  if (ticket.conversationId) {
    return {
      ok: true,
      ticketId: ticket.id,
      branch: ticket.branch,
      worktree: ticket.worktree,
      conversationId: ticket.conversationId,
      reused: true,
    };
  }
  const agConfig =
    options.antigravity !== undefined
      ? options.antigravity
      : resolveAntigravityConfig(undefined, config.model);
  if (!agConfig) {
    return {
      ok: false,
      ticketId: ticket.id,
      error:
        'Antigravity ConversationService env (ANTIGRAVITY_LS_ADDRESS / ANTIGRAVITY_CSRF_TOKEN) is not set',
    };
  }
  if (ticket.status !== 'in-progress') {
    store.move(ticket.id, 'in-progress', false);
  }
  const wt = ensureTicketWorktree(config, ticket.id);
  logger?.log('worktree.ready', {
    ticket: ticket.id,
    branch: wt.branch,
    created: wt.created,
    path: wt.path,
  });

  const created = await createConversation(agConfig, {
    title: `[${ticket.key}] ${ticket.title}`,
    tags: ['ticket', ticket.id],
    model: agConfig.model ?? config.model,
    promptText: buildTicketPrompt(config, ticket, wt.path, wt.branch),
  });
  if (!created.ok) {
    logger?.log('agent.spawn.error', { ticket: ticket.id, error: created.error });
    return {
      ok: false,
      ticketId: ticket.id,
      branch: wt.branch,
      worktree: wt.path,
      error: created.error,
    };
  }

  const ticketFile = join(config.ticketsRoot, 'in-progress', `${ticket.id}.md`);
  if (existsSync(ticketFile)) {
    upsertTicketField(ticketFile, 'Branch', wt.branch);
    upsertTicketField(ticketFile, 'Worktree', wt.path);
    upsertTicketField(ticketFile, 'Conversation', created.conversationId);
  }
  logger?.log('agent.spawn', {
    ticket: ticket.id,
    conversation: created.conversationId,
    branch: wt.branch,
    model: agConfig.model ?? config.model,
  });

  return {
    ok: true,
    ticketId: ticket.id,
    branch: wt.branch,
    worktree: wt.path,
    conversationId: created.conversationId,
    reused: false,
  };
}

export async function startDashboardServer(options: {
  ticketsRoot?: string;
  config?: ProjectConfig;
  port?: number;
  autoSpawn?: boolean;
  model?: string;
  repoRoot?: string;
  worktreeRoot?: string;
  antigravity?: Partial<AntigravityConfig> | null;
  logger?: Logger;
}): Promise<DashboardHandle> {
  const config =
    options.config ??
    loadProjectConfig({
      cwd: options.repoRoot,
      explicitRoot: options.ticketsRoot,
      worktreeDir: options.worktreeRoot,
      model: options.model,
    });
  if (options.repoRoot) config.repoRoot = resolve(options.repoRoot);
  if (options.worktreeRoot) config.worktreesDir = resolve(options.worktreeRoot);
  if (options.model) config.model = options.model;

  mkdirSync(config.ticketsRoot, { recursive: true });
  const store = new TicketStore(config.ticketsRoot, config.projectName);
  const logger = options.logger ?? createLogger();
  const ui = loadStaticUiBuffers();
  const clients = new Set<ServerResponse>();
  let autoSpawn = Boolean(options.autoSpawn);
  let selectedModel = options.model ?? config.model;
  const inFlightSpawns = new Set<string>();
  const agentStateCache = new Map<string, { state: AgentRunState; checkedAt: number }>();

  const currentAgConfig = (): AntigravityConfig | null =>
    resolveAntigravityConfig(
      options.antigravity === null
        ? null
        : { ...(options.antigravity ?? {}), model: selectedModel },
      selectedModel,
    );

  const buildSnapshot = async (enrichAgentState = false): Promise<DashboardSnapshot> => {
    const ag = currentAgConfig();
    const snapshot = store.scan({
      autoSpawn,
      antigravityReady: Boolean(ag),
      model: ag?.model ?? selectedModel,
    });
    if (enrichAgentState && ag) {
      const now = Date.now();
      const active = snapshot.tickets.filter(
        (t) => t.status === 'in-progress' && t.conversationId,
      );
      await Promise.all(
        active.map(async (ticket) => {
          const cached = agentStateCache.get(ticket.conversationId);
          if (cached && now - cached.checkedAt < AGENT_STATE_TTL_MS) {
            ticket.agentState = cached.state;
            return;
          }
          const state = await getConversationRunState(ag, ticket.conversationId);
          agentStateCache.set(ticket.conversationId, { state, checkedAt: Date.now() });
          ticket.agentState = state;
        }),
      );
    }
    return snapshot;
  };

  const broadcast = async (): Promise<void> => {
    if (clients.size === 0) return;
    const payload = `data: ${JSON.stringify(await buildSnapshot(true))}\n\n`;
    for (const res of clients) {
      res.write(payload);
    }
  };

  const stopWatching = watchTicketFolders(config.ticketsRoot, (evt) => {
    logger.log('fs.change', { folder: evt.status, file: evt.filename || undefined });
    void broadcast();
  });

  const keepAliveTimer = setInterval(() => {
    for (const res of clients) {
      res.write(': keepalive\n\n');
    }
  }, 25_000);

  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    const pathname = url.pathname;

    if (pathname === '/api/tickets' && req.method === 'GET') {
      void buildSnapshot(true).then((snapshot) => {
        res.writeHead(200, {
          'Content-Type': 'application/json; charset=utf-8',
          'Cache-Control': 'no-store',
        });
        res.end(JSON.stringify(snapshot, null, 2));
      });
      return;
    }

    if (pathname === '/api/move' && req.method === 'POST') {
      void readJsonBody(req)
        .then(async (body) => {
          const id = typeof body['id'] === 'string' ? body['id'] : '';
          const to = typeof body['to'] === 'string' ? body['to'] : '';
          if (!STATUSES.includes(to as TicketStatus)) {
            res.writeHead(400).end('Invalid target status');
            return;
          }
          const moved = store.move(id, to as TicketStatus);
          if (!moved) {
            res.writeHead(404).end('Ticket not found');
            return;
          }
          logger.log('ticket.move', {
            ticket: id,
            from: moved.movedFrom,
            to,
            pruned: moved.pruned.length || undefined,
          });
          if (moved.pruned.length > 0) {
            logger.log('ticket.prune', {
              count: moved.pruned.length,
              tickets: moved.pruned.join(','),
            });
          }

          let spawn: SpawnResult | undefined;
          if (
            to === 'in-progress' &&
            moved.movedFrom !== 'in-progress' &&
            autoSpawn &&
            !inFlightSpawns.has(id)
          ) {
            inFlightSpawns.add(id);
            try {
              spawn = await spawnTicketAgent({
                config,
                store,
                ticketId: id,
                antigravity: currentAgConfig(),
                logger,
              });
            } finally {
              inFlightSpawns.delete(id);
            }
          }
          const snapshot = await buildSnapshot(true);
          void broadcast();
          res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
          res.end(JSON.stringify(spawn ? { ...snapshot, spawn } : snapshot));
        })
        .catch(() => res.writeHead(400).end('Invalid JSON payload'));
      return;
    }

    if (pathname === '/api/spawn' && req.method === 'POST') {
      void readJsonBody(req)
        .then(async (body) => {
          const id = typeof body['id'] === 'string' ? body['id'] : '';
          if (!id || !SAFE_ID_RE.test(id)) {
            res.writeHead(400).end('Invalid ticket id');
            return;
          }
          if (inFlightSpawns.has(id)) {
            res.writeHead(409).end('Spawn already in progress');
            return;
          }
          inFlightSpawns.add(id);
          let spawn: SpawnResult;
          try {
            spawn = await spawnTicketAgent({
              config,
              store,
              ticketId: id,
              antigravity: currentAgConfig(),
              logger,
            });
          } finally {
            inFlightSpawns.delete(id);
          }
          const snapshot = await buildSnapshot(true);
          void broadcast();
          res.writeHead(spawn.ok ? 200 : 502, {
            'Content-Type': 'application/json; charset=utf-8',
          });
          res.end(JSON.stringify({ ...snapshot, spawn }));
        })
        .catch(() => res.writeHead(400).end('Invalid JSON payload'));
      return;
    }

    if (pathname === '/api/config' && req.method === 'POST') {
      void readJsonBody(req)
        .then(async (body) => {
          let changed = false;
          if (typeof body['autoSpawn'] === 'boolean') {
            autoSpawn = body['autoSpawn'];
            changed = true;
          }
          if (typeof body['model'] === 'string' && body['model'].trim()) {
            selectedModel = body['model'].trim();
            changed = true;
          }
          if (changed) {
            logger.log('config.update', { autoSpawn, model: selectedModel });
          }
          const snapshot = await buildSnapshot(false);
          void broadcast();
          res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
          res.end(JSON.stringify(snapshot));
        })
        .catch(() => res.writeHead(400).end('Invalid JSON payload'));
      return;
    }

    if (pathname === '/api/prune' && req.method === 'POST') {
      const pruned = store.pruneCompleted();
      logger.log('ticket.prune', {
        count: pruned.length,
        tickets: pruned.join(',') || 'none',
      });
      void buildSnapshot(false).then((snapshot) => {
        void broadcast();
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ ...snapshot, pruned }));
      });
      return;
    }

    if (pathname === '/api/create' && req.method === 'POST') {
      void readJsonBody(req)
        .then(async (body) => {
          const title = typeof body['title'] === 'string' ? body['title'] : '';
          const created = store.createBacklog(title);
          if (!created) {
            res.writeHead(400).end('Ticket title required');
            return;
          }
          logger.log('ticket.create', { ticket: created.id, title: created.title });
          const snapshot = await buildSnapshot(false);
          void broadcast();
          res.writeHead(201, { 'Content-Type': 'application/json; charset=utf-8' });
          res.end(JSON.stringify({ ...snapshot, created }));
        })
        .catch(() => res.writeHead(400).end('Invalid JSON payload'));
      return;
    }

    if (pathname === '/api/spec' && req.method === 'GET') {
      const content = readSpecDocument(
        config.repoRoot,
        config.specsRoot,
        url.searchParams.get('path') ?? '',
      );
      if (content === null) {
        res.writeHead(404).end('Spec not found');
        return;
      }
      res.writeHead(200, {
        'Content-Type': 'text/plain; charset=utf-8',
        'Cache-Control': 'no-store',
      });
      res.end(content);
      return;
    }

    if (pathname === '/events') {
      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        Connection: 'keep-alive',
      });
      clients.add(res);
      logger.log('sse.connect', { clients: clients.size });
      void buildSnapshot(true).then((snapshot) => {
        if (!res.destroyed) res.write(`data: ${JSON.stringify(snapshot)}\n\n`);
      });
      req.on('close', () => {
        clients.delete(res);
        logger.log('sse.disconnect', { clients: clients.size });
      });
      return;
    }

    if (pathname === '/') {
      res.writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'no-store',
      });
      res.end(ui.html);
      return;
    }
    if (pathname === '/styles.css') {
      res.writeHead(200, {
        'Content-Type': 'text/css; charset=utf-8',
        'Cache-Control': 'no-store',
      });
      res.end(ui.css);
      return;
    }
    if (pathname === '/app.js') {
      res.writeHead(200, {
        'Content-Type': 'text/javascript; charset=utf-8',
        'Cache-Control': 'no-store',
      });
      res.end(ui.js);
      return;
    }

    res.writeHead(404).end('Not found');
  });

  await new Promise<void>((resolvePromise, rejectPromise) => {
    server.once('error', rejectPromise);
    server.listen(options.port ?? DEFAULT_PORT, '127.0.0.1', () => resolvePromise());
  });

  const address = server.address();
  const actualPort =
    typeof address === 'object' && address ? address.port : (options.port ?? DEFAULT_PORT);
  const url = `http://127.0.0.1:${actualPort}`;
  logger.log('server.start', {
    url,
    tickets: config.ticketsRoot,
    autoSpawn,
    antigravity: Boolean(currentAgConfig()),
  });

  const close = (): Promise<void> =>
    new Promise((resolvePromise) => {
      clearInterval(keepAliveTimer);
      stopWatching();
      for (const client of clients) client.end();
      clients.clear();
      server.close(() => {
        logger.log('server.stop', { url });
        resolvePromise();
      });
    });

  return { server, port: actualPort, url, close };
}
