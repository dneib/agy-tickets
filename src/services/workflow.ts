import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { archiveConversation } from '../antigravity.ts';
import { resolveAntigravityConfig } from '../config.ts';
import { ServiceError } from '../errors.ts';
import type { HandoffBus } from '../http/handoff-bus.ts';
import type { SseHub } from '../http/sse.ts';
import type { Logger } from '../logger.ts';
import { scopesOverlap, updateTicketEditableFields, upsertTicketFields } from '../markdown.ts';
import { appendMetric } from '../metrics.ts';
import { readSpecDocument, TicketStore } from '../store.ts';
import {
  SAFE_ID_RE,
  STATUSES,
  type AntigravityConfig,
  type DashboardSnapshot,
  type HandoffEvent,
  type ProjectConfig,
  type SpawnResult,
  type TicketStatus,
  type TicketSummary,
  type WorktreeReview,
} from '../types.ts';
import { inspectTicketWorktree, mergeAndCleanupWorktree } from '../worktree.ts';
import type { AgentTracker } from './agent-tracker.ts';
import { spawnReadyWave, spawnTicketAgent } from './spawner.ts';

function computeDurationMs(spawnedAt: string): number | undefined {
  if (!spawnedAt) return undefined;
  const durationMs = Math.max(0, Date.now() - Date.parse(spawnedAt));
  return Number.isNaN(durationMs) ? undefined : durationMs;
}

/** Coordinates ticket state transitions, handoffs, merges, and SSE broadcasts. */
export class WorkflowService {
  private readonly config: ProjectConfig;
  private readonly store: TicketStore;
  private readonly tracker: AgentTracker;
  private readonly sse: SseHub;
  private readonly handoffBus: HandoffBus;
  private readonly logger: Logger;
  private readonly antigravityOverride: Partial<AntigravityConfig> | null | undefined;
  private readonly knownInProgress: Set<string>;
  private readonly inFlightSpawns = new Set<string>();
  private autoSpawn: boolean;
  private selectedModel: string;
  private dashboardUrl = '';

  constructor(options: {
    config: ProjectConfig;
    store: TicketStore;
    tracker: AgentTracker;
    sse: SseHub;
    handoffBus: HandoffBus;
    logger: Logger;
    autoSpawn: boolean;
    selectedModel: string;
    antigravityOverride?: Partial<AntigravityConfig> | null;
  }) {
    this.config = options.config;
    this.store = options.store;
    this.tracker = options.tracker;
    this.sse = options.sse;
    this.handoffBus = options.handoffBus;
    this.logger = options.logger;
    this.autoSpawn = options.autoSpawn;
    this.selectedModel = options.selectedModel;
    this.antigravityOverride = options.antigravityOverride;
    this.knownInProgress = new Set(
      this.store
        .scan()
        .tickets.filter((t) => t.status === 'in-progress')
        .map((t) => t.id),
    );
  }

  setDashboardUrl(url: string): void {
    this.dashboardUrl = url;
  }

  isAutoSpawn(): boolean {
    return this.autoSpawn;
  }

  currentAgConfig(): AntigravityConfig | null {
    return resolveAntigravityConfig(
      this.antigravityOverride === null
        ? null
        : { ...(this.antigravityOverride ?? {}), model: this.selectedModel },
      this.selectedModel,
    );
  }

  async buildSnapshot(enrichAgentState = false): Promise<DashboardSnapshot> {
    const ag = this.currentAgConfig();
    const snapshot = this.store.scan({
      autoSpawn: this.autoSpawn,
      antigravityReady: Boolean(ag),
      model: ag?.model ?? this.selectedModel,
      maxConcurrency: this.config.maxConcurrency,
      fallbackModels: this.config.fallbackModels,
      staleMinutes: this.config.staleMinutes,
    });
    const inProgress = snapshot.tickets.filter((t) => t.status === 'in-progress');
    for (const ticket of snapshot.tickets) {
      if (ticket.scope.length === 0) continue;
      const conflicts = inProgress
        .filter((other) => other.id !== ticket.id && scopesOverlap(ticket.scope, other.scope))
        .map((other) => other.key);
      if (conflicts.length > 0) ticket.conflictsWith = conflicts;
    }
    if (enrichAgentState) {
      await this.tracker.enrich(snapshot.tickets, ag);
    }
    return snapshot;
  }

  async broadcast(): Promise<void> {
    if (!this.sse.hasClients()) return;
    this.sse.broadcastSnapshot(await this.buildSnapshot(true));
  }

  private emitHandoff(evt: HandoffEvent): void {
    this.logger.log(evt.reason === 'claim' ? 'ticket.claim' : 'agent.handoff', {
      ticket: evt.ticketId,
      reason: evt.reason,
      commit: evt.commit || undefined,
      branch: evt.branch || undefined,
    });
    this.handoffBus.emit(evt);
  }

