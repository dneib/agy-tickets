import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import {
  archiveConversation,
  createConversation,
  getConversationInfo,
  isQuotaError,
} from './antigravity.ts';
import { loadProjectConfig, resolveAntigravityConfig } from './config.ts';
import { createLogger, type Logger } from './logger.ts';
import {
  scopesOverlap,
  updateTicketEditableFields,
  upsertTicketField,
} from './markdown.ts';
import { appendMetric, summarizeMetrics } from './metrics.ts';
import { buildTicketPrompt } from './prompt.ts';
import { readSpecDocument, TicketStore } from './store.ts';
import {
  STATUSES,
  SAFE_ID_RE,
  type AgentRunState,
  type AntigravityConfig,
  type DashboardSnapshot,
  type HandoffEvent,
  type LogEntry,
  type ProjectConfig,
  type SpawnResult,
  type TicketStatus,
} from './types.ts';
import { watchTicketFolders } from './watcher.ts';
import {
  ensureTicketWorktree,
  inspectTicketWorktree,
  mergeAndCleanupWorktree,
} from './worktree.ts';

const DEFAULT_PORT = 4310;
const AGENT_STATE_TTL_MS = 3000;
const DEFAULT_POLL_MS = 5000;
const MAX_LOG_ENTRIES = 200;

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
  dashboardUrl?: string;
  antigravity?: AntigravityConfig | null;
  modelOverride?: string;
  logger?: Logger;
}): Promise<SpawnResult> {
  const { config, store, ticketId, dashboardUrl, modelOverride, logger } = options;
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
      model: ticket.model || undefined,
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

  const primaryModel = modelOverride || ticket.model || agConfig.model || config.model;
  const candidates = [...new Set([primaryModel, ...config.fallbackModels].filter(Boolean))];
  const promptText = buildTicketPrompt(config, ticket, wt.path, wt.branch, dashboardUrl);
  let usedModel = primaryModel;
  let created = await createConversation(agConfig, {
    title: `[${ticket.key}] ${ticket.title}`,
    tags: ['ticket', ticket.id],
    model: usedModel,
    promptText,
  });

  if (!created.ok && isQuotaError(created.error)) {
    for (const fallback of candidates.slice(1)) {
      logger?.log('agent.spawn.fallback', {
        ticket: ticket.id,
        from: usedModel,
        to: fallback,
      });
      usedModel = fallback;
      created = await createConversation(agConfig, {
        title: `[${ticket.key}] ${ticket.title}`,
        tags: ['ticket', ticket.id],
        model: usedModel,
        promptText,
      });
      if (created.ok || !isQuotaError(created.error)) break;
    }
  }

  if (!created.ok) {
    logger?.log('agent.spawn.error', { ticket: ticket.id, error: created.error });
    const fallbackSuggested = candidates.find((m) => m !== usedModel);
    return {
      ok: false,
      ticketId: ticket.id,
      branch: wt.branch,
      worktree: wt.path,
      model: usedModel,
      ...(fallbackSuggested ? { fallbackSuggested } : {}),
      error: created.error,
    };
  }

  const spawnedAt = new Date().toISOString();
  const ticketFile = join(config.ticketsRoot, 'in-progress', `${ticket.id}.md`);
  if (existsSync(ticketFile)) {
    upsertTicketField(ticketFile, 'Branch', wt.branch);
    upsertTicketField(ticketFile, 'Worktree', wt.path);
    upsertTicketField(ticketFile, 'Conversation', created.conversationId);
    upsertTicketField(ticketFile, 'Model', usedModel);
    upsertTicketField(ticketFile, 'Spawned at', spawnedAt);
    const spawnerId = process.env['ANTIGRAVITY_CONVERSATION_ID'] ?? '';
    if (spawnerId) {
      upsertTicketField(ticketFile, 'Spawner', spawnerId);
    }
  }
  appendMetric(config.ticketsRoot, {
    ts: spawnedAt,
    event: 'spawn',
    ticketId: ticket.id,
    model: usedModel,
  });
  logger?.log('agent.spawn', {
    ticket: ticket.id,
    conversation: created.conversationId,
    branch: wt.branch,
    model: usedModel,
  });

  return {
    ok: true,
    ticketId: ticket.id,
    branch: wt.branch,
    worktree: wt.path,
    conversationId: created.conversationId,
    model: usedModel,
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
  agentPollIntervalMs?: number;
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
  const knownInProgress = new Set<string>(
    store
      .scan()
      .tickets.filter((t) => t.status === 'in-progress')
      .map((t) => t.id),
  );
  const ui = loadStaticUiBuffers();
  const clients = new Set<ServerResponse>();
  const recentLogs: LogEntry[] = [];
  const handoffQueue: HandoffEvent[] = [];
  const handoffWaiters = new Set<(evt: HandoffEvent | null) => void>();
  const lastRunStates = new Map<string, AgentRunState>();

  let autoSpawn = Boolean(options.autoSpawn);
  let selectedModel = options.model ?? config.model;
  let actualUrl = `http://127.0.0.1:${options.port ?? DEFAULT_PORT}`;
  const inFlightSpawns = new Set<string>();
  const agentStateCache = new Map<
    string,
    { state: AgentRunState; updateTime: string; checkedAt: number }
  >();

  const baseLogger = options.logger ?? createLogger();
  const tapLogger = createLogger({
    quiet: true,
    onEntry: (entry) => {
      recentLogs.push(entry);
      if (recentLogs.length > MAX_LOG_ENTRIES) recentLogs.shift();
      if (clients.size > 0) {
        const frame = `event: log\ndata: ${JSON.stringify(entry)}\n\n`;
        for (const res of clients) {
          if (!res.destroyed) res.write(frame);
        }
      }
    },
  });
  const logger: Logger = {
    log(event, fields) {
      tapLogger.log(event, fields);
      baseLogger.log(event, fields);
    },
  };

  const currentAgConfig = (): AntigravityConfig | null =>
    resolveAntigravityConfig(
      options.antigravity === null
        ? null
        : { ...(options.antigravity ?? {}), model: selectedModel },
      selectedModel,
    );

  const shouldTrackAgent = (t: {
    conversationId: string;
    handoff: string;
    status: TicketStatus;
  }): boolean =>
    Boolean(
      t.conversationId &&
        t.handoff !== 'merged' &&
        (t.status === 'in-progress' || (t.status === 'done' && t.handoff !== 'ready')),
    );

  const buildSnapshot = async (enrichAgentState = false): Promise<DashboardSnapshot> => {
    const ag = currentAgConfig();
    const snapshot = store.scan({
      autoSpawn,
      antigravityReady: Boolean(ag),
      model: ag?.model ?? selectedModel,
      maxConcurrency: config.maxConcurrency,
      fallbackModels: config.fallbackModels,
      staleMinutes: config.staleMinutes,
    });
    const inProgress = snapshot.tickets.filter((t) => t.status === 'in-progress');
    for (const ticket of snapshot.tickets) {
      if (ticket.scope.length === 0) continue;
      const conflicts = inProgress
        .filter((other) => other.id !== ticket.id && scopesOverlap(ticket.scope, other.scope))
        .map((other) => other.key);
      if (conflicts.length > 0) ticket.conflictsWith = conflicts;
    }
    if (enrichAgentState && ag) {
      const now = Date.now();
      const active = snapshot.tickets.filter(shouldTrackAgent);
      await Promise.all(
        active.map(async (ticket) => {
          const cached = agentStateCache.get(ticket.conversationId);
          if (cached && now - cached.checkedAt < AGENT_STATE_TTL_MS) {
            if (!lastRunStates.has(ticket.id)) lastRunStates.set(ticket.id, cached.state);
            ticket.agentState = cached.state;
            if (cached.updateTime) ticket.agentUpdatedAt = cached.updateTime;
            return;
          }
          const info = await getConversationInfo(ag, ticket.conversationId);
          agentStateCache.set(ticket.conversationId, {
            state: info.state,
            updateTime: info.updateTime,
            checkedAt: Date.now(),
          });
          lastRunStates.set(ticket.id, info.state);
          ticket.agentState = info.state;
          if (info.updateTime) ticket.agentUpdatedAt = info.updateTime;
        }),
      );
    }
    return snapshot;
  };

  const broadcast = async (): Promise<void> => {
    if (clients.size === 0) return;
    const payload = `data: ${JSON.stringify(await buildSnapshot(true))}\n\n`;
    for (const res of clients) {
      if (!res.destroyed) res.write(payload);
    }
  };

  const emitHandoff = (evt: HandoffEvent): void => {
    logger.log(evt.reason === 'claim' ? 'ticket.claim' : 'agent.handoff', {
      ticket: evt.ticketId,
      reason: evt.reason,
      commit: evt.commit || undefined,
      branch: evt.branch || undefined,
    });
    const nextWaiter = handoffWaiters.values().next().value as
      | ((value: HandoffEvent | null) => void)
      | undefined;
    if (nextWaiter) {
      handoffWaiters.delete(nextWaiter);
      nextWaiter(evt);
    } else {
      handoffQueue.push(evt);
    }
  };

  const stopWatching = watchTicketFolders(config.ticketsRoot, (evt) => {
    logger.log('fs.change', { folder: evt.status, file: evt.filename || undefined });
    const currentInProgress = store.scan().tickets.filter((t) => t.status === 'in-progress');
    const currentIds = new Set(currentInProgress.map((t) => t.id));
    for (const id of knownInProgress) {
      if (!currentIds.has(id)) knownInProgress.delete(id);
    }
    for (const ticket of currentInProgress) {
      if (knownInProgress.has(ticket.id)) continue;
      knownInProgress.add(ticket.id);
      if (!autoSpawn) {
        emitHandoff({
          ticketId: ticket.id,
          branch: ticket.branch,
          worktree: ticket.worktree,
          conversationId: ticket.conversationId,
          spawnerId: ticket.spawnerId,
          commit: ticket.implementedIn,
          summary: ticket.title,
          reason: 'claim',
          ts: new Date().toISOString(),
        });
      }
    }
    void broadcast();
  });

  const pollMs = options.agentPollIntervalMs ?? DEFAULT_POLL_MS;
  const agentPollTimer =
    pollMs > 0
      ? setInterval(() => {
          const ag = currentAgConfig();
          if (!ag) return;
          const active = store.scan().tickets.filter(shouldTrackAgent);
          for (const ticket of active) {
            void getConversationInfo(ag, ticket.conversationId).then((info) => {
              const prevState = lastRunStates.get(ticket.id);
              lastRunStates.set(ticket.id, info.state);
              agentStateCache.set(ticket.conversationId, {
                state: info.state,
                updateTime: info.updateTime,
                checkedAt: Date.now(),
              });
              if (prevState !== undefined && prevState !== info.state) {
                logger.log('agent.state', { ticket: ticket.id, from: prevState, to: info.state });
                void broadcast();
              }
            });
          }
        }, pollMs)
      : undefined;

  const keepAliveTimer = setInterval(() => {
    for (const res of clients) {
      if (!res.destroyed) res.write(': keepalive\n\n');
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

    if (pathname === '/api/logs' && req.method === 'GET') {
      res.writeHead(200, {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store',
      });
      res.end(JSON.stringify(recentLogs));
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
          const preTicket = store.scan().tickets.find((t) => t.id === id);
          if (to === 'in-progress') knownInProgress.add(id);
          else knownInProgress.delete(id);
          const moved = store.move(id, to as TicketStatus);
          if (!moved) {
            if (to === 'in-progress') knownInProgress.delete(id);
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

          let warning: string | undefined;
          const ag = currentAgConfig();
          if (
            to === 'done' &&
            preTicket?.conversationId &&
            preTicket.handoff !== 'ready' &&
            preTicket.handoff !== 'merged'
          ) {
            const state = ag
              ? (await getConversationInfo(ag, preTicket.conversationId)).state
              : 'unknown';
            if (state === 'running') {
              warning = `Agent ${preTicket.conversationId.slice(0, 12)} is still running — wait for /api/handoff before merging`;
              logger.log('ticket.move.warning', { ticket: id, reason: 'agent-still-running' });
            } else {
              warning = `Agent ${preTicket.conversationId.slice(0, 12)} has not called /api/handoff yet (may still have background tasks running)`;
              logger.log('ticket.move.warning', { ticket: id, reason: 'handoff-not-received' });
            }
          }

          let spawn: SpawnResult | undefined;
          if (to === 'in-progress' && moved.movedFrom !== 'in-progress') {
            if (autoSpawn && !inFlightSpawns.has(id)) {
              inFlightSpawns.add(id);
              try {
                spawn = await spawnTicketAgent({
                  config,
                  store,
                  ticketId: id,
                  dashboardUrl: actualUrl,
                  antigravity: ag,
                  logger,
                });
              } finally {
                inFlightSpawns.delete(id);
              }
            } else if (!autoSpawn) {
              emitHandoff({
                ticketId: id,
                branch: preTicket?.branch ?? '',
                worktree: preTicket?.worktree ?? '',
                conversationId: preTicket?.conversationId ?? '',
                spawnerId: preTicket?.spawnerId ?? '',
                commit: preTicket?.implementedIn ?? '',
                summary: preTicket?.title ?? id,
                reason: 'claim',
                ts: new Date().toISOString(),
              });
            }
          }
          const snapshot = await buildSnapshot(true);
          void broadcast();
          res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
          res.end(
            JSON.stringify({
              ...snapshot,
              ...(spawn ? { spawn } : {}),
              ...(warning ? { warning } : {}),
            }),
          );
        })
        .catch(() => res.writeHead(400).end('Invalid JSON payload'));
      return;
    }

    if (pathname === '/api/spawn' && req.method === 'POST') {
      void readJsonBody(req)
        .then(async (body) => {
          const id = typeof body['id'] === 'string' ? body['id'] : '';
          const modelOverride =
            typeof body['model'] === 'string' && body['model'].trim()
              ? body['model'].trim()
              : undefined;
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
              dashboardUrl: actualUrl,
              antigravity: currentAgConfig(),
              modelOverride,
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

    if (pathname === '/api/spawn-wave' && req.method === 'POST') {
      void readJsonBody(req)
        .then(async (body) => {
          const maxConcurrency =
            typeof body['maxConcurrency'] === 'number' && body['maxConcurrency'] > 0
              ? body['maxConcurrency']
              : config.maxConcurrency;
          const snapBefore = store.scan();
          const active = snapBefore.tickets.filter((t) => t.status === 'in-progress');
          const slots = Math.max(0, maxConcurrency - active.length);
          const ready = snapBefore.tickets.filter((t) => t.status === 'todo' && !t.blocked);
          const chosenScopes = active.map((t) => t.scope);
          const spawned: SpawnResult[] = [];
          const ag = currentAgConfig();

          for (const candidate of ready) {
            if (spawned.length >= slots) break;
            if (chosenScopes.some((scope) => scopesOverlap(candidate.scope, scope))) continue;
            if (inFlightSpawns.has(candidate.id)) continue;
            inFlightSpawns.add(candidate.id);
            try {
              const result = await spawnTicketAgent({
                config,
                store,
                ticketId: candidate.id,
                dashboardUrl: actualUrl,
                antigravity: ag,
                logger,
              });
              spawned.push(result);
              if (result.ok) chosenScopes.push(candidate.scope);
            } finally {
              inFlightSpawns.delete(candidate.id);
            }
          }
          const snapshot = await buildSnapshot(true);
          void broadcast();
          res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
          res.end(JSON.stringify({ ...snapshot, spawned }));
        })
        .catch(() => res.writeHead(400).end('Invalid JSON payload'));
      return;
    }

    if (pathname === '/api/review' && req.method === 'GET') {
      const id = url.searchParams.get('id') ?? '';
      if (!id || !SAFE_ID_RE.test(id)) {
        res.writeHead(400).end('Invalid ticket id');
        return;
      }
      const review = inspectTicketWorktree(config, id);
      res.writeHead(200, {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store',
      });
      res.end(JSON.stringify(review));
      return;
    }

    if (pathname === '/api/merge' && req.method === 'POST') {
      void readJsonBody(req)
        .then(async (body) => {
          const id = typeof body['id'] === 'string' ? body['id'] : '';
          const shouldArchive = body['archive'] !== false;
          const ticket = store.scan().tickets.find((t) => t.id === id);
          if (!ticket) {
            res.writeHead(404).end('Ticket not found');
            return;
          }
          const merged = mergeAndCleanupWorktree(config, id);
          if (!merged.ok) {
            res.writeHead(409).end(merged.error);
            return;
          }
          const ag = currentAgConfig();
          if (shouldArchive && ticket.conversationId && ag) {
            await archiveConversation(ag, ticket.conversationId);
          }
          const ticketPath = join(config.ticketsRoot, ticket.status, `${ticket.id}.md`);
          if (existsSync(ticketPath)) {
            upsertTicketField(ticketPath, 'Implemented in', merged.commit);
            upsertTicketField(ticketPath, 'Handoff', 'merged');
          }
          knownInProgress.delete(ticket.id);
          if (ticket.status !== 'done') {
            store.move(ticket.id, 'done', false);
          }
          const pruned = store.pruneCompleted();
          const durationMs = ticket.spawnedAt
            ? Math.max(0, Date.now() - Date.parse(ticket.spawnedAt))
            : undefined;
          appendMetric(config.ticketsRoot, {
            ts: new Date().toISOString(),
            event: 'merge',
            ticketId: ticket.id,
            model: ticket.model || undefined,
            commit: merged.commit,
            ...(durationMs !== undefined && !Number.isNaN(durationMs) ? { durationMs } : {}),
          });
          logger.log('ticket.merge', {
            ticket: id,
            commit: merged.commit,
            pruned: pruned.length,
          });
          const snapshot = await buildSnapshot(false);
          void broadcast();
          res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
          res.end(JSON.stringify({ ...snapshot, merged, pruned }));
        })
        .catch(() => res.writeHead(400).end('Invalid JSON payload'));
      return;
    }

    if (pathname === '/api/update' && req.method === 'POST') {
      void readJsonBody(req)
        .then(async (body) => {
          const id = typeof body['id'] === 'string' ? body['id'] : '';
          const ticket = store.scan().tickets.find((t) => t.id === id);
          if (!ticket) {
            res.writeHead(404).end('Ticket not found');
            return;
          }
          const ticketPath = join(config.ticketsRoot, ticket.status, `${ticket.id}.md`);
          if (!existsSync(ticketPath)) {
            res.writeHead(404).end('Ticket file not found');
            return;
          }
          updateTicketEditableFields(ticketPath, {
            ...(typeof body['title'] === 'string' ? { title: body['title'] } : {}),
            ...(Array.isArray(body['scope'])
              ? { scope: body['scope'].map((s) => String(s).trim()).filter(Boolean) }
              : {}),
            ...(Array.isArray(body['blockedBy'])
              ? { blockedBy: body['blockedBy'].map((s) => String(s).trim()).filter(Boolean) }
              : {}),
            ...(typeof body['model'] === 'string' ? { model: body['model'] } : {}),
            ...(Array.isArray(body['criteria'])
              ? { criteria: body['criteria'].map((s) => String(s).trim()).filter(Boolean) }
              : {}),
          });
          logger.log('ticket.update', { ticket: id });
          const snapshot = await buildSnapshot(false);
          void broadcast();
          res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
          res.end(JSON.stringify(snapshot));
        })
        .catch(() => res.writeHead(400).end('Invalid JSON payload'));
      return;
    }

    if (pathname === '/api/metrics' && req.method === 'GET') {
      res.writeHead(200, {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store',
      });
      res.end(JSON.stringify(summarizeMetrics(config.ticketsRoot), null, 2));
      return;
    }

    if (pathname === '/api/handoff' && req.method === 'POST') {
      void readJsonBody(req)
        .then(async (body) => {
          const id = typeof body['id'] === 'string' ? body['id'] : '';
          const commit = typeof body['commit'] === 'string' ? body['commit'].trim() : '';
          const summary = typeof body['summary'] === 'string' ? body['summary'].trim() : '';
          const status = body['status'] === 'blocked' ? 'blocked' : 'ready';
          const force = body['force'] === true;
          const ticket = store.scan().tickets.find((t) => t.id === id);
          if (!ticket) {
            res.writeHead(404).end('Ticket not found');
            return;
          }
          if (status === 'ready' && ticket.worktree && !force) {
            const review = inspectTicketWorktree(config, ticket.id);
            if (review.exists && (!review.clean || review.aheadCount === 0)) {
              const reason = !review.clean
                ? `Worktree has ${review.dirtyFiles.length} uncommitted change(s) — commit first or pass force`
                : `Branch ${review.branch} has no commits ahead of ${review.baseBranch} — commit first or pass force`;
              res.writeHead(409).end(reason);
              return;
            }
          }
          const currentPath = join(config.ticketsRoot, ticket.status, `${ticket.id}.md`);
          if (existsSync(currentPath)) {
            if (status === 'ready' && commit) upsertTicketField(currentPath, 'Implemented in', commit);
            upsertTicketField(currentPath, 'Handoff', status);
          }
          if (status === 'ready' && ticket.status !== 'done') {
            knownInProgress.delete(ticket.id);
            store.move(ticket.id, 'done', true);
          }
          const durationMs = ticket.spawnedAt
            ? Math.max(0, Date.now() - Date.parse(ticket.spawnedAt))
            : undefined;
          appendMetric(config.ticketsRoot, {
            ts: new Date().toISOString(),
            event: status === 'blocked' ? 'blocked' : 'handoff',
            ticketId: ticket.id,
            model: ticket.model || undefined,
            commit: commit || ticket.implementedIn || undefined,
            ...(durationMs !== undefined && !Number.isNaN(durationMs) ? { durationMs } : {}),
          });
          const handoff: HandoffEvent = {
            ticketId: ticket.id,
            branch: ticket.branch,
            worktree: ticket.worktree,
            conversationId: ticket.conversationId,
            spawnerId: ticket.spawnerId,
            commit: commit || ticket.implementedIn,
            summary:
              summary ||
              (status === 'blocked' ? 'Agent reported a blocker' : 'Ready for spawner review and merge'),
            reason: status === 'blocked' ? 'blocked' : 'handoff',
            ts: new Date().toISOString(),
          };
          emitHandoff(handoff);
          const snapshot = await buildSnapshot(false);
          void broadcast();
          res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
          res.end(JSON.stringify({ ...snapshot, handoff }));
        })
        .catch(() => res.writeHead(400).end('Invalid JSON payload'));
      return;
    }

    if (pathname === '/api/wait-handoff' && req.method === 'GET') {
      if (handoffQueue.length > 0) {
        const next = handoffQueue.shift()!;
        res.writeHead(200, {
          'Content-Type': 'application/json; charset=utf-8',
          'Cache-Control': 'no-store',
        });
        res.end(JSON.stringify(next));
        return;
      }
      const timeoutSec = Number(url.searchParams.get('timeout') ?? '0');
      let timer: ReturnType<typeof setTimeout> | undefined;
      const waiter = (evt: HandoffEvent | null): void => {
        clearTimeout(timer);
        handoffWaiters.delete(waiter);
        if (res.destroyed) return;
        if (!evt) {
          res.writeHead(204).end();
          return;
        }
        res.writeHead(200, {
          'Content-Type': 'application/json; charset=utf-8',
          'Cache-Control': 'no-store',
        });
        res.end(JSON.stringify(evt));
      };
      handoffWaiters.add(waiter);
      if (timeoutSec > 0) {
        timer = setTimeout(() => waiter(null), timeoutSec * 1000);
      }
      req.on('close', () => {
        clearTimeout(timer);
        handoffWaiters.delete(waiter);
      });
      return;
    }

    if (pathname === '/api/finalize' && req.method === 'POST') {
      void readJsonBody(req)
        .then(async (body) => {
          const id = typeof body['id'] === 'string' ? body['id'] : '';
          const shouldArchive = body['archive'] !== false;
          const ticket = store.scan().tickets.find((t) => t.id === id);
          if (!ticket) {
            res.writeHead(404).end('Ticket not found');
            return;
          }
          const ag = currentAgConfig();
          if (shouldArchive && ticket.conversationId && ag) {
            await archiveConversation(ag, ticket.conversationId);
          }
          const ticketPath = join(config.ticketsRoot, ticket.status, `${ticket.id}.md`);
          if (existsSync(ticketPath)) {
            upsertTicketField(ticketPath, 'Handoff', 'merged');
          }
          if (ticket.status !== 'done') {
            store.move(ticket.id, 'done', false);
          }
          const pruned = store.pruneCompleted();
          const durationMs = ticket.spawnedAt
            ? Math.max(0, Date.now() - Date.parse(ticket.spawnedAt))
            : undefined;
          appendMetric(config.ticketsRoot, {
            ts: new Date().toISOString(),
            event: 'finalize',
            ticketId: ticket.id,
            model: ticket.model || undefined,
            ...(durationMs !== undefined && !Number.isNaN(durationMs) ? { durationMs } : {}),
          });
          logger.log('ticket.finalize', { ticket: id, pruned: pruned.length });
          const snapshot = await buildSnapshot(false);
          void broadcast();
          res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
          res.end(JSON.stringify({ ...snapshot, pruned }));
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
      res.write(`event: logs\ndata: ${JSON.stringify(recentLogs)}\n\n`);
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
  actualUrl = `http://127.0.0.1:${actualPort}`;
  logger.log('server.start', {
    url: actualUrl,
    tickets: config.ticketsRoot,
    autoSpawn,
    antigravity: Boolean(currentAgConfig()),
  });

  const close = (): Promise<void> =>
    new Promise((resolvePromise) => {
      clearInterval(keepAliveTimer);
      clearInterval(agentPollTimer);
      stopWatching();
      for (const waiter of handoffWaiters) waiter(null);
      handoffWaiters.clear();
      for (const client of clients) client.end();
      clients.clear();
      server.close(() => {
        logger.log('server.stop', { url: actualUrl });
        resolvePromise();
      });
    });

  return { server, port: actualPort, url: actualUrl, close };
}
