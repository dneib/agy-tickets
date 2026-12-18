import { archiveConversation, pinConversation } from '../antigravity.ts';
import { ServiceError } from '../errors.ts';
import type { HandoffBus } from '../http/handoff-bus.ts';
import type { Logger } from '../logger.ts';
import { appendMetric } from '../metrics.ts';
import type { TicketStore } from '../store.ts';
import {
  SAFE_ID_RE,
  type AntigravityConfig,
  type HandoffEvent,
  type ProjectConfig,
  type TicketSummary,
  type WorktreeReview,
} from '../types.ts';
import {
  cleanupTicketWorktree,
  inspectTicketWorktree,
  mergeAndCleanupWorktree,
} from '../worktree.ts';
import type { AgentTracker } from './agent-tracker.ts';

export interface HandoffInput {
  id: string;
  commit: string;
  summary: string;
  status: 'ready' | 'blocked';
  force: boolean;
}

export interface LifecycleContext {
  config: ProjectConfig;
  store: TicketStore;
  tracker: AgentTracker;
  handoffBus: HandoffBus;
  logger: Logger;
  knownInProgress: Set<string>;
  currentAgConfig: () => AntigravityConfig | null;
  requireTicket: (id: string) => TicketSummary;
  emitTicketEvent: (
    ticket: Partial<TicketSummary> & { id: string },
    reason: HandoffEvent['reason'],
    overrides?: { commit?: string; summary?: string; ts?: string; notifyOnly?: boolean },
  ) => HandoffEvent;
}

function computeDurationMs(spawnedAt: string): number | undefined {
  if (!spawnedAt) return undefined;
  const durationMs = Math.max(0, Date.now() - Date.parse(spawnedAt));
  return Number.isNaN(durationMs) ? undefined : durationMs;
}

async function finishConversation(
  ag: AntigravityConfig | null,
  conversationId: string | undefined,
  shouldArchive: boolean,
): Promise<void> {
  if (!conversationId || !ag) return;
  if (shouldArchive) {
    await archiveConversation(ag, conversationId);
  } else {
    await pinConversation(ag, conversationId, false);
  }
}

export async function reviewTicketWorktree(
  ctx: LifecycleContext,
  id: string,
): Promise<WorktreeReview> {
  if (!id || !SAFE_ID_RE.test(id)) {
    throw new ServiceError(400, 'Invalid ticket id');
  }
  const review = await inspectTicketWorktree(ctx.config, id);
  if (!review.exists) {
    const ticket = ctx.store.scan().tickets.find((item) => item.id === id);
    if (ticket?.handoff === 'merged') {
      return {
        ...review,
        mergeError: `Ticket already merged${ticket.implementedIn ? ` (${ticket.implementedIn})` : ''}`,
      };
    }
  }
  return review;
}

export async function recordTicketHandoff(
  ctx: LifecycleContext,
  input: HandoffInput,
): Promise<HandoffEvent> {
  const ticket = ctx.requireTicket(input.id);
  if (ticket.handoff === 'merged') {
    throw new ServiceError(409, `Ticket ${ticket.id} is already merged`);
  }
  if (input.status === 'ready' && ticket.worktree && !input.force) {
    const review = await inspectTicketWorktree(ctx.config, ticket.id);
    if (review.exists && (!review.clean || review.aheadCount === 0)) {
      const reason = !review.clean
        ? `Worktree has ${review.dirtyFiles.length} uncommitted change(s) — commit first or pass force`
        : `Branch ${review.branch} has no commits ahead of ${review.baseBranch} — commit first or pass force`;
      throw new ServiceError(409, reason, { review });
    }
  }
  ctx.store.updateTicketRuntime(ticket.id, {
    ...(input.status === 'ready' && input.commit ? { implementedIn: input.commit } : {}),
    handoff: input.status,
  });
  if (input.status === 'ready' && ticket.status !== 'done') {
    ctx.knownInProgress.delete(ticket.id);
    ctx.store.move(ticket.id, 'done', true);
  }
  const durationMs = computeDurationMs(ticket.spawnedAt);
  appendMetric(ctx.config.ticketsRoot, {
    ts: new Date().toISOString(),
    event: input.status === 'blocked' ? 'blocked' : 'handoff',
    ticketId: ticket.id,
    model: ticket.model || undefined,
    commit: input.commit || ticket.implementedIn || undefined,
    ...(durationMs !== undefined ? { durationMs } : {}),
  });
  return ctx.emitTicketEvent(ticket, input.status === 'blocked' ? 'blocked' : 'handoff', {
    commit: input.commit || ticket.implementedIn,
    summary:
      input.summary ||
      (input.status === 'blocked'
        ? 'Agent reported a blocker'
        : 'Ready for spawner review and merge'),
  });
}

