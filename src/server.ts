import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { removeServerDiscovery, writeServerDiscovery } from './client.ts';
import { loadProjectConfig } from './config.ts';
import { ServiceError } from './errors.ts';
import { createDashboardRoutes } from './http/dashboard-routes.ts';
import { HandoffBus } from './http/handoff-bus.ts';
import type { DashboardHandle } from './http/http.types.ts';
import { SseHub } from './http/sse.ts';
import { assertSafeHost, assertSafeOrigin, loadStaticUiAssets, sendText } from './http/utils.ts';
import { createLogger, type Logger } from './logger.ts';
import { AgentTracker } from './services/agent-tracker.ts';
import { spawnTicketAgent } from './services/spawner.ts';
import { WorkflowService } from './services/workflow.ts';
import { TicketStore } from './store.ts';
import type { AntigravityConfig, ProjectConfig } from './types.ts';
import { watchTicketFolders } from './watcher.ts';

export { spawnTicketAgent };

const DEFAULT_PORT = 4310;
const DEFAULT_POLL_MS = 5000;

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

  const savedAutomation = store.getAutomationState();
  const workflow = new WorkflowService({
    config,
    store,
    tracker,
    sse,
    handoffBus,
    logger,
    autoSpawn: options.autoSpawn ?? savedAutomation.autoSpawn ?? false,
    selectedModel: options.model ?? savedAutomation.model ?? config.model,
    antigravityOverride: options.antigravity,
  });

  const stopWatching = watchTicketFolders(config.ticketsRoot, (evt) =>
    workflow.handleFsChange(evt),
  );
  const stopPolling = tracker.startPolling(
    options.agentPollIntervalMs ?? DEFAULT_POLL_MS,
    () => workflow.currentAgConfig(),
    () => store.scan().tickets,
    logger,
    () => void workflow.broadcast(),
    {
      staleMinutes: config.staleMinutes,
      isStaleAlerted: (ticketId) => workflow.isStaleAlerted(ticketId),
      onClearStaleAlert: (ticketId) => workflow.clearStaleAlert(ticketId),
      onStaleAgent: (ticket, idleMinutes) => workflow.notifyStaleAgent(ticket, idleMinutes),
    },
  );

  const routes = createDashboardRoutes({ workflow, config, sse, handoffBus, logger });
  let actualPort = options.port ?? DEFAULT_PORT;

  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    try {
      assertSafeHost(req, actualPort);
    } catch (err) {
      if (err instanceof ServiceError) {
        res
          .writeHead(err.status, {
            'Content-Type': 'application/json; charset=utf-8',
            'Cache-Control': 'no-store',
          })
          .end(JSON.stringify({ error: err.message }));
        return;
      }
      throw err;
    }
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    const method = req.method ?? 'GET';
    const handler = routes.get(`${method} ${url.pathname}`);
    if (handler) {
      void Promise.resolve()
        .then(() => {
          if (method !== 'GET' && method !== 'HEAD') {
            assertSafeOrigin(req, actualPort);
          }
          return handler(req, res, url);
        })
        .catch((err) => {
          if (res.headersSent) return;
          if (err instanceof ServiceError) {
            res
              .writeHead(err.status, {
                'Content-Type': 'application/json; charset=utf-8',
                'Cache-Control': 'no-store',
              })
              .end(JSON.stringify({ error: err.message, ...err.details }));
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
  actualPort = typeof address === 'object' && address ? address.port : actualPort;
  const actualUrl = `http://127.0.0.1:${actualPort}`;
  writeServerDiscovery(config.ticketsRoot, {
    pid: process.pid,
    port: actualPort,
    url: actualUrl,
    startedAt: new Date().toISOString(),
  });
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
      removeServerDiscovery(config.ticketsRoot, process.pid);
      handoffBus.close();
      sse.close();
      server.close(() => {
        logger.log('server.stop', { url: actualUrl });
        resolvePromise();
      });
    });

  return { server, port: actualPort, url: actualUrl, close };
}
