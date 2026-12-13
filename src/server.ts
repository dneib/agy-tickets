import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { loadProjectConfig } from './config.ts';
import { ServiceError } from './errors.ts';
import { HandoffBus } from './http/handoff-bus.ts';
import { SseHub } from './http/sse.ts';
import {
  assertSafeOrigin,
  loadStaticUiAssets,
  readJsonBody,
  sendJson,
  sendText,
} from './http/utils.ts';
import { createLogger, type Logger } from './logger.ts';
import { summarizeMetrics } from './metrics.ts';
import { AgentTracker } from './services/agent-tracker.ts';
import { spawnTicketAgent } from './services/spawner.ts';
import { WorkflowService } from './services/workflow.ts';
import { TicketStore } from './store.ts';
import type { AntigravityConfig, ProjectConfig } from './types.ts';
import { watchTicketFolders } from './watcher.ts';

export { spawnTicketAgent };

const DEFAULT_PORT = 4310;
const DEFAULT_POLL_MS = 5000;

export interface DashboardHandle {
  server: Server;
  port: number;
  url: string;
  close: () => Promise<void>;
}

type RouteHandler = (req: IncomingMessage, res: ServerResponse, url: URL) => Promise<void> | void;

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
  const assets = loadStaticUiAssets();
  const sse = new SseHub();
  const handoffBus = new HandoffBus();
  const tracker = new AgentTracker();

  const baseLogger = options.logger ?? createLogger();
  const tapLogger = createLogger({
    quiet: true,
    onEntry: (entry) => sse.recordLog(entry),
  });
  const logger: Logger = {
    log(event, fields) {
      tapLogger.log(event, fields);
      baseLogger.log(event, fields);
    },
  };

  const workflow = new WorkflowService({
    config,
    store,
    tracker,
    sse,
    handoffBus,
    logger,
    autoSpawn: Boolean(options.autoSpawn),
    selectedModel: options.model ?? config.model,
    antigravityOverride: options.antigravity,
  });

  const stopWatching = watchTicketFolders(config.ticketsRoot, (evt) => workflow.handleFsChange(evt));
  const stopPolling = tracker.startPolling(
    options.agentPollIntervalMs ?? DEFAULT_POLL_MS,
    () => workflow.currentAgConfig(),
    () => store.scan().tickets,
    logger,
    () => void workflow.broadcast(),
  );

  const routes = new Map<string, RouteHandler>([
    ['GET /api/tickets', async (_req, res) => sendJson(res, 200, await workflow.buildSnapshot(true), true)],
    ['GET /api/logs', (_req, res) => sendJson(res, 200, sse.getLogs())],
    [
      'POST /api/move',
      async (req, res) => {
        const body = await readJsonBody(req);
        const id = typeof body['id'] === 'string' ? body['id'] : '';
        const to = typeof body['to'] === 'string' ? body['to'] : '';
        sendJson(res, 200, await workflow.move(id, to));
      },
    ],
    [
      'POST /api/spawn',
      async (req, res) => {
        const body = await readJsonBody(req);
        const id = typeof body['id'] === 'string' ? body['id'] : '';
        const modelOverride =
          typeof body['model'] === 'string' && body['model'].trim()
            ? body['model'].trim()
            : undefined;
        const result = await workflow.spawn(id, modelOverride);
        sendJson(res, result.status, result.body);
      },
    ],
    [
      'POST /api/spawn-wave',
      async (req, res) => {
        const body = await readJsonBody(req);
        const maxConcurrency =
          typeof body['maxConcurrency'] === 'number' ? body['maxConcurrency'] : undefined;
        sendJson(res, 200, await workflow.spawnWave(maxConcurrency));
      },
    ],
    [
      'GET /api/review',
      (_req, res, url) => sendJson(res, 200, workflow.review(url.searchParams.get('id') ?? '')),
    ],
    [
      'POST /api/merge',
      async (req, res) => {
        const body = await readJsonBody(req);
        const id = typeof body['id'] === 'string' ? body['id'] : '';
        sendJson(res, 200, await workflow.merge(id, body['archive'] !== false));
      },
    ],
    [
      'POST /api/update',
      async (req, res) => {
        const body = await readJsonBody(req);
        const id = typeof body['id'] === 'string' ? body['id'] : '';
        const snapshot = await workflow.update(id, {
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
        sendJson(res, 200, snapshot);
      },
    ],
    ['GET /api/metrics', (_req, res) => sendJson(res, 200, summarizeMetrics(config.ticketsRoot), true)],
    [
      'POST /api/handoff',
      async (req, res) => {
        const body = await readJsonBody(req);
        sendJson(
          res,
          200,
          await workflow.handoff({
            id: typeof body['id'] === 'string' ? body['id'] : '',
            commit: typeof body['commit'] === 'string' ? body['commit'].trim() : '',
            summary: typeof body['summary'] === 'string' ? body['summary'].trim() : '',
            status: body['status'] === 'blocked' ? 'blocked' : 'ready',
            force: body['force'] === true,
          }),
        );
      },
    ],
    [
      'GET /api/wait-handoff',
      (req, res, url) => handoffBus.handleWait(req, res, Number(url.searchParams.get('timeout') ?? '0')),
    ],
    [
      'POST /api/finalize',
      async (req, res) => {
        const body = await readJsonBody(req);
        const id = typeof body['id'] === 'string' ? body['id'] : '';
        sendJson(res, 200, await workflow.finalize(id, body['archive'] !== false));
      },
    ],
    [
      'POST /api/config',
      async (req, res) => {
        const body = await readJsonBody(req);
        sendJson(
          res,
          200,
          await workflow.updateConfig({
            ...(typeof body['autoSpawn'] === 'boolean' ? { autoSpawn: body['autoSpawn'] } : {}),
            ...(typeof body['model'] === 'string' ? { model: body['model'] } : {}),
          }),
        );
      },
    ],
    ['POST /api/prune', async (_req, res) => sendJson(res, 200, await workflow.prune())],
    [
      'POST /api/create',
      async (req, res) => {
        const body = await readJsonBody(req);
        const title = typeof body['title'] === 'string' ? body['title'] : '';
        sendJson(res, 201, await workflow.createBacklog(title));
      },
    ],
    [
      'GET /api/spec',
      (_req, res, url) => sendText(res, 200, workflow.readSpec(url.searchParams.get('path') ?? '')),
    ],
    [
      'GET /events',
      (req, res) => sse.connect(req, res, () => workflow.buildSnapshot(true), logger),
    ],
  ]);

  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    const method = req.method ?? 'GET';
    const handler = routes.get(`${method} ${url.pathname}`);
    if (handler) {
      void Promise.resolve()
        .then(() => {
          if (method !== 'GET' && method !== 'HEAD') {
            assertSafeOrigin(req);
          }
          return handler(req, res, url);
        })
        .catch((err) => {
          if (res.headersSent) return;
          if (err instanceof ServiceError) {
            res.writeHead(err.status).end(err.message);
          } else {
            res.writeHead(500).end(err instanceof Error ? err.message : 'Internal server error');
          }
        });
      return;
    }

    if (method === 'GET' || method === 'HEAD') {
      const asset = assets.get(url.pathname);
      if (asset) {
        sendText(res, 200, asset.body, asset.contentType);
        return;
      }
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
  const actualUrl = `http://127.0.0.1:${actualPort}`;
  workflow.setDashboardUrl(actualUrl);
  logger.log('server.start', {
    url: actualUrl,
    tickets: config.ticketsRoot,
    autoSpawn: workflow.isAutoSpawn(),
    antigravity: Boolean(workflow.currentAgConfig()),
  });

  const close = (): Promise<void> =>
    new Promise((resolvePromise) => {
      stopWatching();
      stopPolling();
      handoffBus.close();
      sse.close();
      server.close(() => {
        logger.log('server.stop', { url: actualUrl });
        resolvePromise();
      });
    });

  return { server, port: actualPort, url: actualUrl, close };
}