  private requireTicket(id: string): TicketSummary {
    const ticket = this.store.scan().tickets.find((t) => t.id === id);
    if (!ticket) throw new ServiceError(404, 'Ticket not found');
    return ticket;
  }

  handleFsChange(evt: { status: TicketStatus; filename: string | null }): void {
    this.logger.log('fs.change', { folder: evt.status, file: evt.filename || undefined });
    const currentInProgress = this.store.scan().tickets.filter((t) => t.status === 'in-progress');
    const currentIds = new Set(currentInProgress.map((t) => t.id));
    for (const id of this.knownInProgress) {
      if (!currentIds.has(id)) this.knownInProgress.delete(id);
    }
    for (const ticket of currentInProgress) {
      if (this.knownInProgress.has(ticket.id)) continue;
      this.knownInProgress.add(ticket.id);
      if (!this.autoSpawn) {
        this.emitHandoff({
          ticketId: ticket.id,
          branch: ticket.branch,
          worktree: ticket.worktree,
          conversationId: ticket.conversationId,
          spawnerId: ticket.spawnerId,
          commit: ticket.implementedIn,
          summary: ticket.title,
          reason: 'claim',
          ts: new Date().toISOString(),
        });
      }
    }
    void this.broadcast();
  }

  async move(
    id: string,
    to: string,
  ): Promise<DashboardSnapshot & { spawn?: SpawnResult; warning?: string }> {
    if (!STATUSES.includes(to as TicketStatus)) {
      throw new ServiceError(400, 'Invalid target status');
    }
    const targetStatus = to as TicketStatus;
    const preTicket = this.store.scan().tickets.find((t) => t.id === id);
    if (targetStatus === 'in-progress') this.knownInProgress.add(id);
    else this.knownInProgress.delete(id);

    const moved = this.store.move(id, targetStatus);
    if (!moved) {
      if (targetStatus === 'in-progress') this.knownInProgress.delete(id);
      throw new ServiceError(404, 'Ticket not found');
    }

    this.logger.log('ticket.move', {
      ticket: id,
      from: moved.movedFrom,
      to: targetStatus,
      pruned: moved.pruned.length || undefined,
    });
    if (moved.pruned.length > 0) {
      this.logger.log('ticket.prune', {
        count: moved.pruned.length,
        tickets: moved.pruned.join(','),
      });
    }

    let warning: string | undefined;
    const ag = this.currentAgConfig();
    if (
      targetStatus === 'done' &&
      preTicket?.conversationId &&
      preTicket.handoff !== 'ready' &&
      preTicket.handoff !== 'merged'
    ) {
      const state = await this.tracker.checkState(ag, preTicket.conversationId);
      if (state === 'running') {
        warning = `Agent ${preTicket.conversationId.slice(0, 12)} is still running — wait for /api/handoff before merging`;
        this.logger.log('ticket.move.warning', { ticket: id, reason: 'agent-still-running' });
      } else {
        warning = `Agent ${preTicket.conversationId.slice(0, 12)} has not called /api/handoff yet (may still have background tasks running)`;
        this.logger.log('ticket.move.warning', { ticket: id, reason: 'handoff-not-received' });
      }
    }

    let spawn: SpawnResult | undefined;
    if (targetStatus === 'in-progress' && moved.movedFrom !== 'in-progress') {
      if (this.autoSpawn && !this.inFlightSpawns.has(id)) {
        this.inFlightSpawns.add(id);
        try {
          spawn = await spawnTicketAgent({
            config: this.config,
            store: this.store,
            ticketId: id,
            dashboardUrl: this.dashboardUrl,
            antigravity: ag,
            logger: this.logger,
          });
        } finally {
          this.inFlightSpawns.delete(id);
        }
      } else if (!this.autoSpawn) {
        this.emitHandoff({
          ticketId: id,
          branch: preTicket?.branch ?? '',
          worktree: preTicket?.worktree ?? '',
          conversationId: preTicket?.conversationId ?? '',
          spawnerId: preTicket?.spawnerId ?? '',
          commit: preTicket?.implementedIn ?? '',
          summary: preTicket?.title ?? id,
          reason: 'claim',
          ts: new Date().toISOString(),
        });
      }
    }

    const snapshot = await this.buildSnapshot(true);
    void this.broadcast();
    return {
      ...snapshot,
      ...(spawn ? { spawn } : {}),
      ...(warning ? { warning } : {}),
    };
  }

