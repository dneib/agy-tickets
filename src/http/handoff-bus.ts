import type { IncomingMessage, ServerResponse } from 'node:http';
import type { HandoffEvent } from '../types.ts';
import { sendJson } from './utils.ts';

const MAX_QUEUE_SIZE = 200;

/** Long-poll queue and waiter registry for handoff and claim notifications. */
export class HandoffBus {
  private readonly queue: HandoffEvent[] = [];
  private readonly waiters = new Set<(evt: HandoffEvent | null) => void>();

  emit(evt: HandoffEvent): void {
    const nextWaiter = this.waiters.values().next().value as
      ((value: HandoffEvent | null) => void) | undefined;
    if (nextWaiter) {
      this.waiters.delete(nextWaiter);
      nextWaiter(evt);
    } else {
      const existingIndex = this.queue.findIndex(
        (queued) => queued.ticketId === evt.ticketId && queued.reason === evt.reason,
      );
      if (existingIndex >= 0) {
        this.queue[existingIndex] = evt;
      } else {
        this.queue.push(evt);
        if (this.queue.length > MAX_QUEUE_SIZE) this.queue.shift();
      }
    }
  }

  clearTicket(ticketId: string): void {
    for (let i = this.queue.length - 1; i >= 0; i -= 1) {
      if (this.queue[i]?.ticketId === ticketId) {
        this.queue.splice(i, 1);
      }
    }
  }

  handleWait(req: IncomingMessage, res: ServerResponse, timeoutSec: number): void {
    if (this.queue.length > 0) {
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
