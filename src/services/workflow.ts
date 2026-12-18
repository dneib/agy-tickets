import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { resolveAntigravityConfig } from '../config.ts';
import { ServiceError } from '../errors.ts';
import type { HandoffBus } from '../http/handoff-bus.ts';
import type { SseHub } from '../http/sse.ts';
import type { Logger } from '../logger.ts';
import { scopesOverlap, updateTicketEditableFields } from '../markdown.ts';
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
  type WaveSkip,
  type WorktreeReview,
} from '../types.ts';
import type { AgentTracker } from './agent-tracker.ts';
import {
  abortTicketLifecycle,
  finalizeTicketLifecycle,
  mergeTicketBranch,
  recordTicketHandoff,
  reviewTicketWorktree,
  type HandoffInput,
  type LifecycleContext,
} from './lifecycle.ts';
import { spawnReadyWave, spawnTicketAgent } from './spawner.ts';

export type { HandoffInput };

export interface WorkflowOptions {
  config: ProjectConfig;
  store: TicketStore;
  tracker: AgentTracker;
  sse: SseHub;
  handoffBus: HandoffBus;
  logger: Logger;
  autoSpawn: boolean;
  selectedModel: string;
  antigravityOverride?: Partial<AntigravityConfig> | null;
}

export interface TicketUpdatePatch {
  title?: string;
  scope?: string[];
  blockedBy?: string[];
  model?: string;
  criteria?: string[];
}

export interface WorkflowConfigPatch {
  autoSpawn?: boolean;
  model?: string;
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
  private broadcastInFlight: Promise<void> | null = null;
  private broadcastQueued = false;
  private mergeChain: Promise<unknown> = Promise.resolve();

