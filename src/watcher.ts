import { mkdirSync, watch, type FSWatcher } from 'node:fs';
import { join } from 'node:path';
import type { Logger } from './logger.ts';
import { scanTickets } from './store.ts';
import { STATUSES, type TicketStatus, type TicketSummary } from './types.ts';

export interface WatchEvent {
  status: TicketStatus;
  filename: string;
}

/**
 * Watches each status directory individually (reliable across Linux/macOS/Windows)
 * with a short debounce window.
 */
export function watchTicketFolders(
  ticketsRoot: string,
  onEvent: (event: WatchEvent) => void,
  debounceMs = 80,
): () => void {
  const watchers: FSWatcher[] = [];
  let debounceTimer: ReturnType<typeof setTimeout> | undefined;
  let lastEvent: WatchEvent = { status: 'todo', filename: '' };

  for (const status of STATUSES) {
    const dir = join(ticketsRoot, status);
    mkdirSync(dir, { recursive: true });
    try {
      const watcher = watch(dir, (_eventType, filename) => {
        lastEvent = { status, filename: typeof filename === 'string' ? filename : '' };
        clearTimeout(debounceTimer);
        debounceTimer = setTimeout(() => onEvent(lastEvent), debounceMs);
      });
      watchers.push(watcher);
    } catch {
      // Ignore platforms where fs.watch is unavailable for a specific folder
    }
  }

  return () => {
    clearTimeout(debounceTimer);
    for (const watcher of watchers) watcher.close();
  };
}

/** Mode 1: Sleeps on `in-progress/` with zero polling and resolves when a ticket appears. */
export function waitForClaim(
  ticketsRoot: string,
  options: { ignore?: readonly string[]; timeoutSeconds?: number; logger?: Logger } = {},
): Promise<TicketSummary | null> {
  const inProgressDir = join(ticketsRoot, 'in-progress');
  mkdirSync(inProgressDir, { recursive: true });
  const ignored = new Set(options.ignore ?? []);

  const findClaimed = (): TicketSummary | null =>
    scanTickets(ticketsRoot).tickets.find(
      (item) => item.status === 'in-progress' && !ignored.has(item.id),
    ) ?? null;

  const immediate = findClaimed();
  if (immediate) {
    options.logger?.log('claim.detected', { ticket: immediate.id, immediate: true });
    return Promise.resolve(immediate);
  }

  options.logger?.log('claim.waiting', { dir: inProgressDir, timeout: options.timeoutSeconds });

  return new Promise((resolvePromise) => {
    let settled = false;
    let debounceTimer: ReturnType<typeof setTimeout> | undefined;
    let timeoutTimer: ReturnType<typeof setTimeout> | undefined;
    let watcher: FSWatcher | undefined;

    const finish = (ticket: TicketSummary | null): void => {
      if (settled) return;
      settled = true;
      clearTimeout(debounceTimer);
      clearTimeout(timeoutTimer);
      watcher?.close();
      if (ticket) {
        options.logger?.log('claim.detected', { ticket: ticket.id });
      }
      resolvePromise(ticket);
    };

    watcher = watch(inProgressDir, () => {
      clearTimeout(debounceTimer);
      debounceTimer = setTimeout(() => {
        const claimed = findClaimed();
        if (claimed) finish(claimed);
      }, 100);
    });

    if (options.timeoutSeconds && options.timeoutSeconds > 0) {
      timeoutTimer = setTimeout(() => finish(null), options.timeoutSeconds * 1000);
    }
  });
}