export async function mergeTicketBranch(
  ctx: LifecycleContext,
  id: string,
  shouldArchive: boolean,
): Promise<{
  merged: { ok: true; commit: string; baseBranch: string; warning?: string };
  pruned: string[];
}> {
  const ticket = ctx.requireTicket(id);
  if (ticket.handoff === 'merged') {
    throw new ServiceError(
      409,
      `Ticket ${ticket.id} is already merged${ticket.implementedIn ? ` (${ticket.implementedIn})` : ''}`,
    );
  }
  const merged = await mergeAndCleanupWorktree(ctx.config, id);
  if (!merged.ok) {
    throw new ServiceError(409, merged.error);
  }
  await finishConversation(ctx.currentAgConfig(), ticket.conversationId, shouldArchive);
  ctx.store.updateTicketRuntime(ticket.id, {
    implementedIn: merged.commit,
    handoff: 'merged',
    staleAlertedAt: '',
  });
  ctx.knownInProgress.delete(ticket.id);
  ctx.tracker.clearTicketState(ticket.id, ticket.conversationId);
  ctx.handoffBus.clearTicket(ticket.id);
  ctx.emitTicketEvent(ticket, 'merged', {
    commit: merged.commit,
    summary: 'Merged into base branch',
    notifyOnly: true,
  });
  if (ticket.status !== 'done') {
    ctx.store.move(ticket.id, 'done', false);
  }
  const pruned = ctx.store.pruneCompleted({ skipActiveWorktrees: true });
  const durationMs = computeDurationMs(ticket.spawnedAt);
  appendMetric(ctx.config.ticketsRoot, {
    ts: new Date().toISOString(),
    event: 'merge',
    ticketId: ticket.id,
    model: ticket.model || undefined,
    commit: merged.commit,
    ...(durationMs !== undefined ? { durationMs } : {}),
  });
  ctx.logger.log('ticket.merge', { ticket: id, commit: merged.commit, pruned: pruned.length });
  if (merged.warning) {
    ctx.logger.log('ticket.merge.warning', { ticket: id, warning: merged.warning });
  }
  return { merged, pruned };
}

export async function finalizeTicketLifecycle(
  ctx: LifecycleContext,
  id: string,
  archive?: boolean,
): Promise<string[]> {
  const shouldArchive = archive ?? ctx.config.archiveOnMerge;
  const ticket = ctx.requireTicket(id);
  await finishConversation(ctx.currentAgConfig(), ticket.conversationId, shouldArchive);
  ctx.store.updateTicketRuntime(ticket.id, { handoff: 'merged', staleAlertedAt: '' });
  ctx.knownInProgress.delete(ticket.id);
  ctx.tracker.clearTicketState(ticket.id, ticket.conversationId);
  ctx.handoffBus.clearTicket(ticket.id);
  if (ticket.status !== 'done') {
    ctx.store.move(ticket.id, 'done', false);
  }
  const pruned = ctx.store.pruneCompleted({ skipActiveWorktrees: true });
  const durationMs = computeDurationMs(ticket.spawnedAt);
  appendMetric(ctx.config.ticketsRoot, {
    ts: new Date().toISOString(),
    event: 'finalize',
    ticketId: ticket.id,
    model: ticket.model || undefined,
    ...(durationMs !== undefined ? { durationMs } : {}),
  });
  ctx.logger.log('ticket.finalize', { ticket: id, pruned: pruned.length });
  return pruned;
}

export async function abortTicketLifecycle(
  ctx: LifecycleContext,
  id: string,
  archive?: boolean,
): Promise<{
  ticketId: string;
  removedWorktree: boolean;
  removedBranch: boolean;
  warning?: string;
}> {
  const shouldArchive = archive ?? ctx.config.archiveOnMerge;
  const ticket = ctx.requireTicket(id);
  await finishConversation(ctx.currentAgConfig(), ticket.conversationId, shouldArchive);
  const cleanup = await cleanupTicketWorktree(ctx.config, ticket.id);
  ctx.knownInProgress.delete(ticket.id);
  ctx.tracker.clearTicketState(ticket.id, ticket.conversationId);
  ctx.handoffBus.clearTicket(ticket.id);
  ctx.emitTicketEvent(ticket, 'aborted', {
    summary: 'Ticket aborted and returned to todo',
    notifyOnly: true,
  });
  ctx.store.deleteTicketRuntime(ticket.id);
  if (ticket.status === 'in-progress') {
    ctx.store.move(ticket.id, 'todo', false);
  }
  ctx.logger.log('ticket.abort', {
    ticket: id,
    removedWorktree: cleanup.removedWorktree,
    removedBranch: cleanup.removedBranch,
  });
  if (cleanup.warning) {
    ctx.logger.log('ticket.abort.warning', { ticket: id, warning: cleanup.warning });
  }
  return { ticketId: ticket.id, ...cleanup };
}
