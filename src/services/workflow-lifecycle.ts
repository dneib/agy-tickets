import { archiveConversation, pinConversation } from '../antigravity.ts';
import { ServiceError } from '../errors.ts';
import { appendMetric } from '../metrics.ts';
import type { DashboardSnapshot, HandoffEvent } from '../types.ts';
import {
  cleanupTicketWorktree,
  inspectTicketWorktree,
  mergeAndCleanupWorktree,
} from '../worktree.ts';
import type { HandoffInput, WorkflowContext } from './workflow.types.ts';
import { computeDurationMs, requireTicket } from './workflow.util.ts';

export class WorkflowLifecycleService {
  private readonly context: WorkflowContext;
  private mergeChain: Promise<unknown> = Promise.resolve();

  constructor(context: WorkflowContext) {
    this.context = context;
  }

  private async finishConversation(
    conversationId: string | undefined,
    shouldArchive: boolean,
  ): Promise<void> {
    const ag = this.context.currentAgConfig();
    if (!conversationId || !ag) return;
    if (shouldArchive) {
      await archiveConversation(ag, conversationId);
    } else {
      await pinConversation(ag, conversationId, false);
    }
  }

  async merge(
    id: string,
    options?: boolean | { archive?: boolean; refill?: boolean },
  ): Promise<
    DashboardSnapshot & {
      merged: { ok: true; commit: string; baseBranch: string; warning?: string };
      pruned: string[];
      refilled?: import('../types.ts').SpawnResult[];
    }
  > {
    const run = this.mergeChain.then(() => this.executeMerge(id, options));
    this.mergeChain = run.catch(() => {});
    return run;
  }

  private async executeMerge(
    id: string,
    options?: boolean | { archive?: boolean; refill?: boolean },
  ): Promise<
    DashboardSnapshot & {
      merged: { ok: true; commit: string; baseBranch: string; warning?: string };
      pruned: string[];
      refilled?: import('../types.ts').SpawnResult[];
    }
  > {
    const shouldArchive =
      typeof options === 'boolean'
        ? options
        : (options?.archive ?? this.context.config.archiveOnMerge);
    const shouldRefill =
      typeof options === 'object' && options?.refill !== undefined
        ? options.refill
        : this.context.config.autoRefill && this.context.getAutoSpawn();
    const ticket = requireTicket(this.context.store, id);
    if (ticket.handoff === 'merged') {
      throw new ServiceError(
        409,
        `Ticket ${ticket.id} is already merged${ticket.implementedIn ? ` (${ticket.implementedIn})` : ''}`,
      );
    }
    const merged = await mergeAndCleanupWorktree(this.context.config, id);
    if (!merged.ok) {
      throw new ServiceError(409, merged.error);
    }
    await this.finishConversation(ticket.conversationId, shouldArchive);
    this.context.store.updateTicketRuntime(ticket.id, {
      implementedIn: merged.commit,
      handoff: 'merged',
      staleAlertedAt: '',
    });
    this.context.knownInProgress.delete(ticket.id);
    this.context.tracker.clearTicketState(ticket.id, ticket.conversationId);
    this.context.clearTicketEvents(ticket.id);
    this.context.emitTicketEvent(ticket, 'merged', {
      commit: merged.commit,
      summary: 'Merged into base branch',
      notifyOnly: true,
    });
    if (ticket.status !== 'done') {
      this.context.store.move(ticket.id, 'done', false);
    }
    const pruned = this.context.store.pruneCompleted({ skipActiveWorktrees: true });
    const durationMs = computeDurationMs(ticket.spawnedAt);
    appendMetric(this.context.config.ticketsRoot, {
      ts: new Date().toISOString(),
      event: 'merge',
      ticketId: ticket.id,
      model: ticket.model || undefined,
      commit: merged.commit,
      ...(durationMs !== undefined ? { durationMs } : {}),
    });
    this.context.logger.log('ticket.merge', {
      ticket: id,
      commit: merged.commit,
      pruned: pruned.length,
    });
    if (merged.warning) {
      this.context.logger.log('ticket.merge.warning', { ticket: id, warning: merged.warning });
    }
    let refilled: import('../types.ts').SpawnResult[] | undefined;
    if (shouldRefill && this.context.spawnWave) {
      const wave = await this.context.spawnWave();
      refilled = wave.spawned;
    }
    const snapshot = await this.context.buildSnapshot(false);
    void this.context.broadcast();
    return { ...snapshot, merged, pruned, ...(refilled ? { refilled } : {}) };
  }

