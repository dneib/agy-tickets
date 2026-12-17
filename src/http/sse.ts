import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Logger } from '../logger.ts';
import type { DashboardSnapshot, LogEntry } from '../types.ts';

const MAX_LOG_ENTRIES = 200;
const KEEPALIVE_MS = 25_000;

/** Manages connected SSE dashboard clients and the recent structured log ring buffer. */
export class SseHub {
  private readonly clients = new Set<ServerResponse>();
  private readonly recentLogs: LogEntry[] = [];
  private readonly keepAliveTimer: ReturnType<typeof setInterval>;

  constructor() {
    this.keepAliveTimer = setInterval(() => {
      for (const res of this.clients) {
        if (!res.destroyed) res.write(': keepalive\n\n');
      }
    }, KEEPALIVE_MS);
  }

  recordLog(entry: LogEntry): void {
    this.recentLogs.push(entry);
    if (this.recentLogs.length > MAX_LOG_ENTRIES) this.recentLogs.shift();
    if (this.clients.size === 0) return;
    const frame = `event: log\ndata: ${JSON.stringify(entry)}\n\n`;
    for (const res of this.clients) {
      if (!res.destroyed) res.write(frame);
    }
  }

  getLogs(): LogEntry[] {
    return this.recentLogs;
  }

  hasClients(): boolean {
    return this.clients.size > 0;
  }

  broadcastSnapshot(snapshot: DashboardSnapshot): void {
    if (this.clients.size === 0) return;
    const payload = `data: ${JSON.stringify(snapshot)}\n\n`;
    for (const res of this.clients) {
      if (!res.destroyed) res.write(payload);
    }
  }

  connect(
    req: IncomingMessage,
    res: ServerResponse,
    getInitialSnapshot: () => Promise<DashboardSnapshot>,
    logger: Logger,
  ): void {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
    });
    this.clients.add(res);
    logger.log('sse.connect', { clients: this.clients.size });
    res.write(`event: logs\ndata: ${JSON.stringify(this.recentLogs)}\n\n`);
    void getInitialSnapshot()
      .then((snapshot) => {
        if (!res.destroyed) res.write(`data: ${JSON.stringify(snapshot)}\n\n`);
      })
      .catch((err: unknown) => {
        logger.log('sse.snapshot.error', {
          error: err instanceof Error ? err.message : String(err),
        });
      });
    req.on('close', () => {
      this.clients.delete(res);
      logger.log('sse.disconnect', { clients: this.clients.size });
    });
  }

  close(): void {
    clearInterval(this.keepAliveTimer);
    for (const client of this.clients) client.end();
    this.clients.clear();
  }
}