  constructor(options: WorkflowOptions) {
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

  private requireTicket(id: string): TicketSummary {
    const ticket = this.store.scan().tickets.find((item) => item.id === id);
    if (!ticket) throw new ServiceError(404, 'Ticket not found');
    return ticket;
  }

  private lifecycleContext(): LifecycleContext {
    return {
      config: this.config,
      store: this.store,
      tracker: this.tracker,
      handoffBus: this.handoffBus,
      logger: this.logger,
      knownInProgress: this.knownInProgress,
      currentAgConfig: () => this.currentAgConfig(),
      requireTicket: (id) => this.requireTicket(id),
      emitTicketEvent: (ticket, reason, overrides) =>
        this.emitTicketEvent(ticket, reason, overrides),
    };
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
        : { ...this.antigravityOverride, model: this.selectedModel },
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
    if (this.broadcastInFlight) {
      this.broadcastQueued = true;
      return this.broadcastInFlight;
    }
    this.broadcastInFlight = (async () => {
      try {
        do {
          this.broadcastQueued = false;
          if (!this.sse.hasClients()) break;
          this.sse.broadcastSnapshot(await this.buildSnapshot(true));
        } while (this.broadcastQueued);
      } catch (err) {
        this.logger.log('sse.broadcast.error', {
          error: err instanceof Error ? err.message : String(err),
        });
      } finally {
        this.broadcastInFlight = null;
      }
    })();
    return this.broadcastInFlight;
  }

  private emitTicketEvent(
    ticket: Partial<TicketSummary> & { id: string },
    reason: HandoffEvent['reason'],
    overrides?: { commit?: string; summary?: string; ts?: string; notifyOnly?: boolean },
  ): HandoffEvent {
    const evt: HandoffEvent = {
      ticketId: ticket.id,
      branch: ticket.branch ?? '',
      worktree: ticket.worktree ?? '',
      conversationId: ticket.conversationId ?? '',
      spawnerId: ticket.spawnerId ?? '',
      commit: overrides?.commit ?? ticket.implementedIn ?? '',
      summary: overrides?.summary ?? ticket.title ?? ticket.id,
      reason,
      ts: overrides?.ts ?? new Date().toISOString(),
    };
    if (!overrides?.notifyOnly) {
      this.logger.log(reason === 'claim' ? 'ticket.claim' : 'agent.handoff', {
        ticket: evt.ticketId,
        reason: evt.reason,
        commit: evt.commit || undefined,
        branch: evt.branch || undefined,
      });
    }
    return this.handoffBus.emit(evt, { notifyOnly: overrides?.notifyOnly });
  }

  handleFsChange(evt: { status: TicketStatus; filename: string | null }): void {
    this.logger.log('fs.change', { folder: evt.status, file: evt.filename || undefined });
    const currentInProgress = this.store.scan().tickets.filter((t) => t.status === 'in-progress');
    const currentIds = new Set(currentInProgress.map((t) => t.id));
    for (const id of this.knownInProgress) {
      if (!currentIds.has(id)) {
        this.knownInProgress.delete(id);
        this.store.updateTicketRuntime(id, { staleAlertedAt: '' });
        this.tracker.clearTicketState(id);
      }
    }
    for (const ticket of currentInProgress) {
      if (this.knownInProgress.has(ticket.id)) continue;
      this.knownInProgress.add(ticket.id);
      if (this.autoSpawn) {
        if (!ticket.conversationId && !this.inFlightSpawns.has(ticket.id)) {
          this.inFlightSpawns.add(ticket.id);
          void spawnTicketAgent({
            config: this.config,
            store: this.store,
            ticketId: ticket.id,
            dashboardUrl: this.dashboardUrl,
            antigravity: this.currentAgConfig(),
            logger: this.logger,
            knownInProgress: this.knownInProgress,
          })
            .catch((err: unknown) => {
              this.logger.log('agent.spawn.error', {
                ticket: ticket.id,
                error: err instanceof Error ? err.message : String(err),
              });
            })
            .finally(() => {
              this.inFlightSpawns.delete(ticket.id);
              void this.broadcast();
            });
        }
      } else {
        this.emitTicketEvent(ticket, 'claim');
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
    if (moved.movedFrom === 'in-progress' && targetStatus !== 'in-progress') {
      this.store.updateTicketRuntime(id, { staleAlertedAt: '' });
      this.tracker.clearTicketState(id, preTicket?.conversationId);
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
        this.emitTicketEvent(preTicket ?? { id }, 'claim', { summary: preTicket?.title ?? id });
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
        knownInProgress: this.knownInProgress,
      });
    } finally {
      this.inFlightSpawns.delete(id);
    }
    const snapshot = await this.buildSnapshot(true);
    void this.broadcast();
    return { status: spawn.ok ? 200 : 502, body: { ...snapshot, spawn } };
  }

  async spawnWave(
    options?: number | { maxConcurrency?: number; ids?: string[] },
  ): Promise<DashboardSnapshot & { spawned: SpawnResult[]; skipped: WaveSkip[] }> {
    const requestedMax = typeof options === 'number' ? options : options?.maxConcurrency;
    const ids = typeof options === 'object' ? options?.ids : undefined;
    const limit =
      typeof requestedMax === 'number' && requestedMax > 0
        ? requestedMax
        : this.config.maxConcurrency;
    const { spawned, skipped } = await spawnReadyWave({
      config: this.config,
      store: this.store,
      inFlightSpawns: this.inFlightSpawns,
      maxConcurrency: limit,
      ids,
      dashboardUrl: this.dashboardUrl,
      antigravity: this.currentAgConfig(),
      logger: this.logger,
      knownInProgress: this.knownInProgress,
    });
    const snapshot = await this.buildSnapshot(true);
    void this.broadcast();
    return { ...snapshot, spawned, skipped };
  }

  async review(id: string): Promise<WorktreeReview> {
    return reviewTicketWorktree(this.lifecycleContext(), id);
  }

  async merge(
    id: string,
    options?: boolean | { archive?: boolean; refill?: boolean },
  ): Promise<
    DashboardSnapshot & {
      merged: { ok: true; commit: string; baseBranch: string; warning?: string };
      pruned: string[];
      refilled?: SpawnResult[];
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
      refilled?: SpawnResult[];
    }
  > {
    const shouldArchive =
      typeof options === 'boolean' ? options : (options?.archive ?? this.config.archiveOnMerge);
    const shouldRefill =
      typeof options === 'object' && options?.refill !== undefined
        ? options.refill
        : this.config.autoRefill && this.autoSpawn;
    const { merged, pruned } = await mergeTicketBranch(this.lifecycleContext(), id, shouldArchive);
    let refilled: SpawnResult[] | undefined;
    if (shouldRefill) {
      const wave = await this.spawnWave();
      refilled = wave.spawned;
    }
    const snapshot = await this.buildSnapshot(false);
    void this.broadcast();
    return { ...snapshot, merged, pruned, ...(refilled ? { refilled } : {}) };
  }

  async update(id: string, patch: TicketUpdatePatch): Promise<DashboardSnapshot> {
    const ticket = this.requireTicket(id);
    const ticketPath = join(this.config.ticketsRoot, ticket.status, `${ticket.id}.md`);
    if (!existsSync(ticketPath)) {
      throw new ServiceError(404, 'Ticket file not found');
    }
    updateTicketEditableFields(ticketPath, patch);
    if (patch.model !== undefined) {
      this.store.updateTicketRuntime(id, { model: patch.model.trim() });
    }
    this.logger.log('ticket.update', { ticket: id });
    const snapshot = await this.buildSnapshot(false);
    void this.broadcast();
    return snapshot;
  }

  async handoff(input: HandoffInput): Promise<DashboardSnapshot & { handoff: HandoffEvent }> {
    const handoff = await recordTicketHandoff(this.lifecycleContext(), input);
    const snapshot = await this.buildSnapshot(false);
    void this.broadcast();
    return { ...snapshot, handoff };
  }

  async finalize(id: string, archive?: boolean): Promise<DashboardSnapshot & { pruned: string[] }> {
    const pruned = await finalizeTicketLifecycle(this.lifecycleContext(), id, archive);
    const snapshot = await this.buildSnapshot(false);
    void this.broadcast();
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
    const aborted = await abortTicketLifecycle(this.lifecycleContext(), id, archive);
    const snapshot = await this.buildSnapshot(false);
    void this.broadcast();
    return { ...snapshot, aborted };
  }

  async updateConfig(patch: WorkflowConfigPatch): Promise<DashboardSnapshot> {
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
      this.store.updateAutomationState({
        autoSpawn: this.autoSpawn,
        model: this.selectedModel,
      });
      this.logger.log('config.update', {
        autoSpawn: this.autoSpawn,
        model: this.selectedModel,
      });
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

  isStaleAlerted(ticketId: string): boolean {
    return Boolean(this.store.readRuntimeState().tickets[ticketId]?.staleAlertedAt);
  }

  clearStaleAlert(ticketId: string): void {
    if (!this.isStaleAlerted(ticketId)) return;
    this.store.updateTicketRuntime(ticketId, { staleAlertedAt: '' });
  }

  notifyStaleAgent(ticket: TicketSummary, idleMinutes: number): void {
    if (this.isStaleAlerted(ticket.id)) return;
    const now = new Date().toISOString();
    this.store.updateTicketRuntime(ticket.id, { staleAlertedAt: now });
    this.emitTicketEvent(ticket, 'stale', {
      summary: `Agent has been idle for ${idleMinutes}m without calling /api/handoff`,
      ts: now,
    });
  }
}
