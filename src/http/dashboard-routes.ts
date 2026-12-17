import { summarizeMetrics } from '../metrics.ts';
import type { DashboardRouteDependencies, RouteHandler } from './http.types.ts';
import { readJsonBody, sendJson, sendText } from './utils.ts';

export function createDashboardRoutes({
  workflow,
  config,
  sse,
  handoffBus,
  logger,
}: DashboardRouteDependencies): Map<string, RouteHandler> {
  return new Map<string, RouteHandler>([
    [
      'GET /api/tickets',
      async (_req, res) => sendJson(res, 200, await workflow.buildSnapshot(true), true),
    ],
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
        const ids = Array.isArray(body['ids'])
          ? body['ids'].filter((x): x is string => typeof x === 'string' && x.trim() !== '')
          : undefined;
        sendJson(res, 200, await workflow.spawnWave({ maxConcurrency, ids }));
      },
    ],
    [
      'POST /api/spawn-stacked',
      async (req, res) => {
        const body = await readJsonBody(req);
        sendJson(
          res,
          200,
          await workflow.spawnStacked({
            maxConcurrency:
              typeof body['maxConcurrency'] === 'number' ? body['maxConcurrency'] : undefined,
            ids: Array.isArray(body['ids'])
              ? body['ids'].filter((x): x is string => typeof x === 'string' && x.trim() !== '')
              : undefined,
            category: typeof body['category'] === 'string' ? body['category'] : undefined,
            ticketId: typeof body['id'] === 'string' ? body['id'] : undefined,
          }),
        );
      },
    ],
    [
      'GET /api/review',
      async (_req, res, url) =>
        sendJson(res, 200, await workflow.review(url.searchParams.get('id') ?? '')),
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
    [
      'GET /api/metrics',
      (_req, res) => sendJson(res, 200, summarizeMetrics(config.ticketsRoot), true),
    ],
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
      (req, res, url) =>
        handoffBus.handleWait(req, res, Number(url.searchParams.get('timeout') ?? '0')),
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
      'POST /api/abort',
      async (req, res) => {
        const body = await readJsonBody(req);
        const id = typeof body['id'] === 'string' ? body['id'] : '';
        sendJson(res, 200, await workflow.abort(id, body['archive'] !== false));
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
      'POST /api/followup',
      async (req, res) => {
        const body = await readJsonBody(req);
        const id = typeof body['id'] === 'string' ? body['id'] : '';
        const message = typeof body['message'] === 'string' ? body['message'] : '';
        sendJson(res, 200, await workflow.sendFollowup(id, message));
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
}
