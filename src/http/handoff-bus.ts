import type { IncomingMessage, ServerResponse } from 'node:http';
import type { HandoffEvent } from '../types.ts';
import { sendJson } from './utils.ts';

const MAX_QUEUE_SIZE = 200;

/** Long-poll queue and multi-waiter broadcast bus for handoff, claim, and lifecycle events. */
export class HandoffBus {
  private nextSeq = 1;
  private readonly history: HandoffEvent[] = [];
  private readonly queue: HandoffEvent[] = [];
  private readonly waiters = new Set<(evt: HandoffEvent | null) => void>();

  emit(evt: HandoffEvent, options: { notifyOnly?: boolean } = {}): HandoffEvent {
    const stamped: HandoffEvent = { ...evt, seq: this.nextSeq++ };
    if (!options.notifyOnly) {
      this.history.push(stamped);
      if (this.history.length > MAX_QUEUE_SIZE) this.history.shift();
    }

    if (this.waiters.size > 0) {
      const snapshot = [...this.waiters];
      this.waiters.clear();
      for (const waiter of snapshot) {
        waiter(stamped);
      }
      return stamped;
    }

    if (options.notifyOnly) {
      return stamped;
    }

    const existingIndex = this.queue.findIndex(
      (queued) => queued.ticketId === stamped.ticketId && queued.reason === stamped.reason,
    );
    if (existingIndex >= 0) {
      this.queue[existingIndex] = stamped;
    } else {
      this.queue.push(stamped);
      if (this.queue.length > MAX_QUEUE_SIZE) this.queue.shift();
    }
    return stamped;
  }

  clearTicket(ticketId: string): void {
    for (const list of [this.queue, this.history]) {
      for (let i = list.length - 1; i >= 0; i -= 1) {
        if (list[i]?.ticketId === ticketId) {
          list.splice(i, 1);
        }
      }
    }
  }

  handleWait(
    req: IncomingMessage,
    res: ServerResponse,
    timeoutSec: number,
    sinceSeq?: number,
  ): void {
    if (typeof sinceSeq === 'number' && Number.isFinite(sinceSeq) && sinceSeq > 0) {
      const next = this.history.find((item) => (item.seq ?? 0) > sinceSeq);
      if (next) {
        sendJson(res, 200, next);
        return;
      }
    } else if (this.queue.length > 0) {
      const next = this.queue.shift()!;
      sendJson(res, 200, next);
      return;
    }

    let timer: ReturnType<typeof setTimeout> | undefined;
    const waiter = (evt: HandoffEvent | null): void => {
      clearTimeout(timer);
      this.waiters.delete(waiter);
      if (res.destroyed) return;
      if (!evt) {
        res.writeHead(204).end();
        return;
      }
      sendJson(res, 200, evt);
    };
    this.waiters.add(waiter);
    if (timeoutSec > 0) {
      timer = setTimeout(() => waiter(null), timeoutSec * 1000);
    }
    req.on('close', () => {
      clearTimeout(timer);
      this.waiters.delete(waiter);
    });
  }

  close(): void {
    for (const waiter of this.waiters) waiter(null);
    this.waiters.clear();
  }
}
