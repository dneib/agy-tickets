import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { ServiceError } from '../errors.ts';
import { updateTicketEditableFields } from '../markdown.ts';
import { readSpecDocument } from '../store.ts';
import {
  SAFE_ID_RE,
  STATUSES,
  type DashboardSnapshot,
  type SpawnResult,
  type TicketStatus,
  type TicketSummary,
  type WorktreeReview,
} from '../types.ts';
import { inspectTicketWorktree } from '../worktree.ts';
import { spawnTicketAgent } from './spawner.ts';
import type { TicketUpdatePatch, WorkflowConfigPatch, WorkflowContext } from './workflow.types.ts';
import { requireTicket } from './workflow.util.ts';

export class WorkflowStateService {
  private readonly context: WorkflowContext;

  constructor(context: WorkflowContext) {
    this.context = context;
  }

  async move(
    id: string,
    to: string,
  ): Promise<DashboardSnapshot & { spawn?: SpawnResult; warning?: string }> {
    if (!STATUSES.includes(to as TicketStatus)) {
      throw new ServiceError(400, 'Invalid target status');
    }
    const targetStatus = to as TicketStatus;
    const preTicket = this.context.store.scan().tickets.find((t) => t.id === id);
    if (targetStatus === 'in-progress') this.context.knownInProgress.add(id);
    else this.context.knownInProgress.delete(id);

    const moved = this.context.store.move(id, targetStatus);
    if (!moved) {
      if (targetStatus === 'in-progress') this.context.knownInProgress.delete(id);
      throw new ServiceError(404, 'Ticket not found');
    }
    if (moved.movedFrom === 'in-progress' && targetStatus !== 'in-progress') {
      this.context.store.updateTicketRuntime(id, { staleAlertedAt: '' });
      this.context.tracker.clearTicketState(id, preTicket?.conversationId);
    }

    this.context.logger.log('ticket.move', {
      ticket: id,
      from: moved.movedFrom,
      to: targetStatus,
      pruned: moved.pruned.length || undefined,
    });
    if (moved.pruned.length > 0) {
      this.context.logger.log('ticket.prune', {
        count: moved.pruned.length,
        tickets: moved.pruned.join(','),
      });
    }

    let warning: string | undefined;
    const ag = this.context.currentAgConfig();
    if (
      targetStatus === 'done' &&
      preTicket?.conversationId &&
      preTicket.handoff !== 'ready' &&
      preTicket.handoff !== 'merged'
    ) {
      const state = await this.context.tracker.checkState(ag, preTicket.conversationId);
      if (state === 'running') {
        warning = `Agent ${preTicket.conversationId.slice(0, 12)} is still running — wait for /api/handoff before merging`;
        this.context.logger.log('ticket.move.warning', {
          ticket: id,
          reason: 'agent-still-running',
        });
      } else {
        warning = `Agent ${preTicket.conversationId.slice(0, 12)} has not called /api/handoff yet (may still have background tasks running)`;
        this.context.logger.log('ticket.move.warning', {
          ticket: id,
          reason: 'handoff-not-received',
        });
      }
    }

    let spawn: SpawnResult | undefined;
    if (targetStatus === 'in-progress' && moved.movedFrom !== 'in-progress') {
      if (this.context.getAutoSpawn() && !this.context.inFlightSpawns.has(id)) {
        this.context.inFlightSpawns.add(id);
        try {
          spawn = await spawnTicketAgent({
            config: this.context.config,
            store: this.context.store,
            ticketId: id,
            dashboardUrl: this.context.getDashboardUrl(),
            antigravity: ag,
            logger: this.context.logger,
          });
        } finally {
          this.context.inFlightSpawns.delete(id);
        }
      } else if (!this.context.getAutoSpawn()) {
        this.context.emitTicketEvent(preTicket ?? { id }, 'claim', {
          summary: preTicket?.title ?? id,
        });
      }
    }

    const snapshot = await this.context.buildSnapshot(true);
    void this.context.broadcast();
    return {
      ...snapshot,
      ...(spawn ? { spawn } : {}),
      ...(warning ? { warning } : {}),
    };
  }

  async review(id: string): Promise<WorktreeReview> {
    if (!id || !SAFE_ID_RE.test(id)) {
      throw new ServiceError(400, 'Invalid ticket id');
    }
    const review = await inspectTicketWorktree(this.context.config, id);
    if (!review.exists) {
      const ticket = this.context.store.scan().tickets.find((item) => item.id === id);
      if (ticket?.handoff === 'merged') {
        return {
          ...review,
          mergeError: `Ticket already merged${ticket.implementedIn ? ` (${ticket.implementedIn})` : ''}`,
        };
      }
    }
    return review;
  }

  async update(id: string, patch: TicketUpdatePatch): Promise<DashboardSnapshot> {
    const ticket = requireTicket(this.context.store, id);
    const ticketPath = join(this.context.config.ticketsRoot, ticket.status, `${ticket.id}.md`);
    if (!existsSync(ticketPath)) {
      throw new ServiceError(404, 'Ticket file not found');
    }
    updateTicketEditableFields(ticketPath, patch);
    if (patch.model !== undefined) {
      this.context.store.updateTicketRuntime(id, { model: patch.model.trim() });
    }
    this.context.logger.log('ticket.update', { ticket: id });
    const snapshot = await this.context.buildSnapshot(false);
    void this.context.broadcast();
    return snapshot;
  }

  async updateConfig(patch: WorkflowConfigPatch): Promise<DashboardSnapshot> {
    let changed = false;
    if (typeof patch.autoSpawn === 'boolean') {
      this.context.setAutoSpawn(patch.autoSpawn);
      changed = true;
    }
    if (typeof patch.model === 'string' && patch.model.trim()) {
      this.context.setSelectedModel(patch.model.trim());
      changed = true;
    }
    if (changed) {
      this.context.store.updateAutomationState({
        autoSpawn: this.context.getAutoSpawn(),
        model: this.context.getSelectedModel(),
      });
      this.context.logger.log('config.update', {
        autoSpawn: this.context.getAutoSpawn(),
        model: this.context.getSelectedModel(),
      });
    }
    const snapshot = await this.context.buildSnapshot(false);
    void this.context.broadcast();
    return snapshot;
  }

  async prune(): Promise<DashboardSnapshot & { pruned: string[] }> {
    const pruned = this.context.store.pruneCompleted();
    this.context.logger.log('ticket.prune', {
      count: pruned.length,
      tickets: pruned.join(',') || 'none',
    });
    const snapshot = await this.context.buildSnapshot(false);
    void this.context.broadcast();
    return { ...snapshot, pruned };
  }

  async createBacklog(title: string): Promise<DashboardSnapshot & { created: TicketSummary }> {
    const created = this.context.store.createBacklog(title);
    if (!created) {
      throw new ServiceError(400, 'Ticket title required');
    }
    this.context.logger.log('ticket.create', { ticket: created.id, title: created.title });
    const snapshot = await this.context.buildSnapshot(false);
    void this.context.broadcast();
    return { ...snapshot, created };
  }

  readSpec(specPath: string): string {
    const content = readSpecDocument(
      this.context.config.repoRoot,
      this.context.config.specsRoot,
      specPath,
    );
    if (content === null) {
      throw new ServiceError(404, 'Spec not found');
    }
    return content;
  }
}