  async spawn(
    id: string,
    modelOverride?: string,
  ): Promise<{ status: number; body: DashboardSnapshot & { spawn: SpawnResult } }> {
    if (!id || !SAFE_ID_RE.test(id)) {
      throw new ServiceError(400, 'Invalid ticket id');
    }
    if (this.inFlightSpawns.has(id)) {
      throw new ServiceError(409, 'Spawn already in progress');
    }
    this.inFlightSpawns.add(id);
    let spawn: SpawnResult;
    try {
      spawn = await spawnTicketAgent({
        config: this.config,
        store: this.store,
        ticketId: id,
        dashboardUrl: this.dashboardUrl,
        antigravity: this.currentAgConfig(),
        modelOverride,
        logger: this.logger,
      });
    } finally {
      this.inFlightSpawns.delete(id);
    }
    const snapshot = await this.buildSnapshot(true);
    void this.broadcast();
    return { status: spawn.ok ? 200 : 502, body: { ...snapshot, spawn } };
  }

  async spawnWave(
    maxConcurrency?: number,
  ): Promise<DashboardSnapshot & { spawned: SpawnResult[] }> {
    const limit =
      typeof maxConcurrency === 'number' && maxConcurrency > 0
        ? maxConcurrency
        : this.config.maxConcurrency;
    const spawned = await spawnReadyWave({
      config: this.config,
      store: this.store,
      inFlightSpawns: this.inFlightSpawns,
      maxConcurrency: limit,
      dashboardUrl: this.dashboardUrl,
      antigravity: this.currentAgConfig(),
      logger: this.logger,
    });
    const snapshot = await this.buildSnapshot(true);
    void this.broadcast();
    return { ...snapshot, spawned };
  }

  review(id: string): WorktreeReview {
    if (!id || !SAFE_ID_RE.test(id)) {
      throw new ServiceError(400, 'Invalid ticket id');
    }
    return inspectTicketWorktree(this.config, id);
  }

  async merge(
    id: string,
    shouldArchive = true,
  ): Promise<DashboardSnapshot & { merged: { ok: true; commit: string; baseBranch: string; warning?: string }; pruned: string[] }> {
    const ticket = this.requireTicket(id);
    const merged = mergeAndCleanupWorktree(this.config, id);
    if (!merged.ok) {
      throw new ServiceError(409, merged.error);
    }
    const ag = this.currentAgConfig();
    if (shouldArchive && ticket.conversationId && ag) {
      await archiveConversation(ag, ticket.conversationId);
    }
    const ticketPath = join(this.config.ticketsRoot, ticket.status, `${ticket.id}.md`);
    if (existsSync(ticketPath)) {
      upsertTicketFields(ticketPath, {
        'Implemented in': merged.commit,
        Handoff: 'merged',
      });
    }
    this.knownInProgress.delete(ticket.id);
    if (ticket.status !== 'done') {
      this.store.move(ticket.id, 'done', false);
    }
    const pruned = this.store.pruneCompleted();
    const durationMs = computeDurationMs(ticket.spawnedAt);
    appendMetric(this.config.ticketsRoot, {
      ts: new Date().toISOString(),
      event: 'merge',
      ticketId: ticket.id,
      model: ticket.model || undefined,
      commit: merged.commit,
      ...(durationMs !== undefined ? { durationMs } : {}),
    });
    this.logger.log('ticket.merge', {
      ticket: id,
      commit: merged.commit,
      pruned: pruned.length,
    });
    if (merged.warning) {
      this.logger.log('ticket.merge.warning', { ticket: id, warning: merged.warning });
    }
    const snapshot = await this.buildSnapshot(false);
    void this.broadcast();
    return { ...snapshot, merged, pruned };
  }

  async update(
    id: string,
    patch: {
      title?: string;
      scope?: string[];
      blockedBy?: string[];
      model?: string;
      criteria?: string[];
    },
  ): Promise<DashboardSnapshot> {
    const ticket = this.requireTicket(id);
    const ticketPath = join(this.config.ticketsRoot, ticket.status, `${ticket.id}.md`);
    if (!existsSync(ticketPath)) {
      throw new ServiceError(404, 'Ticket file not found');
    }
    updateTicketEditableFields(ticketPath, patch);
    this.logger.log('ticket.update', { ticket: id });
    const snapshot = await this.buildSnapshot(false);
    void this.broadcast();
    return snapshot;
  }