  async handoff(input: HandoffInput): Promise<DashboardSnapshot & { handoff: HandoffEvent }> {
    const ticket = requireTicket(this.context.store, input.id);
    if (ticket.handoff === 'merged') {
      throw new ServiceError(409, `Ticket ${ticket.id} is already merged`);
    }
    if (input.status === 'ready' && ticket.worktree && !input.force) {
      const review = await inspectTicketWorktree(this.context.config, ticket.id);
      if (review.exists && (!review.clean || review.aheadCount === 0)) {
        const reason = !review.clean
          ? `Worktree has ${review.dirtyFiles.length} uncommitted change(s) — commit first or pass force`
          : `Branch ${review.branch} has no commits ahead of ${review.baseBranch} — commit first or pass force`;
        throw new ServiceError(409, reason, { review });
      }
    }
    this.context.store.updateTicketRuntime(ticket.id, {
      ...(input.status === 'ready' && input.commit ? { implementedIn: input.commit } : {}),
      handoff: input.status,
    });
    if (input.status === 'ready' && ticket.status !== 'done') {
      this.context.knownInProgress.delete(ticket.id);
      this.context.store.move(ticket.id, 'done', true);
    }
    const durationMs = computeDurationMs(ticket.spawnedAt);
    appendMetric(this.context.config.ticketsRoot, {
      ts: new Date().toISOString(),
      event: input.status === 'blocked' ? 'blocked' : 'handoff',
      ticketId: ticket.id,
      model: ticket.model || undefined,
      commit: input.commit || ticket.implementedIn || undefined,
      ...(durationMs !== undefined ? { durationMs } : {}),
    });
    const handoff = this.context.emitTicketEvent(
      ticket,
      input.status === 'blocked' ? 'blocked' : 'handoff',
      {
        commit: input.commit || ticket.implementedIn,
        summary:
          input.summary ||
          (input.status === 'blocked'
            ? 'Agent reported a blocker'
            : 'Ready for spawner review and merge'),
      },
    );
    const snapshot = await this.context.buildSnapshot(false);
    void this.context.broadcast();
    return { ...snapshot, handoff };
  }

  async finalize(id: string, archive?: boolean): Promise<DashboardSnapshot & { pruned: string[] }> {
    const shouldArchive = archive ?? this.context.config.archiveOnMerge;
    const ticket = requireTicket(this.context.store, id);
    await this.finishConversation(ticket.conversationId, shouldArchive);
    this.context.store.updateTicketRuntime(ticket.id, { handoff: 'merged', staleAlertedAt: '' });
    this.context.knownInProgress.delete(ticket.id);
    this.context.tracker.clearTicketState(ticket.id, ticket.conversationId);
    this.context.clearTicketEvents(ticket.id);
    if (ticket.status !== 'done') {
      this.context.store.move(ticket.id, 'done', false);
    }
    const pruned = this.context.store.pruneCompleted({ skipActiveWorktrees: true });
    const durationMs = computeDurationMs(ticket.spawnedAt);
    appendMetric(this.context.config.ticketsRoot, {
      ts: new Date().toISOString(),
      event: 'finalize',
      ticketId: ticket.id,
      model: ticket.model || undefined,
      ...(durationMs !== undefined ? { durationMs } : {}),
    });
    this.context.logger.log('ticket.finalize', { ticket: id, pruned: pruned.length });
    const snapshot = await this.context.buildSnapshot(false);
    void this.context.broadcast();
    return { ...snapshot, pruned };
  }

  async abort(
    id: string,
    archive?: boolean,
  ): Promise<
    DashboardSnapshot & {
      aborted: {
        ticketId: string;
        removedWorktree: boolean;
        removedBranch: boolean;
        warning?: string;
      };
    }
  > {
    const shouldArchive = archive ?? this.context.config.archiveOnMerge;
    const ticket = requireTicket(this.context.store, id);
    await this.finishConversation(ticket.conversationId, shouldArchive);
    const cleanup = await cleanupTicketWorktree(this.context.config, ticket.id);
    this.context.knownInProgress.delete(ticket.id);
    this.context.tracker.clearTicketState(ticket.id, ticket.conversationId);
    this.context.clearTicketEvents(ticket.id);
    this.context.emitTicketEvent(ticket, 'aborted', {
      summary: 'Ticket aborted and returned to todo',
      notifyOnly: true,
    });
    this.context.store.deleteTicketRuntime(ticket.id);
    if (ticket.status === 'in-progress') {
      this.context.store.move(ticket.id, 'todo', false);
    }
    this.context.logger.log('ticket.abort', {
      ticket: id,
      removedWorktree: cleanup.removedWorktree,
      removedBranch: cleanup.removedBranch,
    });
    if (cleanup.warning) {
      this.context.logger.log('ticket.abort.warning', { ticket: id, warning: cleanup.warning });
    }
    const snapshot = await this.context.buildSnapshot(false);
    void this.context.broadcast();
    return { ...snapshot, aborted: { ticketId: ticket.id, ...cleanup } };
  }
}
