import { ServiceError } from '../errors.ts';
import type { TicketStore } from '../store.ts';
import type { TicketSummary } from '../types.ts';

export function requireTicket(store: TicketStore, id: string): TicketSummary {
  const ticket = store.scan().tickets.find((item) => item.id === id);
  if (!ticket) throw new ServiceError(404, 'Ticket not found');
  return ticket;
}

export function computeDurationMs(spawnedAt: string): number | undefined {
  if (!spawnedAt) return undefined;
  const durationMs = Math.max(0, Date.now() - Date.parse(spawnedAt));
  return Number.isNaN(durationMs) ? undefined : durationMs;
}