  async handoff(input: {
    id: string;
    commit: string;
    summary: string;
    status: 'ready' | 'blocked';
    force: boolean;
  }): Promise<DashboardSnapshot & { handoff: HandoffEvent }> {
    const ticket = this.requireTicket(input.id);
    if (input.status === 'ready' && ticket.worktree && !input.force) {
      const review = inspectTicketWorktree(this.config, ticket.id);
      if (review.exists && (!review.clean || review.aheadCount === 0)) {
        const reason = !review.clean
          ? `Worktree has ${review.dirtyFiles.length} uncommitted change(s) — commit first or pass force`
          : `Branch ${review.branch} has no commits ahead of ${review.baseBranch} — commit first or pass force`;
        throw new ServiceError(409, reason);
      }
    }
    const currentPath = join(this.config.ticketsRoot, ticket.status, `${ticket.id}.md`);
    if (existsSync(currentPath)) {
      upsertTicketFields(currentPath, {
        ...(input.status === 'ready' && input.commit ? { 'Implemented in': input.commit } : {}),
        Handoff: input.status,
      });
    }
    if (input.status === 'ready' && ticket.status !== 'done') {
      this.knownInProgress.delete(ticket.id);
      this.store.move(ticket.id, 'done', true);
    }
    const durationMs = computeDurationMs(ticket.spawnedAt);
    appendMetric(this.config.ticketsRoot, {
      ts: new Date().toISOString(),
      event: input.status === 'blocked' ? 'blocked' : 'handoff',
      ticketId: ticket.id,
      model: ticket.model || undefined,
      commit: input.commit || ticket.implementedIn || undefined,
      ...(durationMs !== undefined ? { durationMs } : {}),
    });
    const handoff: HandoffEvent = {
      ticketId: ticket.id,
      branch: ticket.branch,
      worktree: ticket.worktree,
      conversationId: ticket.conversationId,
      spawnerId: ticket.spawnerId,
      commit: input.commit || ticket.implementedIn,
      summary:
        input.summary ||
        (input.status === 'blocked' ? 'Agent reported a blocker' : 'Ready for spawner review and merge'),
      reason: input.status === 'blocked' ? 'blocked' : 'handoff',
      ts: new Date().toISOString(),
    };
    this.emitHandoff(handoff);
    const snapshot = await this.buildSnapshot(false);
    void this.broadcast();
    return { ...snapshot, handoff };
  }

  async finalize(
    id: string,
    shouldArchive = true,
  ): Promise<DashboardSnapshot & { pruned: string[] }> {
    const ticket = this.requireTicket(id);
    const ag = this.currentAgConfig();
    if (shouldArchive && ticket.conversationId && ag) {
      await archiveConversation(ag, ticket.conversationId);
    }
    const ticketPath = join(this.config.ticketsRoot, ticket.status, `${ticket.id}.md`);
    if (existsSync(ticketPath)) {
      upsertTicketFields(ticketPath, { Handoff: 'merged' });
    }
    if (ticket.status !== 'done') {
      this.store.move(ticket.id, 'done', false);
    }
    const pruned = this.store.pruneCompleted();
    const durationMs = computeDurationMs(ticket.spawnedAt);
    appendMetric(this.config.ticketsRoot, {
      ts: new Date().toISOString(),
      event: 'finalize',
      ticketId: ticket.id,
      model: ticket.model || undefined,
      ...(durationMs !== undefined ? { durationMs } : {}),
    });
    this.logger.log('ticket.finalize', { ticket: id, pruned: pruned.length });
    const snapshot = await this.buildSnapshot(false);
    void this.broadcast();
    return { ...snapshot, pruned };
  }

  async updateConfig(patch: { autoSpawn?: boolean; model?: string }): Promise<DashboardSnapshot> {
    let changed = false;
    if (typeof patch.autoSpawn === 'boolean') {
      this.autoSpawn = patch.autoSpawn;
      changed = true;
    }
    if (typeof patch.model === 'string' && patch.model.trim()) {
      this.selectedModel = patch.model.trim();
      changed = true;
    }
    if (changed) {
      this.logger.log('config.update', { autoSpawn: this.autoSpawn, model: this.selectedModel });
    }
    const snapshot = await this.buildSnapshot(false);
    void this.broadcast();
    return snapshot;
  }

  async prune(): Promise<DashboardSnapshot & { pruned: string[] }> {
    const pruned = this.store.pruneCompleted();
    this.logger.log('ticket.prune', {
      count: pruned.length,
      tickets: pruned.join(',') || 'none',
    });
    const snapshot = await this.buildSnapshot(false);
    void this.broadcast();
    return { ...snapshot, pruned };
  }

  async createBacklog(title: string): Promise<DashboardSnapshot & { created: TicketSummary }> {
    const created = this.store.createBacklog(title);
    if (!created) {
      throw new ServiceError(400, 'Ticket title required');
    }
    this.logger.log('ticket.create', { ticket: created.id, title: created.title });
    const snapshot = await this.buildSnapshot(false);
    void this.broadcast();
    return { ...snapshot, created };
  }

  readSpec(specPath: string): string {
    const content = readSpecDocument(this.config.repoRoot, this.config.specsRoot, specPath);
    if (content === null) {
      throw new ServiceError(404, 'Spec not found');
    }
    return content;
  }
}
